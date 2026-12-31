import { randomBytes } from 'node:crypto';
import { redirectUriMatches } from '@modelcontextprotocol/sdk/server/auth/handlers/authorize.js';
import { OAuthClientMetadataSchema, OAuthMetadataSchema, OAuthProtectedResourceMetadataSchema } from '@modelcontextprotocol/sdk/shared/auth.js';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { assistantInput, type AssistantQuestion } from '../shared/assistants.js';
import { exchange, parameters } from './assistant-credentials.js';
import { fail, readBody, type AppEnv } from './context.js';
import { requireHousehold } from './households.js';
import { limitStrangers } from './limit-calls.js';
import { requestAddress, visitor } from './request-address.js';
import { hash } from './sessions.js';
import type { SignInSettings } from './settings.js';
import type { Splash } from './splash.js';
import type { Database, Queries } from './storage.js';

const minute = 60_000;
/** Registering needs no sign-in, so the ones that nobody went on to use are only kept up to this number. */
export const MOST_UNUSED_CLIENTS = 5000;
/** They are kept outside the tables of a household, so its limit for entries does not count them. */
const OPEN_PER_SESSION = 20;
const OPEN_PER_HOUSEHOLD = 400;
const secret = () => randomBytes(32).toString('base64url');
const methods = ['none', 'client_secret_post', 'client_secret_basic'] as const;
const grants = ['authorization_code', 'refresh_token'];
const registration = OAuthClientMetadataSchema.extend({
  client_name: assistantInput.shape.name.default('Assistant'),
  token_endpoint_auth_method: z.enum(methods).default('client_secret_basic'),
  redirect_uris: z.array(z.string().max(1024)).min(1).max(8),
});

function validRedirect(address: string) {
  if (!/^https?:\/\/(?!\/)[!-~]+$/.test(address) || /[#\\]/.test(address) || !URL.canParse(address)) return false;
  const url = new URL(address);
  if (!url.hostname || url.username || url.password || /^https?:\/\/[^/?]*@/.test(address)) return false;
  if (['code', 'error', 'state', 'iss'].some((key) => url.searchParams.has(key))) return false;
  return url.protocol === 'https:' || /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?]|$)/.test(address);
}

const withoutPort = (address: string) => address.replace(/^(https?:\/\/[^/?]+?):\d+(?=[/?]|$)/, '$1');

export async function expireAuthorizations(db: Queries) {
  const now = Date.now();
  await db.run('DELETE FROM assistant_authorizations WHERE expires_at <= ?', now);
  await db.run('UPDATE assistant_credentials SET retry = NULL WHERE retry IS NOT NULL');
  await db.run(
    `DELETE FROM assistant_credentials WHERE token_id IN
     (SELECT id FROM assistant_tokens WHERE revoked_at IS NOT NULL OR expires_at <= ?)`, now,
  );
  await db.run(
    `DELETE FROM assistant_clients WHERE created_at < ?
     AND NOT EXISTS (SELECT 1 FROM assistant_authorizations WHERE client_id = assistant_clients.id)
     AND NOT EXISTS (SELECT 1 FROM assistant_tokens WHERE client_id = assistant_clients.id AND revoked_at IS NULL AND expires_at > ?)`,
    now - 1440 * minute, now,
  );
}

