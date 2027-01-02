import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import type { Membership } from '../shared/households.js';
import type { AdminOverview, ManagedHousehold, ManagedPerson } from '../shared/operator.js';
import { DOLLAR, monthStart, POOL, PREMIUM_BUDGET, READINGS } from './claude-usage.js';
import { fail, readBody, type AppEnv } from './context.js';
import { FIRST, inHousehold, inShared } from './households.js';
import { removeProvider } from './household-sign-in.js';
import { endHouseholdAccess, invalidCodes, inviteHistory, inviteKey, makeInvite } from './invites.js';
import { HOUSEHOLD_BYTES } from './pending-files.js';
import { securityEvent } from './security-events.js';
import type { ActiveSession } from './sessions.js';
import { storedBytes } from './storage-usage.js';
import type { Database, Queries } from './storage.js';

const RECOVERY = 14 * 86_400_000;
function idOf(value: string) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw fail(404, 'Not found');
  return id;
}

const change = z.strictObject({ action: z.enum(['pause', 'resume', 'close', 'restore']) });

/** Never for who came in through a household's own provider. */
export const isOperator = async (db: Queries, { userId, only }: Pick<ActiveSession, 'userId' | 'only'>) =>
  only === null && Boolean(await db.first('SELECT 1 FROM users WHERE id = ? AND is_operator = 1', userId));

const listed = 'is_operator = 1 OR EXISTS (SELECT 1 FROM members WHERE user_id = users.id)';

async function people(db: Queries): Promise<ManagedPerson[]> {
  const users = await db.all<{ id: number; name: string }>(`SELECT id, name FROM users WHERE ${listed} ORDER BY lower(name), id`);
  const logins = await db.all<{ user_id: number; email: string | null; last: number }>(
    // The admin of a household's own provider chooses the addresses there.
    `SELECT user_id, CASE WHEN only_household_id IS NULL THEN email END AS email, last_used_at AS last FROM logins ORDER BY last_used_at DESC, id`,
  );
  const homes = await db.all<Membership & { user_id: number }>(
    `SELECT m.user_id, h.id, h.name, CASE WHEN m.role = 'owner' THEN 'owner' WHEN m.is_restricted = 1 THEN 'member' ELSE 'writer' END AS role FROM members m JOIN households h ON h.id = m.household_id ORDER BY h.id, m.user_id`,
  );
  return users.map(({ id, name }) => {
    const own = logins.filter((login) => login.user_id === id);
    return {
      id, name, emails: [...new Set(own.flatMap(({ email }) => email ?? []))], last: own[0]?.last ?? null,
      homes: homes.filter((home) => home.user_id === id).map(({ id, name, role }) => ({ id, name, role })),
    };
  });
}

interface Offers {
  claude: boolean;
  /** Whether a household can have a provider of its own. */
  canHaveOwn: boolean;
}

async function overview(db: Database, { claude, canHaveOwn }: Offers): Promise<AdminOverview> {
  const homes = await db.all<{ id: number; name: string; last: number | null; closed: number | null; paused: number; premium: number }>(
    'SELECT id, name, last_used_at AS last, closed_at AS closed, paused, premium FROM households ORDER BY id',
  );
  const members = await db.all<{ home: number; role: string; name: string }>(
    'SELECT m.household_id AS home, m.role, u.name FROM members m JOIN users u ON u.id = m.user_id ORDER BY m.user_id',
  );
  const own = new Set((await db.all<{ id: number }>('SELECT household_id AS id FROM household_sign_in ORDER BY household_id')).map(({ id }) => id));
  const people = await db.first<{ count: number }>(`SELECT COUNT(*) AS count FROM users WHERE ${listed}`);
  const now = Date.now();
  const mistypes = await db.first<{ count: number }>(
    'SELECT COUNT(*) AS count FROM invalid_invite_codes WHERE last_at >= ?', now - 86_400_000,
  );
  const usage = await db.all<{ id: number; readings: number; cost: number; shared: number }>(
    `SELECT household_id AS id, COUNT(*) AS readings, SUM(nanodollars) AS cost,
            SUM(CASE WHEN pooled = 1 THEN nanodollars ELSE 0 END) AS shared FROM claude_calls
     WHERE started_at >= ? AND nanodollars IS NOT NULL GROUP BY household_id ORDER BY household_id`, monthStart(now),
  );
  const households = await Promise.all(homes.map(async ({ id, name, last, closed, paused, premium }): Promise<ManagedHousehold> => {
    const people = members.filter((member) => member.home === id);
    const [things, bytes] = await inHousehold(id, () => Promise.all([
      db.first<{ count: number }>('SELECT COUNT(*) AS count FROM things WHERE removed_at IS NULL'),
      storedBytes(db),
    ]));
    const calls = usage.find((row) => row.id === id);
    return {
      id, name, last, state: closed === null ? 'open' : paused ? 'paused' : 'closed',
      restoreUntil: closed !== null && !paused ? closed + RECOVERY : null,
      people: people.length, owners: people.filter(({ role }) => role === 'owner').map((owner) => owner.name),
      premium: Boolean(premium), ...(canHaveOwn && { ownSignIn: own.has(id) }), things: things!.count, bytes, storageLimit: id === FIRST ? null : HOUSEHOLD_BYTES,
      readings: calls?.readings ?? 0, dollars: Number(calls?.cost ?? 0) / DOLLAR,
      budget: premium && id !== FIRST
        ? { dollars: (Number(calls?.cost ?? 0) - Number(calls?.shared ?? 0)) / DOLLAR, limit: PREMIUM_BUDGET / DOLLAR } : null,
    };
  }));
  return {
    claude: claude || usage.length > 0, households, people: people!.count, recentMistypes: mistypes!.count, readingLimit: READINGS,
    sharedDollars: usage.reduce((sum, row) => sum + Number(row.shared), 0) / DOLLAR, sharedLimit: POOL / DOLLAR,
  };
}

