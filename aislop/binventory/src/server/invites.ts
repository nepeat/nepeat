import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, randomInt } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { givenRole, householdChange, type GivenRole, type HouseholdChange } from '../shared/households.js';
import { ID_CHARACTERS } from '../shared/codes.js';
import type { Household, HouseholdInvite, InvalidCodes, NewInvite } from '../shared/types.js';
import { actorFor, changeOnce, fail, readBody, type AppEnv } from './context.js';
import { revokeCreatedStations } from './daemon-auth.js';
import { isLimited, requireHousehold, setWriter } from './households.js';
import { securityEvent } from './security-events.js';
import { hash } from './sessions.js';
import { turnOff, turnOffIfSetBy } from './sign-in-scope.js';
import type { Database, Queries } from './storage.js';

const WEEK = 7 * 24 * 60 * 60 * 1000;
const PAGE_SIZE = 25;

export const codeHash = (code: string) => hash(code.toLowerCase());

const keyedHash = (key: Buffer, hash: string) => `v1:${createHmac('sha256', key).update(hash).digest('hex')}`;

/** What an invite can be stored under: the keyed hash of its code, or the plain one of an earlier version until `keyInvites` has run. */
export const lookupHashes = (key: Buffer, hash: string) => [keyedHash(key, hash), hash] as const;

export interface InviteProof {
  id: number;
  hashes: readonly [string, string];
}

export interface Invite {
  id: number;
  inviter: string;
  household: string;
  expires_at: number;
  canceled_at: number | null;
  accepted_by: number | null;
  household_id: number | null;
  created_by: number;
  is_restricted: number | null;
}

export const findInvite = (db: Queries, hashes: InviteProof['hashes']) =>
  db.first<Invite>(
    `SELECT i.id, u.name AS inviter, COALESCE(h.name, '') AS household, i.expires_at, i.canceled_at, i.accepted_by, i.household_id, i.created_by, i.is_restricted
     FROM invites i JOIN users u ON u.id = i.created_by LEFT JOIN households h ON h.id = i.household_id
     WHERE i.code_hash IN (?, ?) AND h.closed_at IS NULL`,
    ...hashes,
  );

export function problemWith(invite: Invite | undefined) {
  if (!invite) return 'That code didn’t work';
  if (invite.canceled_at !== null) return 'This invite was canceled';
  if (invite.accepted_by !== null) return 'This invite has already been used';
  if (invite.expires_at <= Date.now()) return 'This invite has expired';
  return null;
}

export const isAdmin = async (db: Queries, userId: number) =>
  !isLimited() && Boolean(await db.first("SELECT 1 FROM members m JOIN households h ON h.id = m.household_id WHERE h.id = ? AND h.closed_at IS NULL AND m.user_id = ? AND m.role = 'owner'", requireHousehold(), userId));

export const inviteKey = (secret: string, scope: 'household' | 'start' | 'lookup') =>
  Buffer.from(hkdfSync('sha256', secret, '', `binventory:${scope}-invites:v1`, 32));

function seal(code: string, key: Buffer, home: number | null, stored: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(`${home}:${stored}`));
  return Buffer.concat([nonce, cipher.update(code), cipher.final(), cipher.getAuthTag()]).toString('base64url');
}

function readCode(sealed: string | null, key: Buffer, home: number | null, stored: string) {
  if (!sealed) return null;
  try {
    const bytes = Buffer.from(sealed, 'base64url');
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(`${home}:${stored}`));
    cipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString();
  } catch {
    return null;
  }
}

const inviteLink = (publicUrl: string, code: string) => `${publicUrl}/auth/invite#${code}`;

/** Earlier versions stored the plain hash of a code. */
export async function keyInvites(db: Queries, secret: string) {
  const lookupKey = inviteKey(secret, 'lookup');
  const rows = await db.all<{ id: number; household_id: number | null; code_hash: string; sealed_code: string | null }>(
    "SELECT id, household_id, code_hash, sealed_code FROM invites WHERE code_hash NOT LIKE 'v1:%' ORDER BY id",
  );
  for (const { id, household_id: home, code_hash: plain, sealed_code: sealed } of rows) {
    const key = inviteKey(secret, home === null ? 'start' : 'household');
    const stored = keyedHash(lookupKey, plain);
    const code = readCode(sealed, key, home, plain);
    await db.run('UPDATE invites SET code_hash = ?, sealed_code = ? WHERE id = ?', stored, code && seal(code, key, home, stored), id);
  }
}

