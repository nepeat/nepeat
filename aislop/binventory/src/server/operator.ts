import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import type { AdminLand, ManagedHousehold } from '../shared/operator.js';
import { monthStart } from './claude-usage.js';
import { fail, readBody, type AppEnv } from './context.js';
import { inHousehold, inShared } from './households.js';
import { invalidCodes, makeInvite } from './invites.js';
import { securityEvent } from './security-events.js';
import { storedBytes } from './storage-usage.js';
import type { Database, Queries } from './storage.js';

export const LAND = '/admin-land';
const RECOVERY = 14 * 86_400_000;
function idOf(value: string) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw fail(404, 'Not found');
  return id;
}

const change = z.strictObject({ action: z.enum(['pause', 'resume', 'close', 'restore']) });

export const isOperator = async (db: Queries, person: number) =>
  Boolean(await db.first('SELECT 1 FROM users WHERE id = ? AND is_operator = 1', person));

async function overview(db: Database, enabled: boolean): Promise<AdminLand> {
  const homes = await db.all<{ id: number; name: string; last: number | null; closed: number | null; paused: number }>(
    'SELECT id, name, last_used_at AS last, closed_at AS closed, paused FROM households ORDER BY id',
  );
  const members = await db.all<{ home: number; role: string; name: string }>(
    'SELECT m.household_id AS home, m.role, u.name FROM members m JOIN users u ON u.id = m.user_id ORDER BY m.user_id',
  );
  const people = await db.all<{ id: number; name: string; premium: number }>(
    'SELECT id, name, premium FROM users WHERE is_operator = 1 OR EXISTS (SELECT 1 FROM members WHERE user_id = users.id) ORDER BY lower(name), id',
  );
  const now = Date.now();
  const usage = await db.all<{ id: number; readings: number; cost: number }>(
    `SELECT household_id AS id, COUNT(*) AS readings, SUM(nanodollars) AS cost FROM claude_calls
     WHERE started_at >= ? AND nanodollars IS NOT NULL GROUP BY household_id ORDER BY household_id`, monthStart(now),
  );
  const households = await Promise.all(homes.map(async ({ id, name, last, closed, paused }): Promise<ManagedHousehold> => {
    const own = members.filter((member) => member.home === id);
    const [things, bytes] = await inHousehold(id, () => Promise.all([
      db.first<{ count: number }>('SELECT COUNT(*) AS count FROM things WHERE removed_at IS NULL'),
      storedBytes(db),
    ]));
    const calls = usage.find((row) => row.id === id);
    return {
      id, name, last, state: closed === null ? 'open' : paused ? 'paused' : 'closed',
      restoreUntil: closed !== null && !paused ? closed + RECOVERY : null,
      people: own.length, owners: own.filter(({ role }) => role === 'owner').map((owner) => owner.name),
      things: things!.count, bytes, readings: calls?.readings ?? 0, dollars: Number(calls?.cost ?? 0) / 1e9,
    };
  }));
  return {
    households, enabled,
    people: people.map(({ id, name, premium }) => ({ id, name, premium: Boolean(premium) })),
    invites: await db.all(
      `SELECT id, expires_at AS "expiresAt" FROM invites WHERE household_id IS NULL AND canceled_at IS NULL
       AND accepted_by IS NULL AND expires_at > ? ORDER BY id DESC`, now,
    ),
  };
}

export function operatorRoutes(db: Database, publicUrl: string, enabled: boolean) {
  const app = new Hono<AppEnv>();
  app.use(async (c, next) => {
    if (!await isOperator(db, c.get('session').userId)) throw fail(404, 'Not found');
    return inShared(next);
  });
  app.use(bodyLimit({ maxSize: 4096 }));
  app.get('/', async (c) => c.json(await overview(db, enabled)));
  app.get('/invalid-codes', async (c) => c.json(await invalidCodes(db, c.req.query('before'))));
  app.post('/invites', async (c) => {
    if (!enabled) throw fail(403, 'Invites for new households are off.');
    const person = c.get('session').userId;
    const invite = await db.transaction((tx) => makeInvite(tx, person, publicUrl, null));
    securityEvent(person, { event: 'invite-created', invite: invite.id });
    return c.json(invite, 201);
  });
  app.delete('/invites/:id', async (c) => {
    const invite = idOf(c.req.param('id'));
    await db.run(
      'UPDATE invites SET canceled_at = ? WHERE id = ? AND household_id IS NULL AND accepted_by IS NULL AND canceled_at IS NULL',
      Date.now(), invite,
    );
    securityEvent(c.get('session').userId, { event: 'invite-canceled', invite });
    return c.body(null, 204);
  });
  app.put('/people/:id', async (c) => {
    const person = idOf(c.req.param('id'));
    const { premium } = await readBody(c, z.strictObject({ premium: z.boolean() }));
    const found = await db.first('UPDATE users SET premium = ? WHERE id = ? RETURNING id', Number(premium), person);
    if (!found) throw fail(404, 'Person not found.');
    securityEvent(c.get('session').userId, { event: premium ? 'premium-on' : 'premium-off', account: person });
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
      if (!state) throw fail(404, 'Household not found.');
      const { closed, paused } = state;
      const wasClosed = closed !== null && !paused;
      if (action === 'restore' && wasClosed && closed + RECOVERY <= now) throw fail(409, 'The 14 days are up.');
      if ((wasClosed && (action === 'resume' || action === 'pause')) || (paused && action === 'restore')) {
        throw fail(409, 'The household changed. Refresh and try again.');
      }
      const stop = action === 'pause' || action === 'close';
      if ((action === 'pause' && paused) || (action === 'close' && wasClosed) || (!stop && closed === null)) return;
      const saved = await tx.first(
        `UPDATE households SET closed_at = ?, paused = ? WHERE id = ? AND paused = ? AND COALESCE(closed_at, -1) = ? RETURNING id`,
        stop ? now : null, Number(action === 'pause'), id, paused, closed ?? -1,
      );
      if (!saved) throw fail(409, 'The household changed. Refresh and try again.');
      if (action === 'close') {
        await tx.run('UPDATE invites SET canceled_at = ? WHERE household_id = ? AND accepted_by IS NULL AND canceled_at IS NULL', now, id);
      }
    });
    securityEvent(c.get('session').userId, { event: action, household: id });
    await inHousehold(id, () => db.announce(''));
    return c.body(null, 204);
  });
  return app;
}
