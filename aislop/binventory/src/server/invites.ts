import { randomInt } from 'node:crypto';
import { Hono } from 'hono';
import { ID_CHARACTERS } from '../shared/codes.js';
import type { Household, InvalidCodes, NewInvite } from '../shared/types.js';
import { fail, type AppEnv } from './context.js';
import { securityEvent } from './security-events.js';
import { hash } from './sessions.js';
import type { Database, Queries } from './storage.js';

const WEEK = 7 * 24 * 60 * 60 * 1000;
const PAGE_SIZE = 25;

export const codeHash = (code: string) => hash(code.toLowerCase());

export interface Invite {
  id: number;
  inviter: string;
  expires_at: number;
  canceled_at: number | null;
  accepted_by: number | null;
}

export const findInvite = (db: Queries, hash: string) =>
  db.first<Invite>(
    `SELECT i.id, u.name AS inviter, i.expires_at, i.canceled_at, i.accepted_by
     FROM invites i JOIN users u ON u.id = i.created_by WHERE i.code_hash = ?`,
    hash,
  );

export function problemWith(invite: Invite | undefined) {
  if (!invite) return 'That code didn’t work';
  if (invite.canceled_at !== null) return 'This invite was canceled';
  if (invite.accepted_by !== null) return 'This invite has already been used';
  if (invite.expires_at <= Date.now()) return 'This invite has expired';
  return null;
}

export const isAdmin = async (db: Queries, userId: number) =>
  Boolean(await db.first('SELECT 1 FROM users WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM invites WHERE accepted_by = ?1)', userId));

async function makeInvite(db: Queries, userId: number, publicUrl: string): Promise<NewInvite> {
  for (;;) {
    const code = Array.from({ length: 9 }, () => ID_CHARACTERS[randomInt(ID_CHARACTERS.length)]).join('');
    if (await db.first('SELECT 1 FROM invalid_invite_codes WHERE lower(code) = ?', code)) continue;
    const invite = await db.first<{ id: number }>(
      `INSERT INTO invites (code_hash, created_by, expires_at) VALUES (?, ?, ?)
       ON CONFLICT (code_hash) DO NOTHING RETURNING id`,
      codeHash(code), userId, Date.now() + WEEK,
    );
    if (invite) return { id: invite.id, code: code.toUpperCase(), link: `${publicUrl}/auth/invite#${code}` };
  }
}

async function household(db: Queries): Promise<Household> {
  const users = await db.all<{ id: number; name: string; invite: number | null }>(
    `SELECT u.id, u.name, i.id AS invite FROM users u LEFT JOIN invites i ON i.accepted_by = u.id
     WHERE i.removed_at IS NULL ORDER BY u.id`,
  );
  const logins = await db.all<{ user_id: number; email: string }>('SELECT user_id, email FROM logins ORDER BY id');
  return {
    people: users.map(({ id, name, invite }) => ({
      id, name, admin: invite === null, emails: logins.filter((login) => login.user_id === id).map(({ email }) => email),
    })),
    invites: await db.all(
      `SELECT id, expires_at AS "expiresAt" FROM invites
       WHERE canceled_at IS NULL AND accepted_by IS NULL AND expires_at > ? ORDER BY id DESC`,
      Date.now(),
    ),
  };
}

async function invalidCodes(db: Queries, before: string | undefined): Promise<InvalidCodes> {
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

export function householdRoutes(db: Database, publicUrl: string) {
  const app = new Hono<AppEnv>();
  app.use(async (c, next) => {
    if (!(await isAdmin(db, c.get('session').userId))) throw fail(403, 'Only admins can manage the household.');
    return next();
  });
  app.get('/', async (c) => c.json(await household(db)));
  app.get('/invalid-codes', async (c) => c.json(await invalidCodes(db, c.req.query('before'))));
  app.post('/invites', async (c) => {
    const person = c.get('session').userId;
    const invite = await db.transaction((tx) => makeInvite(tx, person, publicUrl));
    securityEvent(person, { event: 'invite-created', invite: invite.id });
    return c.json(invite, 201);
  });
  app.delete('/invites/:id', async (c) => {
    const canceled = await db.transaction((tx) => tx.first<{ id: number }>(
      `UPDATE invites SET canceled_at = ?1 WHERE id = ?2 AND accepted_by IS NULL
       AND canceled_at IS NULL AND expires_at > ?1 RETURNING id`,
      Date.now(), Number(c.req.param('id')),
    ));
    if (!canceled) throw fail(409, 'That invite is no longer open.');
    securityEvent(c.get('session').userId, { event: 'invite-canceled', invite: canceled.id });
    return c.body(null, 204);
  });
  app.delete('/people/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const invite = await db.transaction(async (tx) => {
      const removed = await tx.first<{ id: number }>(
        'UPDATE invites SET removed_at = ? WHERE accepted_by = ? AND removed_at IS NULL RETURNING id',
        Date.now(), id,
      );
      if (!removed) throw fail(409, 'Only invited people can be removed.');
      await tx.run('DELETE FROM approvals WHERE user_id = ?', id);
      await tx.run('DELETE FROM logins WHERE user_id = ?', id);
      return removed.id;
    });
    securityEvent(c.get('session').userId, { event: 'person-removed', removed: id, invite });
    return c.body(null, 204);
  });
  return app;
}
