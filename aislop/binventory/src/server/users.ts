import type { Account } from '../shared/types.js';
import { fail } from './context.js';
import { addMember, setWriter } from './households.js';
import { findInvite, holdPerson, problemWith, type InviteProof } from './invites.js';
import { securityEvent } from './security-events.js';
import type { FirstUser, Provider } from './settings.js';
import type { Database, Queries } from './storage.js';

export interface Identity {
  subject: string;
  email: string;
  verified: boolean;
  groups?: string[];
  refreshToken?: string | undefined;
}

interface LoginRow {
  id: number;
  user_id: number;
  issuer: string;
  email: string;
  only_household_id: number | null;
  created_at: number;
  last_used_at: number;
}

const normalizeEmail = (email: string) => email.trim().toLowerCase();

export const hasUsers = async (db: Queries) => (await db.first('SELECT 1 FROM users')) !== undefined;

async function approve(db: Queries, userId: number, issuer: string, email: string, now: number): Promise<void> {
  await db.run(
    'INSERT INTO approvals (issuer, email, user_id, created_at) VALUES (?, ?, ?, ?)',
    issuer,
    normalizeEmail(email),
    userId,
    now,
  );
}

export function createFirstUser(
  db: Database,
  { name, emails }: FirstUser,
  issuer: string,
  now = Date.now(),
): Promise<void> {
  return db.transaction(async (db) => {
    if (await hasUsers(db)) return;
    const user = await db.first<{ id: number }>(
      'INSERT INTO users (name, created_at, is_operator) VALUES (?, ?, 1) RETURNING id',
      name,
      now,
    );
    for (const email of new Set(emails.map(normalizeEmail))) await approve(db, user!.id, issuer, email, now);
  });
}

export function approveEmail(
  db: Database,
  userName: string,
  email: string,
  issuer: string,
  now = Date.now(),
): Promise<void> {
  return db.transaction(async (db) => {
    const user = await db.first<{ id: number }>(
      `SELECT id FROM users WHERE lower(name) = ?
       AND EXISTS (SELECT 1 FROM members WHERE user_id = users.id)`,
      userName.toLowerCase(),
    );
    if (!user) throw new Error(`There is no user called ${userName}`);
    const holder = await db.first<{ name: string }>(
      'SELECT u.name FROM approvals a JOIN users u ON u.id = a.user_id WHERE a.issuer = ? AND a.email = ?',
      issuer,
      normalizeEmail(email),
    );
    if (holder) throw new Error(`That address is already approved for ${holder.name}`);
    await approve(db, user.id, issuer, email, now);
  });
}

const findLogin = (db: Queries, issuer: string, subject: string) =>
  db.first<LoginRow>('SELECT * FROM logins WHERE issuer = ? AND subject = ?', issuer, subject);

async function createLogin(
  db: Queries,
  userId: number,
  issuer: string,
  identity: Identity,
  now: number,
  only: number | null = null,
): Promise<number> {
  const login = await db.first<{ id: number }>(
    `INSERT INTO logins (user_id, issuer, subject, email, created_at, last_used_at, only_household_id)
     VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6) RETURNING id`,
    userId,
    issuer,
    identity.subject,
    normalizeEmail(identity.email),
    now,
    only,
  );
  if (identity.verified && only === null) {
    await db.run(
      'DELETE FROM approvals WHERE issuer = ? AND email = ? AND user_id = ?',
      issuer,
      normalizeEmail(identity.email),
      userId,
    );
  }
  return login!.id;
}

export function recognizeLogin(
  db: Database,
  issuer: string,
  identity: Identity,
  now = Date.now(),
): Promise<number | null> {
  return db.transaction(async (tx) => (await approvedLogin(tx, issuer, identity, now))?.loginId ?? null);
}

async function approvedLogin(db: Queries, issuer: string, identity: Identity, now: number, only: number | null = null) {
  const known = await findLogin(db, issuer, identity.subject);
  if (known) {
    await holdPerson(db, known.user_id);
    const kept = await db.first(
      'UPDATE logins SET email = ?, last_used_at = ? WHERE id = ? RETURNING id',
      normalizeEmail(identity.email) || known.email,
      now,
      known.id,
    );
    if (kept) return { loginId: known.id, userId: known.user_id };
  }
  // Nobody gets in by an address that the admin of a household's own provider can choose.
  if (!identity.verified || only !== null) return null;
  const approval = await db.first<{ user_id: number }>(
    'SELECT user_id FROM approvals WHERE issuer = ? AND email = ?',
    issuer,
    normalizeEmail(identity.email),
  );
  if (!approval) return null;
  return { loginId: await createLogin(db, approval.user_id, issuer, identity, now), userId: approval.user_id, added: true };
}

