import { hkdfSync } from 'node:crypto';
import { Hono } from 'hono';
import * as oidc from 'openid-client';
import { z } from 'zod';
import { fail, readBody, type AppEnv } from './context.js';
import type { RemovedPerson } from '../shared/household-sign-in.js';
import { ANSWERS_WITHIN_SECONDS, fetchFor, openProvider } from './household-sign-in.js';
import { requireHousehold } from './households.js';
import { isAdmin } from './invites.js';
import { seal, unseal } from './sealed.js';
import { securityEvent } from './security-events.js';
import type { Provider, SignInSettings } from './settings.js';
import type { Database, Queries } from './storage.js';
import type { Identity } from './users.js';

const ASK_EVERY = 15 * 60 * 1000;
/** For how long its last yes counts when a provider does not answer, or cannot be asked. */
const COUNTS_FOR = 24 * 60 * 60 * 1000;
/** For each provider, so that a slow or broken one takes no turns from the others. */
const AT_ONCE = 4;
const EACH_TIME = 200;
const ASKS_FOR = 45 * 1000;

const keyOf = ({ clientSecret }: Provider) => Buffer.from(hkdfSync('sha256', clientSecret, '', 'binventory login checks', 32));

/** Whether the person has the group that the provider asks for. */
export const mayEnter = ({ memberGroup }: Provider, { groups = [] }: Pick<Identity, 'groups'>) => !memberGroup || groups.includes(memberGroup);

/** Some services tell the groups only when they are asked for them. */
export async function groupsOf(
  provider: Provider, configuration: oidc.Configuration, { claims, token }: { claims: Record<string, unknown> & { sub: string }; token: string },
): Promise<string[]> {
  const isWanted = provider.memberGroup ?? provider.writerGroup;
  const about = isWanted && claims['groups'] === undefined && configuration.serverMetadata().userinfo_endpoint
    ? await oidc.fetchUserInfo(configuration, token, claims.sub) : claims;
  const groups = about['groups'];
  return Array.isArray(groups) ? groups.filter((group) => typeof group === 'string') : [];
}

/** With each sign-in. Its refresh token is the newest, and answers for all sessions and assistants of the login. */
export async function keepCheck(db: Queries, provider: Provider, login: number, refreshToken: string | undefined, now = Date.now()) {
  if (!provider.isAsked) return;
  await db.run(
    `INSERT INTO login_checks (login_id, sealed_token, checked_at, asked_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (login_id) DO UPDATE SET sealed_token = excluded.sealed_token, checked_at = excluded.checked_at, asked_at = excluded.asked_at, paused_at = NULL`,
    login, refreshToken ? seal(refreshToken, keyOf(provider), [login]) : null, now, now,
  );
}

/** For somebody whom the provider no longer lets in. The login stays, for when it does again. */
export async function endLogin(db: Queries, login: number, now = Date.now()) {
  await db.run('UPDATE login_checks SET sealed_token = NULL, paused_at = ? WHERE login_id = ?', now, login);
  await db.run('DELETE FROM sessions WHERE login_id = ?', login);
  await db.run('UPDATE assistant_tokens SET revoked_at = ? WHERE login_id = ? AND revoked_at IS NULL', now, login);
}

interface Due {
  id: number;
  userId: number;
  issuer: string;
  subject: string;
  only: number | null;
  sealed: string;
  asked: number;
}

