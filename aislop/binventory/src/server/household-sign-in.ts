import { randomInt } from 'node:crypto';
import { Hono } from 'hono';
import * as oidc from 'openid-client';
import { ID_CHARACTERS } from '../shared/codes.js';
import { householdSignInInput, type HouseholdSignIn, type HouseholdSignInInput } from '../shared/household-sign-in.js';
import { fail, readBody, type AppEnv } from './context.js';
import { requireHousehold } from './households.js';
import { isAdmin } from './invites.js';
import { limitCalls } from './limit-calls.js';
import { publicFetch } from './public-fetch.js';
import { seal, unseal } from './sealed.js';
import { securityEvent } from './security-events.js';
import { isRecent } from './sessions.js';
import type { Provider, SignInSettings } from './settings.js';
import { householdIssuer, turnOff } from './sign-in-scope.js';
import type { Database, Queries } from './storage.js';

export interface HouseholdProvider extends Provider {
  household: number;
  revision: number;
  address: string;
}

interface Row {
  household_id: number;
  address: string;
  name: string;
  issuer: string;
  client_id: string;
  sealed_secret: string;
  revision: number;
  tested_revision: number | null;
  enabled_at: number | null;
  is_open: number | null;
  member_group: string | null;
  writer_group: string | null;
}

export const ANSWERS_WITHIN_SECONDS = 10;
export const HOUSEHOLD_CONFIRMED = '/account/household?sign-in=confirmed';
const ANOTHER = 'household:';

/** A secret that is moved to another household, issuer or client cannot be read. */
const bound = (row: Pick<Row, 'household_id' | 'issuer' | 'client_id'>) => [row.household_id, row.issuer, row.client_id];

const callbackOf = (household: number) => `/auth/callback/home/${household}`;

function providerOf(row: Row | undefined, settings: SignInSettings): HouseholdProvider | null {
  const secret = row && settings.households && unseal(row.sealed_secret, settings.households.key, bound(row));
  if (!row || !secret) return null;
  return {
    id: `${ANOTHER}${row.household_id}:${row.revision}`, name: row.name, issuer: row.issuer, key: householdIssuer(row.household_id, row.issuer),
    clientId: row.client_id, clientSecret: secret, callback: callbackOf(row.household_id),
    household: row.household_id, revision: row.revision, address: row.address, isAsked: true,
    ...(row.is_open === 1 && { opens: row.household_id }), ...(row.member_group && { memberGroup: row.member_group }), ...(row.writer_group && { writerGroup: row.writer_group }),
  };
}

const SET = `SELECT w.* FROM household_sign_in w JOIN households h ON h.id = w.household_id AND h.closed_at IS NULL
  WHERE w.issuer IS NOT NULL AND w.sealed_secret IS NOT NULL`;

/** The provider of a household, also one that is off, for its owner to test. */
export const readProvider = async (db: Queries, household: number, settings: SignInSettings) =>
  settings.households ? providerOf(await db.first<Row>(`${SET} AND w.household_id = ?`, household), settings) : null;

export const openProvider = async (db: Queries, household: number, settings: SignInSettings) =>
  settings.households ? providerOf(await db.first<Row>(`${SET} AND w.enabled_at IS NOT NULL AND w.household_id = ?`, household), settings) : null;

export const providerAt = async (db: Queries, address: string | undefined, settings: SignInSettings) =>
  settings.households && address && /^[a-z\d]{16}$/.test(address)
    ? providerOf(await db.first<Row>(`${SET} AND w.enabled_at IS NOT NULL AND w.address = ?`, address), settings) : null;

/** For the calls to an address that an owner typed. */
export const fetchFor = (household: number, settings: SignInSettings) =>
  publicFetch(settings.households!.privateHosts.filter((allowed) => allowed.household === household).map(({ host }) => host));

export const passTest = async (db: Queries, { household, revision }: HouseholdProvider) =>
  (await db.first('UPDATE household_sign_in SET tested_revision = ? WHERE household_id = ? AND revision = ? RETURNING household_id', revision, household, revision)) !== undefined;