export async function makeInvite(db: Queries, userId: number, publicUrl: string, secret: string, home: number | null, role: GivenRole = 'writer'): Promise<NewInvite> {
  const key = inviteKey(secret, home === null ? 'start' : 'household');
  const lookupKey = inviteKey(secret, 'lookup');
  for (;;) {
    const code = Array.from({ length: 9 }, () => ID_CHARACTERS[randomInt(ID_CHARACTERS.length)]).join('');
    if (await db.first('SELECT 1 FROM invalid_invite_codes WHERE lower(code) = ?', code)) continue;
    const now = Date.now();
    const stored = keyedHash(lookupKey, codeHash(code));
    const invite = await db.first<{ id: number }>(
      `INSERT INTO invites (code_hash, created_by, expires_at, household_id, created_at, sealed_code, is_restricted) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (code_hash) DO NOTHING RETURNING id`,
      stored, userId, now + WEEK, home, now, seal(code, key, home, stored), role === 'member' ? 1 : null,
    );
    if (invite) return { id: invite.id, code: code.toUpperCase(), link: inviteLink(publicUrl, code) };
  }
}

export async function inviteHistory(
  db: Queries, userId: number, key: Buffer, publicUrl: string, limit: number, onlyOpen: boolean, home: number | null = requireHousehold(),
) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw fail(400, 'Invalid invite count');
  const scope = home === null ? 'WHERE i.household_id IS NULL AND i.created_by = ?' :
    `JOIN members m ON m.household_id = i.household_id AND m.user_id = ?
     JOIN households h ON h.id = i.household_id AND h.closed_at IS NULL
     WHERE i.household_id = ?`;
  const now = Date.now();
  const rows = await db.all<{
    id: number; code_hash: string; sealed_code: string | null; creator: string; created_at: number | null;
    expires_at: number; canceled_at: number | null; is_restricted: number | null; recipient: string | null; total: number;
  }>(
    `SELECT i.id, i.code_hash, i.sealed_code, maker.name AS creator, i.created_at, i.expires_at,
            i.canceled_at, i.is_restricted, guest.name AS recipient, count(*) OVER () AS total
     FROM invites i JOIN users maker ON maker.id = i.created_by LEFT JOIN users guest ON guest.id = i.accepted_by
     ${scope} ${onlyOpen ? 'AND i.canceled_at IS NULL AND i.accepted_by IS NULL AND i.expires_at > ?' : ''}
     ORDER BY i.id DESC LIMIT ?`,
    userId, ...(home === null ? [] : [home]), ...(onlyOpen ? [now] : []), limit,
  );
  const invites = rows.map((row): HouseholdInvite => {
    const code = readCode(row.sealed_code, key, home, row.code_hash);
    const status = row.recipient !== null ? 'used' : row.canceled_at !== null && row.canceled_at < row.expires_at ? 'canceled'
      : row.expires_at <= now ? 'expired' : 'open';
    return {
      id: row.id, createdBy: row.creator, createdAt: row.created_at ?? row.expires_at - WEEK,
      expiresAt: row.expires_at, usedBy: row.recipient, status, ...(home !== null && { role: row.is_restricted ? 'member' : 'writer' }), code: code?.toUpperCase() ?? null,
      link: code && status === 'open' ? inviteLink(publicUrl, code) : null,
    };
  });
  return { rows: invites, total: rows[0]?.total ?? 0 };
}

async function household(db: Queries, { name, role }: Pick<Household, 'name' | 'role'>): Promise<Household> {
  const id = requireHousehold();
  const users = await db.all<{ id: number; name: string; role: string; is_restricted: number | null }>(
    'SELECT u.id, u.name, m.role, m.is_restricted FROM members m JOIN users u ON u.id = m.user_id WHERE m.household_id = ? ORDER BY u.id', id,
  );
  const logins = role === 'owner' ? await db.all<{ user_id: number; email: string }>(
    `SELECT l.user_id, l.email FROM logins l JOIN members m ON m.user_id = l.user_id
     WHERE m.household_id = ? AND (l.only_household_id IS NULL OR l.only_household_id = m.household_id) ORDER BY l.id`, id,
  ) : [];
  return {
    name, role,
    country: (await db.first<{ country: string }>('SELECT country FROM households WHERE id = ?', id))!.country,
    people: users.map(({ id, name, role, is_restricted: restricted }) => ({
      id, name, admin: role === 'owner', ...(restricted && role !== 'owner' && { restricted: true }), emails: logins.filter((login) => login.user_id === id).map(({ email }) => email),
    })),
    invites: role === 'owner' ? await db.all(
      `SELECT id, expires_at AS "expiresAt" FROM invites
       WHERE household_id = ? AND canceled_at IS NULL AND accepted_by IS NULL AND expires_at > ? ORDER BY id DESC`,
      id, Date.now(),
    ) : [],
  };
}