async function register(db: Queries, input: z.output<typeof registration>, address: string) {
  const now = Date.now();
  const limit = await db.first(
    'SELECT 1 FROM assistant_clients WHERE registered_by = ? AND created_at > ? ORDER BY created_at LIMIT 1 OFFSET 19',
    address, now - 60 * minute,
  );
  if (limit) return null;
  const id = secret();
  const key = input.token_endpoint_auth_method === 'none' ? null : secret();
  await db.run(
    `INSERT INTO assistant_clients (id, name, redirects, auth_method, secret_hash, registered_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id, input.client_name, JSON.stringify(input.redirect_uris), input.token_endpoint_auth_method, key && hash(key), address, now,
  );
  await db.run(
    `DELETE FROM assistant_clients WHERE id IN (
       SELECT c.id FROM assistant_clients c
       WHERE NOT EXISTS (SELECT 1 FROM assistant_authorizations WHERE client_id = c.id)
         AND NOT EXISTS (SELECT 1 FROM assistant_tokens WHERE client_id = c.id)
       ORDER BY c.created_at DESC, c.id LIMIT 100000 OFFSET ?)`,
    MOST_UNUSED_CLIENTS,
  );
  return {
    client_id: id, client_name: input.client_name, client_id_issued_at: Math.floor(now / 1000),
    redirect_uris: input.redirect_uris, token_endpoint_auth_method: input.token_endpoint_auth_method,
    grant_types: grants, response_types: ['code'], scope: 'mcp',
    ...(key && { client_secret: key, client_secret_expires_at: 0 }),
  };
}

export function oauthRoutes(db: Database, settings: SignInSettings) {
  const app = new Hono();
  const issuer = settings.publicUrl;
  const metadata = OAuthProtectedResourceMetadataSchema.parse({
    resource: `${issuer}/mcp`, resource_name: 'binventory', authorization_servers: [issuer],
    scopes_supported: ['mcp'], bearer_methods_supported: ['header'],
  });
  const server = OAuthMetadataSchema.parse({
    issuer, authorization_endpoint: `${issuer}/oauth/authorize`, token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`, scopes_supported: ['mcp'], response_types_supported: ['code'],
    grant_types_supported: grants, token_endpoint_auth_methods_supported: methods, code_challenge_methods_supported: ['S256'],
  });
  app.get('/.well-known/oauth-protected-resource/mcp', (c) => c.json(metadata));
  app.get('/.well-known/oauth-protected-resource', (c) => c.json(metadata));
  app.get('/.well-known/oauth-authorization-server', (c) => c.json(server));
  const limit = bodyLimit({ maxSize: 16 * 1024 });
  const inTurn = limitStrangers({ atOnce: 2, inLine: 40, perMinute: 30 });
  app.post('/oauth/register', limit, async (c) => {
    if (!/^application\/json(?:\s*;|\s*$)/i.test(c.req.header('content-type') ?? '')) {
      return c.json({ error: 'invalid_request' }, 415);
    }
    const input = registration.safeParse(await c.req.json().catch(() => null));
    if (!input.success || (input.data.grant_types && !input.data.grant_types.includes('authorization_code'))
      || (input.data.response_types && !input.data.response_types.includes('code'))) {
      return c.json({ error: 'invalid_client_metadata' }, 400);
    }
    if (!input.data.redirect_uris.every(validRedirect)) return c.json({ error: 'invalid_redirect_uri' }, 400);
    const address = visitor(requestAddress(c, settings.trustTraefik));
    const turn = await inTurn(address, async () => ({ client: await db.transaction((tx) => register(tx, input.data, address)) }));
    if (!turn?.client) return c.json({ error: 'temporarily_unavailable' }, 429, { 'Retry-After': turn ? '3600' : '60' });
    return c.json(turn.client, 201);
  });
  app.post('/oauth/token', limit, (c) => exchange(c, db, settings, inTurn));
  return app;
}

const request = z.object({
  client_id: z.string(), redirect_uri: z.string().refine(validRedirect),
  response_type: z.literal('code'), code_challenge_method: z.literal('S256'),
  code_challenge: z.string().regex(/^[\w-]{43}$/), state: z.string().max(1024).optional(),
  resource: z.string(), scope: z.literal('mcp').optional(),
});
const question = z.strictObject({ ticket: z.string().regex(/^[\w-]{43}$/) });
const decision = question.extend({ allow: assistantInput.nullable(), household: z.int().positive().optional() });
const expired = () => fail(400, 'This request ended. Connect again from your assistant.');