export async function loginFor(db: Queries, issuer: string, identity: Identity, invite?: InviteProof) {
  const result = await resolveSignIn(db, issuer, identity, invite);
  return result && typeof result !== 'string' ? result.loginId : result;
}

export async function resolveSignIn(
  db: Queries, issuer: string, identity: Identity, invite?: InviteProof,
  start?: (userId: number) => Promise<number>, only: number | null = null, open?: { household: number; writer: boolean },
) {
  const now = Date.now();
  const known = await approvedLogin(db, issuer, identity, now, only);
  // An address that nobody has verified makes no new account. Somebody who is known is not known by it.
  if (!invite || !(known || identity.verified || only !== null)) {
    if (known || !open || invite || await wasRemoved(db, open.household, issuer, identity)) return known;
    const userId = await createPerson(db, identity, now);
    await addMember(db, open.household, userId, { writer: open.writer }, now);
    return { loginId: await createLogin(db, userId, issuer, identity, now, only), userId, household: open.household, joined: true };
  }
  const current = await findInvite(db, invite.hashes);
  const error = problemWith(current?.id === invite.id ? current : undefined);
  if (error) return known ?? error;
  if (only !== null && current!.household_id !== only) return 'That code didn’t work';
  if (current!.household_id === null && (!start || current!.created_by === known?.userId)) return 'That code didn’t work';
  const join = async (userId: number) => {
    const accepted = await db.first(
      `UPDATE invites SET accepted_by = ? WHERE id = ? AND code_hash IN (?, ?)
       AND accepted_by IS NULL AND canceled_at IS NULL AND expires_at > ? RETURNING id`,
      userId, invite.id, ...invite.hashes, now,
    );
    if (!accepted) throw fail(409, 'That invite is no longer open.');
    // Whoever invites somebody whom an owner has removed lets them in again.
    if (current!.household_id !== null) await forgetRemoval(db, current!.household_id, issuer, identity);
    if (current!.household_id !== null) await setWriter(db, current!.household_id, userId, !current!.is_restricted);
    return current!.household_id ?? start!(userId);
  };
  if (known) {
    if (await db.first('SELECT 1 FROM members WHERE household_id = ? AND user_id = ?', current!.household_id, known.userId)) return known;
    return { ...known, usedInvite: invite.id, household: await join(known.userId) };
  }
  const userId = await createPerson(db, identity, now);
  const household = await join(userId);
  return { loginId: await createLogin(db, userId, issuer, identity, now, only), userId, usedInvite: invite.id, household };
}

async function createPerson(db: Queries, identity: Identity, now: number): Promise<number> {
  const base = normalizeEmail(identity.email).split('@')[0]!.slice(0, 48) || 'Member';
  for (let suffix = 1; ; suffix++) {
    const user = await db.first<{ id: number }>(
      'INSERT INTO users (name, created_at) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING id', suffix === 1 ? base : `${base} ${suffix}`, now,
    );
    if (user) return user.id;
  }
}

/** Also by the address, for somebody who was here with another login. It keeps people out and lets nobody in. */
const REMOVED = "household_id = ? AND ((issuer = ? AND subject = ?) OR (issuer = 'mailto' AND subject = ?))";
const wasRemoved = async (db: Queries, household: number, issuer: string, { subject, email }: Identity) =>
  (await db.first(`SELECT 1 FROM removed_people WHERE ${REMOVED}`, household, issuer, subject, normalizeEmail(email) || '-')) !== undefined;
const forgetRemoval = (db: Queries, household: number, issuer: string, { subject, email }: Identity) =>
  db.run(`DELETE FROM removed_people WHERE ${REMOVED}`, household, issuer, subject, normalizeEmail(email) || '-');

export function addLogin(
  db: Database,
  userId: number,
  issuer: string,
  identity: Identity,
  now = Date.now(),
  only: number | null = null,
): Promise<'added' | 'known' | 'taken'> {
  return db.transaction(async (db) => {
    await holdPerson(db, userId);
    if (!(await (only === null ? db.first('SELECT 1 FROM members WHERE user_id = ?', userId)
      : db.first('SELECT 1 FROM members WHERE user_id = ? AND household_id = ?', userId, only)))) {
      throw fail(403, 'You are no longer a member of this space.');
    }
    const known = await findLogin(db, issuer, identity.subject);
    if (known) return known.user_id === userId ? 'known' : 'taken';
    await createLogin(db, userId, issuer, identity, now, only);
    return 'added';
  });
}