export async function invalidCodes(db: Queries, before: string | undefined): Promise<InvalidCodes> {
  const cursor = before?.split(':').map(Number);
  if (cursor && (cursor.length !== 2 || !cursor.every(Number.isSafeInteger))) throw fail(400, 'Invalid page');
  const codes = await db.all<InvalidCodes['codes'][number]>(
    `SELECT id, code, attempts, over_limit AS "overLimit", first_at AS "firstAt", last_at AS "lastAt"
     FROM invalid_invite_codes ${cursor ? 'WHERE (last_at, id) < (?, ?)' : ''}
     ORDER BY last_at DESC, id DESC LIMIT ?`,
    ...(cursor ?? []), PAGE_SIZE + 1,
  );
  const more = codes.length > PAGE_SIZE;
  if (more) codes.pop();
  const last = codes.at(-1);
  return { codes, next: more && last ? `${last.lastAt}:${last.id}` : null };
}

async function checkOwner(db: Queries, userId: number) {
  if (!await isAdmin(db, userId)) throw fail(403, 'Only owners can manage the space.');
}

async function cancelOpenInvites(db: Queries, userId?: number) {
  await db.run(
    `UPDATE invites SET canceled_at = ? WHERE household_id = ? AND accepted_by IS NULL AND canceled_at IS NULL
     ${userId === undefined ? '' : 'AND created_by = ?'}`, Date.now(), requireHousehold(), ...(userId === undefined ? [] : [userId]),
  );
}

/** Saves of two households do not wait for each other, and a person can be in both. This waits for whoever changes the same person. */
export const holdPerson = (db: Queries, id: number) => db.run('UPDATE users SET name = name WHERE id = ?', id);

export async function endHouseholdAccess(db: Queries) {
  const home = requireHousehold();
  await cancelOpenInvites(db);
  await turnOff(db, home);
  await db.run('DELETE FROM assistant_authorizations WHERE household_id = ?', home);
  await db.run('UPDATE assistant_tokens SET revoked_at = ? WHERE household_id = ? AND revoked_at IS NULL', Date.now(), home);
}

async function removePerson(db: Queries, id: number, leaving: boolean) {
  const home = requireHousehold();
  await holdPerson(db, id);
  if (leaving && !await db.first("SELECT 1 FROM members WHERE household_id = ? AND user_id <> ? AND role = 'owner'", home, id)) {
    throw fail(409, 'Hand over ownership or close the space first.');
  }
  const removed = await db.first('DELETE FROM members WHERE household_id = ? AND user_id = ? RETURNING user_id', home, id);
  if (!removed) throw fail(409, 'This person is not a member of the space.');
  await revokeCreatedStations(db, id);
  await cancelOpenInvites(db);
  await turnOffIfSetBy(db, home, id);
  if (!leaving) {
    const now = Date.now();
    await db.run(
      `INSERT INTO removed_people (household_id, issuer, subject, name, removed_at)
       SELECT CAST(? AS BIGINT), l.issuer, l.subject, u.name, CAST(? AS BIGINT) FROM logins l JOIN users u ON u.id = l.user_id
       WHERE l.user_id = ? AND (l.only_household_id IS NULL OR l.only_household_id = ?)
       UNION SELECT CAST(? AS BIGINT), 'mailto', l.email, u.name, CAST(? AS BIGINT) FROM logins l JOIN users u ON u.id = l.user_id
       WHERE l.user_id = ? AND l.email <> '' AND (l.only_household_id IS NULL OR l.only_household_id = ?)
       ON CONFLICT (household_id, issuer, subject) DO UPDATE SET name = excluded.name, removed_at = excluded.removed_at`, home, now, id, home, home, now, id, home,
    );
  }
  await db.run('DELETE FROM logins WHERE user_id = ? AND only_household_id = ?', id, home);
  const invite = await db.first<{ id: number }>(
    'UPDATE invites SET removed_at = ? WHERE household_id = ? AND accepted_by = ? AND removed_at IS NULL RETURNING id',
    Date.now(), home, id,
  );
  await db.run(
    `DELETE FROM assistant_authorizations WHERE household_id = ? AND session_hash IN
     (SELECT s.token_hash FROM sessions s JOIN logins l ON l.id = s.login_id WHERE l.user_id = ?)`, home, id,
  );
  await db.run(
    `UPDATE assistant_tokens SET revoked_at = ? WHERE household_id = ? AND revoked_at IS NULL
     AND login_id IN (SELECT id FROM logins WHERE user_id = ?)`, Date.now(), home, id,
  );
  if (!(await db.first('SELECT 1 FROM members WHERE user_id = ?', id)) &&
      !(await db.first('SELECT 1 FROM users WHERE id = ? AND is_operator = 1', id))) {
    await db.run('DELETE FROM approvals WHERE user_id = ?', id);
    await db.run('DELETE FROM logins WHERE user_id = ?', id);
  }
  return invite?.id ?? 0;
}