/** Asks the providers again about those who are signed in or have an assistant. */
export async function recheckLogins(db: Database, settings: SignInSettings, fetch?: oidc.CustomFetch): Promise<void> {
  const now = Date.now();
  const asked = settings.providers.filter(({ isAsked }) => isAsked);
  const ofSite = asked.length ? `l.issuer IN (${asked.map(() => '?').join(', ')})` : '1 = 0';
  const keys = asked.map(({ key }) => key);
  await db.run(`DELETE FROM login_checks WHERE login_id IN (SELECT l.id FROM logins l WHERE l.only_household_id IS NULL AND NOT (${ofSite}))`, ...keys);
  // Somebody who signed in before the provider was asked about anybody.
  await db.run(
    `INSERT INTO login_checks (login_id, checked_at, asked_at) SELECT l.id, CAST(? AS BIGINT), CAST(? AS BIGINT) FROM logins l
     WHERE l.only_household_id IS NOT NULL OR (${ofSite}) ON CONFLICT DO NOTHING`, now, now, ...keys,
  );
  const due = await db.all<Due>(
    `SELECT * FROM (SELECT l.id, l.user_id AS "userId", l.issuer, l.subject, l.only_household_id AS "only", k.sealed_token AS sealed, k.asked_at AS asked,
       ROW_NUMBER() OVER (PARTITION BY l.issuer ORDER BY k.asked_at, l.id) AS turn
     FROM login_checks k JOIN logins l ON l.id = k.login_id
     WHERE k.asked_at <= ? AND k.sealed_token IS NOT NULL
       AND (EXISTS (SELECT 1 FROM sessions s WHERE s.login_id = l.id AND s.expires_at > ?)
         OR EXISTS (SELECT 1 FROM assistant_tokens a WHERE a.login_id = l.id AND a.revoked_at IS NULL AND a.expires_at > ?))
     ) due WHERE turn <= ${EACH_TIME} ORDER BY asked, id`, now - ASK_EVERY, now, now,
  );
  const providers = new Map<string, Promise<{ provider: Provider; configuration: oidc.Configuration } | null>>();
  const find = async ({ only, issuer }: Due) => {
    const provider = only === null ? asked.find(({ key }) => key === issuer) : await openProvider(db, only, settings);
    if (provider?.key !== issuer) return null;
    const ask = fetch ?? (only === null ? undefined : fetchFor(only, settings));
    const configuration = await oidc.discovery(new URL(provider.issuer), provider.clientId, provider.clientSecret, undefined, {
      ...(ask && { [oidc.customFetch]: ask }),
      execute: [oidc.enableNonRepudiationChecks, ...(only === null && provider.issuer.startsWith('http:') ? [oidc.allowInsecureRequests] : [])],
      timeout: ANSWERS_WITHIN_SECONDS,
    });
    return { provider, configuration };
  };
  const recheck = async (login: Due) => {
    // Another server may be at it, and each token is good for one question. Whatever comes of it, the next turn is a quarter of an hour away.
    if (!await db.first('UPDATE login_checks SET asked_at = ? WHERE login_id = ? AND asked_at = ? RETURNING login_id', now, login.id, login.asked)) return;
    const id = `${login.only ?? ''} ${login.issuer}`;
    if (!providers.has(id)) providers.set(id, find(login));
    const found = await providers.get(id);
    if (!found) return;
    const { provider, configuration } = found;
    const token = unseal(login.sealed, keyOf(provider), [login.id]);
    if (!token) return;
    let { sealed } = login;
    const end = () => db.transaction(async (tx) => {
      // Somebody who has signed in again in the meantime was let in.
      if (!await tx.first('UPDATE login_checks SET asked_at = ? WHERE login_id = ? AND sealed_token = ? RETURNING login_id', now, login.id, sealed)) return;
      await endLogin(tx, login.id);
      securityEvent(login.userId, { event: 'provider-ended-access' });
    });
    let tokens;
    try {
      tokens = await oidc.refreshTokenGrant(configuration, token);
    } catch (error) {
      if (error instanceof oidc.ResponseBodyError && error.error === 'invalid_grant') return end();
      throw error;
    }
    if (tokens.refresh_token) {
      // At once, because the old one is used up whatever happens next.
      const next = seal(tokens.refresh_token, keyOf(provider), [login.id]);
      if (!await db.first('UPDATE login_checks SET sealed_token = ? WHERE login_id = ? AND sealed_token = ? RETURNING login_id', next, login.id, sealed)) return;
      sealed = next;
    }
    const claims = tokens.claims() ?? { sub: login.subject };
    if (claims.sub !== login.subject || !mayEnter(provider, { groups: await groupsOf(provider, configuration, { claims, token: tokens.access_token }) })) return end();
    await db.run(
      'UPDATE login_checks SET checked_at = ?, paused_at = NULL WHERE login_id = ? AND sealed_token = ?', now, login.id, sealed,
    );
  };
  let failures = 0;
  const until = performance.now() + ASKS_FOR;
  await Promise.all([...Map.groupBy(due, ({ issuer }) => issuer).values()].flatMap((waiting) => Array.from({ length: AT_ONCE }, async () => {
    for (let login = waiting.shift(); login && performance.now() < until; login = waiting.shift()) await recheck(login).catch(() => void failures++);
  })));
  if (failures) console.error(`A sign-in service did not answer about ${failures} ${failures === 1 ? 'person' : 'people'}. Will ask again.`);
  await db.run('UPDATE login_checks SET paused_at = ? WHERE paused_at IS NULL AND checked_at <= ?', now, now - COUNTS_FOR);
}

/** Whom an owner has removed, in a household that everybody can join by signing in. */
export function removedRoutes(db: Database, settings: SignInSettings) {
  const app = new Hono<AppEnv>();
  app.use(async (c, next) => {
    if (!await isAdmin(db, c.get('session').userId)) throw fail(403, 'Only owners can manage the space.');
    return next();
  });
  app.get('/', async (c) => {
    const household = requireHousehold();
    const isOpen = settings.providers.some(({ opens }) => opens === household) || (await openProvider(db, household, settings))?.opens === household;
    return c.json<RemovedPerson[]>(isOpen ? await db.all<RemovedPerson>(
      'SELECT DISTINCT name, removed_at AS at FROM removed_people WHERE household_id = ? ORDER BY name, at', household,
    ) : []);
  });
  app.post('/', async (c) => {
    const { name, at } = await readBody(c, z.strictObject({ name: z.string().min(1).max(200), at: z.int() }));
    await db.run('DELETE FROM removed_people WHERE household_id = ? AND name = ? AND removed_at = ?', requireHousehold(), name, at);
    securityEvent(c.get('session').userId, { event: 'let-in-again', household: requireHousehold() });
    return c.body(null, 204);
  });
  return app;
}