/** Holds its row, so that turning it off waits for the end of the transaction. */
export const stillOpen = async (db: Queries, { household, revision }: HouseholdProvider) =>
  (await db.first('UPDATE household_sign_in SET revision = revision WHERE household_id = ? AND revision = ? AND enabled_at IS NOT NULL RETURNING household_id', household, revision)) !== undefined;

/** People copy the address of the settings document, or leave out the slash at the end that Authentik has. */
async function findIssuer(typed: string, fetch: oidc.CustomFetch, clientId: string): Promise<string> {
  const wrong = () => fail(400, 'No sign-in service answered at this issuer.');
  const address = typed.replace(/\/\.well-known\/openid-configuration\/?$/, '');
  if (!URL.canParse(address) || new URL(address).protocol !== 'https:' || /[?#]/.test(address)) throw fail(400, 'The issuer must be an https address.');
  const without = address.replace(/\/+$/, '');
  for (const issuer of address.endsWith('/') ? [`${without}/`, without] : [without, `${without}/`]) {
    try {
      const found = await oidc.discovery(new URL(issuer), clientId, undefined, oidc.None(), { [oidc.customFetch]: fetch, timeout: ANSWERS_WITHIN_SECONDS });
      const { issuer: name, authorization_endpoint: page } = found.serverMetadata();
      if (name.replace(/\/+$/, '') === without && page && new URL(page).protocol === 'https:') return name;
    } catch {
      continue;
    }
  }
  throw wrong();
}

interface Options {
  db: Database;
  settings: SignInSettings;
  /** Stands in for the network in tests. */
  fetch?: oidc.CustomFetch | undefined;
  confirmPath(session: AppEnv['Variables']['session'], to: string): string;
}

export function householdSignInRoutes({ db, settings, fetch, confirmPath }: Options) {
  const app = new Hono<AppEnv>();
  const limited = limitCalls({ perHour: 60, busy: 'Wait for the last one to finish.', tooMany: 'Too many tries. Try again in an hour.' });
  const key = settings.households?.key;

  app.use(async (c, next) => {
    if (!await isAdmin(db, c.get('session').userId)) throw fail(403, 'Only owners can change how people sign in.');
    if (!key || !await db.first('SELECT 1 FROM household_sign_in WHERE household_id = ?', requireHousehold())) {
      return c.req.method === 'GET' ? c.json(null) : c.json({ error: 'This space cannot have its own sign-in.' }, 403);
    }
    if (c.req.method !== 'GET' && !isRecent(c.get('session'))) return c.json({ location: confirmPath(c.get('session'), HOUSEHOLD_CONFIRMED) });
    return next();
  });

  app.get('/', async (c) => {
    const household = requireHousehold();
    const address = Array.from({ length: 16 }, () => ID_CHARACTERS[randomInt(ID_CHARACTERS.length)]).join('').toLowerCase();
    await db.run('UPDATE household_sign_in SET address = ? WHERE household_id = ? AND address IS NULL', address, household);
    const row = (await db.first<Row>('SELECT * FROM household_sign_in WHERE household_id = ?', household))!;
    const left = await db.first<{ count: number }>(
      `SELECT COUNT(DISTINCT l.user_id) AS count FROM logins l WHERE l.only_household_id = ?
       AND NOT EXISTS (SELECT 1 FROM logins o WHERE o.user_id = l.user_id AND o.only_household_id IS NULL)`, household,
    );
    const assistants = await db.all<{ name: string }>(
      `SELECT a.name FROM assistant_tokens a JOIN logins l ON l.id = a.login_id
       WHERE l.only_household_id = ? AND a.revoked_at IS NULL AND a.expires_at > ? ORDER BY a.id`, household, Date.now(),
    );
    return c.json<HouseholdSignIn>({
      provider: row.issuer ? {
        name: row.name, issuer: row.issuer, clientId: row.client_id, isOpen: row.is_open === 1, group: row.member_group ?? '', writers: row.writer_group ?? '',
        state: row.enabled_at !== null ? 'on' : row.tested_revision === row.revision ? 'tested' : 'untested',
      } : null,
      callback: settings.publicUrl + callbackOf(household), page: `${settings.publicUrl}/auth/home/${row.address}`,
      onlyWay: left!.count, assistants: assistants.map(({ name }) => name),
      confirm: isRecent(c.get('session')) ? null : confirmPath(c.get('session'), HOUSEHOLD_CONFIRMED),
    });
  });

  const save = async (person: number, household: number, { name, clientId, secret, issuer: typed, isOpen, group, writers }: HouseholdSignInInput) => {
    const before = await readProvider(db, household, settings);
    const { revision } = (await db.first<{ revision: number }>('SELECT revision FROM household_sign_in WHERE household_id = ?', household))!;
    const issuer = before?.issuer === typed ? typed : await findIssuer(typed, fetch ?? fetchFor(household, settings), clientId);
    const isSame = before?.issuer === issuer && before.clientId === clientId;
    if (!secret && !isSame) throw fail(400, 'Enter the client secret.');
    const sealed = secret && seal(secret, key!, bound({ household_id: household, issuer, client_id: clientId }));
    await db.transaction(async (tx) => {
      if (!await isAdmin(tx, person)) throw fail(403, 'Only owners can change how people sign in.');
      // With a new revision, a sign-in that is under way under the old rules ends. What was tested stays so.
      const saved = await tx.first(
        `UPDATE household_sign_in SET name = ?, is_open = ?, member_group = ?, writer_group = ?, revision = revision + 1,
           tested_revision = CASE WHEN tested_revision = revision THEN revision + 1 END WHERE household_id = ? AND revision = ? RETURNING household_id`,
        name, isOpen ? 1 : 0, group || null, writers || null, household, revision,
      );
      if (!saved) throw fail(409, 'Somebody else changed this. Open it again.');
      if (sealed) {
        await turnOff(tx, household);
        // Whoever was known to the old one is somebody else to the new one.
        await tx.run('DELETE FROM logins WHERE only_household_id = ? AND issuer <> ?', household, householdIssuer(household, issuer));
        await tx.run(
          'UPDATE household_sign_in SET name = ?, issuer = ?, client_id = ?, sealed_secret = ?, revision = revision + 1, changed_by = ? WHERE household_id = ?',
          name, issuer, clientId, sealed, person, household,
        );
      }
    });
    securityEvent(person, { event: 'sign-in-set', household });
  };

  app.put('/', async (c) => {
    const input = await readBody(c, householdSignInInput);
    const { userId } = c.get('session');
    await limited(userId, () => save(userId, requireHousehold(), input));
    return c.body(null, 204);
  });

  app.post('/on', async (c) => {
    const household = requireHousehold();
    const { userId } = c.get('session');
    const on = await db.transaction(async (tx) => await isAdmin(tx, userId) && tx.first(
      'UPDATE household_sign_in SET enabled_at = COALESCE(enabled_at, ?) WHERE household_id = ? AND tested_revision = revision RETURNING household_id', Date.now(), household,
    ));
    if (!on) throw fail(409, 'Test it first.');
    securityEvent(userId, { event: 'sign-in-on', household });
    return c.body(null, 204);
  });

  app.post('/off', async (c) => {
    const household = requireHousehold();
    await db.transaction((tx) => turnOff(tx, household));
    securityEvent(c.get('session').userId, { event: 'sign-in-off', household });
    return c.body(null, 204);
  });

  app.delete('/', async (c) => {
    const household = requireHousehold();
    await db.transaction((tx) => removeProvider(tx, household));
    securityEvent(c.get('session').userId, { event: 'sign-in-removed', household });
    return c.body(null, 204);
  });
  return app;
}

export async function removeProvider(db: Queries, household: number) {
  await turnOff(db, household);
  await db.run('DELETE FROM logins WHERE only_household_id = ?', household);
  await db.run(
    'UPDATE household_sign_in SET name = NULL, issuer = NULL, client_id = NULL, sealed_secret = NULL, is_open = NULL, member_group = NULL, writer_group = NULL, revision = revision + 1, changed_by = NULL WHERE household_id = ?', household,
  );
}