async function manage(db: Queries, userId: number, input: HouseholdChange) {
  const home = requireHousehold();
  if (input.action === 'leave') {
    // Leaving the last household takes all logins away.
    if (isLimited() && await db.first('SELECT 1 FROM logins WHERE user_id = ? AND only_household_id IS NULL', userId)) throw fail(403, 'Sign in with another login to leave this space.');
    await removePerson(db, userId, true);
    return;
  }
  await checkOwner(db, userId);
  switch (input.action) {
    case 'rename':
      await db.run('UPDATE households SET name = ?, country = ? WHERE id = ? AND closed_at IS NULL', input.name, input.country, home);
      break;
    case 'close': {
      const closed = await db.first(
        'UPDATE households SET closed_at = ? WHERE id = ? AND name = ? AND closed_at IS NULL RETURNING id',
        Date.now(), home, input.name,
      );
      if (!closed) throw fail(409, 'The space name does not match.');
      await endHouseholdAccess(db);
      break;
    }
    case 'role':
      if (!await setWriter(db, home, input.person, input.role === 'writer')) throw fail(409, 'This person is an owner or no longer here.');
      break;
    case 'promote':
    case 'handover': {
      if (input.person === userId) throw fail(409, 'Choose another person.');
      const promoted = await db.first(
        "UPDATE members SET role = 'owner', is_restricted = NULL WHERE household_id = ? AND user_id = ? RETURNING user_id", home, input.person,
      );
      if (!promoted) throw fail(409, 'This person is not a member of the space.');
      if (input.action === 'handover') {
        await db.run("UPDATE members SET role = 'member' WHERE household_id = ? AND user_id = ?", home, userId);
        await cancelOpenInvites(db, userId);
        await turnOffIfSetBy(db, home, userId);
      }
    }
  }
}

export function householdRoutes(db: Database, publicUrl: string, secret: string) {
  const app = new Hono<AppEnv>();
  const key = inviteKey(secret, 'household');
  app.get('/people', async (c) => c.json(await household(db, c.get('household'))));
  // Whoever reads a code can come in with another login, and stay.
  app.get('/invites', async (c) => c.json(isLimited() ? { rows: [], total: 0 } : await inviteHistory(
    db, c.get('session').userId, key, publicUrl, Number(c.req.query('limit') ?? 4), c.req.query('open') === '1',
  )));
  app.post('/', async (c) => {
    const input = await readBody(c, householdChange);
    const actor = actorFor(c, db);
    await changeOnce(actor, ['household', input], ({ db, userId }) => manage(db, userId, input));
    securityEvent(actor.userId, { event: input.action, household: requireHousehold(), ...('person' in input && { target: input.person }) });
    return c.body(null, 204);
  });
  app.use(async (c, next) => {
    await checkOwner(db, c.get('session').userId);
    return next();
  });
  app.get('/', async (c) => c.json(await household(db, c.get('household'))));
  app.post('/invites', async (c) => {
    const person = c.get('session').userId;
    // A page from before the roles names none, and says that whoever comes can edit everything.
    const { role = 'writer' } = c.req.header('content-type') ? await readBody(c, z.strictObject({ role: givenRole.optional() })) : {};
    const invite = await db.transaction(async (tx) => {
      await checkOwner(tx, person);
      return makeInvite(tx, person, publicUrl, secret, requireHousehold(), role);
    });
    securityEvent(person, { event: 'invite-created', invite: invite.id });
    return c.json(invite, 201);
  });
  app.delete('/invites/:id', async (c) => {
    const canceled = await db.transaction(async (tx) => {
      await checkOwner(tx, c.get('session').userId);
      return tx.first<{ id: number }>(
        `UPDATE invites SET canceled_at = ?1 WHERE id = ?2 AND household_id = ?3 AND accepted_by IS NULL
         AND canceled_at IS NULL AND expires_at > ?1 RETURNING id`,
        Date.now(), Number(c.req.param('id')), requireHousehold(),
      );
    });
    if (!canceled) throw fail(409, 'That invite is no longer open.');
    securityEvent(c.get('session').userId, { event: 'invite-canceled', invite: canceled.id });
    return c.body(null, 204);
  });
  app.delete('/people/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const actor = actorFor(c, db);
    if (actor.userId === id) throw fail(409, 'Choose Leave this space instead.');
    const invite = await changeOnce(actor, ['remove-person', id], async ({ db, userId }) => {
      await checkOwner(db, userId);
      return removePerson(db, id, false);
    });
    securityEvent(actor.userId, { event: 'person-removed', removed: id, invite });
    return c.body(null, 204);
  });
  return app;
}
