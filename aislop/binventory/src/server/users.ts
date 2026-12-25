import type { Account } from '../shared/types.js';
import { fail } from './context.js';
import type { FirstUser, Provider } from './settings.js';
import type { Database, Queries } from './storage.js';

export interface Identity {
  subject: string;
  email: string;
  verified: boolean;
}

interface LoginRow {
  id: number;
  user_id: number;
  issuer: string;
  email: string;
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
      'INSERT INTO users (name, created_at) VALUES (?, ?) RETURNING id',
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
    const user = await db.first<{ id: number }>('SELECT id FROM users WHERE lower(name) = ?', userName.toLowerCase());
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
): Promise<number> {
  const login = await db.first<{ id: number }>(
    `INSERT INTO logins (user_id, issuer, subject, email, created_at, last_used_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?5) RETURNING id`,
    userId,
    issuer,
    identity.subject,
    normalizeEmail(identity.email),
    now,
  );
  if (identity.verified) {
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
  return db.transaction(async (db) => {
    const known = await findLogin(db, issuer, identity.subject);
    if (known) {
      await db.run(
        'UPDATE logins SET email = ?, last_used_at = ? WHERE id = ?',
        normalizeEmail(identity.email) || known.email,
        now,
        known.id,
      );
      return known.id;
    }
    if (!identity.verified) return null;
    const approval = await db.first<{ user_id: number }>(
      'SELECT user_id FROM approvals WHERE issuer = ? AND email = ?',
      issuer,
      normalizeEmail(identity.email),
    );
    return approval ? createLogin(db, approval.user_id, issuer, identity, now) : null;
  });
}

export function addLogin(
  db: Database,
  userId: number,
  issuer: string,
  identity: Identity,
  now = Date.now(),
): Promise<'added' | 'known' | 'taken'> {
  return db.transaction(async (db) => {
    const known = await findLogin(db, issuer, identity.subject);
    if (known) return known.user_id === userId ? 'known' : 'taken';
    await createLogin(db, userId, issuer, identity, now);
    return 'added';
  });
}

export function removeLogin(
  db: Database,
  id: number,
  { userId, providers }: { userId?: number; providers: readonly Provider[] },
): Promise<void> {
  return db.transaction(async (db) => {
    const login = await db.first<LoginRow>('SELECT * FROM logins WHERE id = ?', id);
    if (!login || (userId !== undefined && login.user_id !== userId)) throw fail(404, 'That login does not exist');
    const others = await db.all<LoginRow>('SELECT * FROM logins WHERE user_id = ? AND id <> ?', login.user_id, id);
    const usable = others.some((other) => providers.some((provider) => provider.key === other.issuer));
    if (!usable) throw fail(409, 'The last login cannot be removed. Add another one first.');
    await db.run('DELETE FROM logins WHERE id = ?', id);
  });
}

export async function describeAccount(
  db: Queries,
  userId: number,
  providers: readonly Provider[],
): Promise<Account> {
  const nameOf = (issuer: string) => providers.find((provider) => provider.key === issuer)?.name ?? new URL(issuer).host;
  const user = await db.first<{ name: string }>('SELECT name FROM users WHERE id = ?', userId);
  const logins = await db.all<LoginRow>('SELECT * FROM logins WHERE user_id = ? ORDER BY created_at, id', userId);
  const approved = await db.all<{ issuer: string; email: string }>(
    'SELECT issuer, email FROM approvals WHERE user_id = ? ORDER BY created_at, email',
    userId,
  );
  return {
    name: user!.name,
    logins: logins.map((login) => ({
      id: login.id,
      provider: nameOf(login.issuer),
      email: login.email,
      createdAt: login.created_at,
      lastUsedAt: login.last_used_at,
    })),
    approved: approved.map(({ issuer, email }) => ({ provider: nameOf(issuer), email })),
    providers: providers.map(({ id, name }) => ({ id, name })),
  };
}

export const listUserIds = async (db: Queries) =>
  (await db.all<{ id: number }>('SELECT id FROM users ORDER BY id')).map((user) => user.id);