export function consentRoutes(db: Database, issuer: string, splash: Splash) {
  const app = new Hono<AppEnv>();
  app.get('/authorize', async (c) => {
    if (c.req.method === 'HEAD' || /\bprefetch\b/i.test(c.req.header('sec-purpose') ?? c.req.header('purpose') ?? '')) {
      return c.body(null, 204);
    }
    const url = new URL(c.req.url);
    const result = request.safeParse(parameters(url.searchParams));
    if (!result.success) return c.json({ error: 'invalid_request' }, 400);
    const p = result.data;
    if (p.resource !== `${issuer}/mcp`) return c.json({ error: 'invalid_target' }, 400);
    const source = c.req.header('sec-fetch-site');
    if ((source === 'cross-site' || source === 'same-site') && c.req.header('sec-fetch-user') !== '?1') {
      return splash.sendBack(c, undefined, { href: `/oauth/authorize${url.search}`, text: 'Review assistant connection' });
    }
    const ticket = secret();
    const session = c.get('session').id;
    const household = requireHousehold();
    const ok = await db.transaction(async (tx) => {
      const client = await tx.first<{ redirects: string }>('SELECT redirects FROM assistant_clients WHERE id = ?', p.client_id);
      const redirects = client ? JSON.parse(client.redirects) as string[] : [];
      if (!redirects.some((address) => redirectUriMatches(p.redirect_uri, address)
        && withoutPort(address) === withoutPort(p.redirect_uri))) return false;
      const now = Date.now();
      await tx.run('DELETE FROM assistant_authorizations WHERE household_id = ? AND expires_at <= ?', household, now);
      const open = await tx.first<{ total: number; own: number }>(
        `SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE session_hash = ?) AS own
         FROM assistant_authorizations WHERE household_id = ?`, session, household,
      );
      if (open!.own >= OPEN_PER_SESSION || open!.total >= OPEN_PER_HOUSEHOLD) return null;
      await tx.run(
        `INSERT INTO assistant_authorizations (digest, session_hash, client_id, resource, redirect_uri, challenge, state, expires_at, household_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        hash(ticket), session, p.client_id, p.resource, p.redirect_uri, p.code_challenge, p.state ?? null, now + 10 * minute, household,
      );
      return true;
    });
    if (ok === null) return c.json({ error: 'temporarily_unavailable' }, 429, { 'Retry-After': '600' });
    if (!ok) return c.json({ error: 'invalid_request' }, 400);
    const choice = c.get('memberships').length > 1 ? `?household=${household}` : '';
    return c.redirect(`/connect${choice}#${ticket}`);
  });
  app.use(bodyLimit({ maxSize: 4096 }), async (c, next) => {
    if (c.req.header('origin') !== issuer) throw fail(403, 'Open this request in binventory.');
    return next();
  });
  app.post('/question', async (c) => {
    const { ticket } = await readBody(c, question);
    const row = await db.first<Pick<AssistantQuestion, 'name' | 'redirectUri'>>(
      `SELECT c.name, a.redirect_uri AS "redirectUri" FROM assistant_authorizations a JOIN assistant_clients c ON c.id = a.client_id
       WHERE a.digest = ? AND a.session_hash = ? AND a.access IS NULL AND a.expires_at > ? AND a.household_id = ?`,
      hash(ticket), c.get('session').id, Date.now(), requireHousehold(),
    );
    if (!row) throw expired();
    return c.json<AssistantQuestion>({
      ...row, person: c.get('session').userName, current: requireHousehold(),
      households: c.get('memberships').map(({ id, name }) => ({ id, name })),
    });
  });
  app.post('/answer', async (c) => {
    const { ticket, allow, household = requireHousehold() } = await readBody(c, decision);
    if (!c.get('memberships').some(({ id }) => id === household)) throw expired();
    const code = secret();
    const row = await db.transaction((tx) => {
      const where = `WHERE digest = ? AND session_hash = ? AND access IS NULL AND expires_at > ? AND household_id = ? RETURNING redirect_uri, state`;
      const now = Date.now();
      const args = [hash(ticket), c.get('session').id, now, requireHousehold()];
      return tx.first<{ redirect_uri: string; state: string | null }>(
        allow ? `UPDATE assistant_authorizations SET digest = ?, name = ?, access = ?, expires_at = ?, household_id = ? ${where}`
          : `DELETE FROM assistant_authorizations ${where}`,
        ...(allow ? [hash(code), allow.name, allow.access, now + minute, household, ...args] : args),
      );
    });
    if (!row) throw expired();
    const target = new URL(row.redirect_uri);
    if (row.state !== null) target.searchParams.set('state', row.state);
    if (allow) target.searchParams.set('code', code);
    else target.searchParams.set('error', 'access_denied');
    return c.json({ location: target.href });
  });
  return app;
}