export function operatorRoutes(db: Database, publicUrl: string, enabled: boolean, secret: string, offers: Offers) {
  const app = new Hono<AppEnv>();
  const key = inviteKey(secret, 'start');
  app.use(async (c, next) => {
    if (!await isOperator(db, c.get('session'))) throw fail(404, 'Not found');
    return inShared(next);
  });
  app.use(bodyLimit({ maxSize: 4096 }));
  const build = process.env['COMMIT'] || 'local';
  app.get('/build', (c) => c.json(build));
  app.get('/', async (c) => c.json(await overview(db, offers)));
  app.get('/people', async (c) => c.json(await people(db)));
  app.get('/invites', async (c) => {
    const { rows, total } = await inviteHistory(db, c.get('session').userId, key, publicUrl, Number(c.req.query('limit') ?? 4), false, null);
    return c.json({ enabled, invites: rows, total });
  });
  app.get('/invalid-codes', async (c) => c.json(await invalidCodes(db, c.req.query('before'))));
  app.post('/invites', async (c) => {
    if (!enabled) throw fail(403, 'Invites for new spaces are off.');
    const person = c.get('session').userId;
    const invite = await db.transaction((tx) => makeInvite(tx, person, publicUrl, secret, null));
    securityEvent(person, { event: 'invite-created', invite: invite.id });
    return c.json(invite, 201);
  });
  app.delete('/invites/:id', async (c) => {
    const invite = idOf(c.req.param('id'));
    await db.run(
      `UPDATE invites SET canceled_at = ?1 WHERE id = ?2 AND created_by = ?3 AND household_id IS NULL
       AND accepted_by IS NULL AND canceled_at IS NULL AND expires_at > ?1`,
      Date.now(), invite, c.get('session').userId,
    );
    securityEvent(c.get('session').userId, { event: 'invite-canceled', invite });
    return c.body(null, 204);
  });
  app.put('/homes/:id/premium', async (c) => {
    const household = idOf(c.req.param('id'));
    const { premium } = await readBody(c, z.strictObject({ premium: z.boolean() }));
    const found = await db.first('UPDATE households SET premium = ? WHERE id = ? RETURNING id', Number(premium), household);
    if (!found) throw fail(404, 'Space not found.');
    securityEvent(c.get('session').userId, { event: premium ? 'premium-on' : 'premium-off', household });
    return c.body(null, 204);
  });
  app.put('/homes/:id/sign-in', async (c) => {
    const household = idOf(c.req.param('id'));
    const { allowed } = await readBody(c, z.strictObject({ allowed: z.boolean() }));
    await db.transaction(async (tx) => {
      if (!await tx.first('SELECT 1 FROM households WHERE id = ?', household)) throw fail(404, 'Space not found.');
      if (allowed) return tx.run('INSERT INTO household_sign_in (household_id, revision) VALUES (?, 0) ON CONFLICT DO NOTHING', household);
      await removeProvider(tx, household);
      await tx.run('DELETE FROM household_sign_in WHERE household_id = ?', household);
    });
    securityEvent(c.get('session').userId, { event: allowed ? 'sign-in-allowed' : 'sign-in-forbidden', household });
    return c.body(null, 204);
  });
  app.put('/homes/:id', async (c) => {
    const id = idOf(c.req.param('id'));
    const { action } = await readBody(c, change);
    const now = Date.now();
    await db.transaction(async (tx) => {
      const state = await tx.first<{ closed: number | null; paused: number }>(
        'SELECT closed_at AS closed, paused FROM households WHERE id = ?', id,
      );
      if (!state) throw fail(404, 'Space not found.');
      const { closed, paused } = state;
      const wasClosed = closed !== null && !paused;
      if (action === 'restore' && wasClosed && closed + RECOVERY <= now) throw fail(409, 'The 14 days are up.');
      if ((wasClosed && (action === 'resume' || action === 'pause')) || (paused && action === 'restore')) {
        throw fail(409, 'The space changed. Refresh and try again.');
      }
      const stop = action === 'pause' || action === 'close';
      if ((action === 'pause' && paused) || (action === 'close' && wasClosed) || (!stop && closed === null)) return;
      const saved = await tx.first(
        `UPDATE households SET closed_at = ?, paused = ? WHERE id = ? AND paused = ? AND COALESCE(closed_at, -1) = ? RETURNING id`,
        stop ? now : null, Number(action === 'pause'), id, paused, closed ?? -1,
      );
      if (!saved) throw fail(409, 'The space changed. Refresh and try again.');
      if (action === 'close') await inHousehold(id, () => endHouseholdAccess(tx));
    });
    securityEvent(c.get('session').userId, { event: action, household: id });
    await inHousehold(id, () => db.announce(''));
    return c.body(null, 204);
  });
  return app;
}