const connectedWith = (db: Queries, logins: number[]) =>
  db.all<{ id: number; login_id: number; name: string }>(
    `SELECT id, login_id, name FROM assistant_tokens
     WHERE login_id IN (${logins.map(() => '?').join(', ')}) AND revoked_at IS NULL AND expires_at > ? ORDER BY id`,
    ...logins, Date.now(),
  );

export async function removeLogin(
  db: Database,
  id: number,
  { userId, providers }: { userId?: number; providers: readonly Provider[] },
): Promise<void> {
  const removed = await db.transaction(async (db) => {
    const login = await db.first<LoginRow>('SELECT * FROM logins WHERE id = ?', id);
    if (!login || (userId !== undefined && login.user_id !== userId)) throw fail(404, 'That login does not exist');
    await holdPerson(db, login.user_id);
    const others = await db.all<LoginRow>('SELECT * FROM logins WHERE user_id = ? AND id <> ?', login.user_id, id);
    // One of a household's own provider opens only that, and its owner can turn it off.
    const usable = others.some((other) => other.only_household_id === null && providers.some((provider) => provider.key === other.issuer));
    if (!usable) throw fail(409, 'The last login cannot be removed. Add another one first.');
    const assistants = await connectedWith(db, [id]);
    // Its sessions go with it, and the assistants that were connected in one of them, because a thief could have connected one.
    await db.run('DELETE FROM logins WHERE id = ?', id);
    return { person: login.user_id, assistants };
  });
  for (const { id: assistant } of removed.assistants) securityEvent(removed.person, { event: 'assistant-revoked', assistant });
  securityEvent(removed.person, { event: 'login-removed' });
}

export async function describeAccount(
  db: Queries,
  userId: number,
  providers: readonly Provider[],
  { loginId, only }: { loginId?: number; only: number | null } = { only: null },
): Promise<Account> {
  const own = await db.all<{ household: number; space: string; name: string | null; issuer: string | null; enabled_at: number | null }>(
    `SELECT h.id AS household, h.name AS space, w.name, w.issuer, w.enabled_at FROM household_sign_in w
     JOIN households h ON h.id = w.household_id AND h.closed_at IS NULL JOIN members m ON m.household_id = h.id AND m.user_id = ? ORDER BY h.id`, userId,
  );
  const nameOf = (issuer: string) => providers.find((provider) => provider.key === issuer)?.name ?? new URL(issuer).host;
  const ownOf = (login: LoginRow) => own.find(({ household }) => household === login.only_household_id);
  const user = await db.first<{ name: string }>('SELECT name FROM users WHERE id = ?', userId);
  const logins = (await db.all<LoginRow>('SELECT * FROM logins WHERE user_id = ? ORDER BY created_at, id', userId))
    .filter(({ id, only_household_id: household }) => only === null ? household === null || own.some((one) => one.household === household) : id === loginId);
  const assistants = logins.length ? await connectedWith(db, logins.map(({ id }) => id)) : [];
  const approved = only !== null ? [] : await db.all<{ issuer: string; email: string }>(
    'SELECT issuer, email FROM approvals WHERE user_id = ? ORDER BY created_at, email',
    userId,
  );
  return {
    name: user!.name,
    logins: logins.map((login) => ({
      id: login.id,
      provider: ownOf(login)?.name ?? nameOf(login.issuer),
      ...(ownOf(login) && { space: ownOf(login)!.space }),
      email: login.email,
      createdAt: login.created_at,
      lastUsedAt: login.last_used_at,
      assistants: assistants.filter(({ login_id: id }) => id === login.id).map(({ name }) => name),
    })),
    approved: approved.map(({ issuer, email }) => ({ provider: nameOf(issuer), email })),
    providers: only !== null ? [] : [
      ...providers.map(({ id, name }) => ({ id, name })),
      ...own.filter(({ enabled_at: on }) => on !== null).map(({ household, space, name }) => ({ id: `household:${household}`, name: name!, space })),
    ],
  };
}

export const listUserIds = async (db: Queries) =>
  (await db.all<{ id: number }>('SELECT id FROM users ORDER BY id')).map((user) => user.id);
