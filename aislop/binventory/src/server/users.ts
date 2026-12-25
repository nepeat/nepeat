import type { Account } from '../shared/types.js';
import { fail } from './context.js';
import type { FirstUser, Provider } from './settings.js';
import type { Database } from './storage.js';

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

export const hasUsers = (db: Database) => db.first('SELECT 1 FROM users') !== undefined;

function approve(db: Database, userId: number, issuer: string, email: string, now: number): void {
  db.run(
    'INSERT INTO approvals (issuer, email, user_id, created_at) VALUES (?, ?, ?, ?)',
    issuer,
    normalizeEmail(email),
    userId,
    now,
  );
}

export function createFirstUser(db: Database, { name, emails }: FirstUser, issuer: string, now = Date.now()): void {
  db.transaction(() => {
    if (hasUsers(db)) return;
    const { id } = db.first<{ id: number }>(
      'INSERT INTO users (name, created_at) VALUES (?, ?) RETURNING id',
      name,
      now,
    )!;
    for (const email of new Set(emails.map(normalizeEmail))) approve(db, id, issuer, email, now);
  });
}

export function approveEmail(db: Database, userName: string, email: string, issuer: string, now = Date.now()): void {
  db.transaction(() => {
    const user = db.first<{ id: number }>('SELECT id FROM users WHERE name = ?', userName);
    if (!user) throw new Error(`There is no user called ${userName}`);
    const holder = db.first<{ name: string }>(
      'SELECT u.name FROM approvals a JOIN users u ON u.id = a.user_id WHERE a.issuer = ? AND a.email = ?',
      issuer,
      normalizeEmail(email),
    );
    if (holder) throw new Error(`That address is already approved for ${holder.name}`);
    approve(db, user.id, issuer, email, now);
  });
}

const findLogin = (db: Database, issuer: string, subject: string) =>
  db.first<LoginRow>('SELECT * FROM logins WHERE issuer = ? AND subject = ?', issuer, subject);

function createLogin(db: Database, userId: number, issuer: string, identity: Identity, now: number): number {
  const { id } = db.first<{ id: number }>(
    `INSERT INTO logins (user_id, issuer, subject, email, created_at, last_used_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?5) RETURNING id`,
    userId,
    issuer,
    identity.subject,
    normalizeEmail(identity.email),
    now,
  )!;
  if (identity.verified) {
    db.run(
      'DELETE FROM approvals WHERE issuer = ? AND email = ? AND user_id = ?',
      issuer,
      normalizeEmail(identity.email),
      userId,
    );
  }
  return id;
}

export function recognizeLogin(db: Database, issuer: string, identity: Identity, now = Date.now()): number | null {
  return db.transaction(() => {
    const known = findLogin(db, issuer, identity.subject);
    if (known) {
      db.run(
        'UPDATE logins SET email = ?, last_used_at = ? WHERE id = ?',
        normalizeEmail(identity.email) || known.email,
        now,
        known.id,
      );
      return known.id;
    }
    if (!identity.verified) return null;
    const approval = db.first<{ user_id: number }>(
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
): 'added' | 'known' | 'taken' {
  return db.transaction(() => {
    const known = findLogin(db, issuer, identity.subject);
    if (known) return known.user_id === userId ? 'known' : 'taken';
    createLogin(db, userId, issuer, identity, now);
    return 'added';
  });
}

export function removeLogin(
  db: Database,
  id: number,
  { userId, providers }: { userId?: number; providers: readonly Provider[] },
): void {
  db.transaction(() => {
    const login = db.first<LoginRow>('SELECT * FROM logins WHERE id = ?', id);
    if (!login || (userId !== undefined && login.user_id !== userId)) throw fail(404, 'That login does not exist');
    const usable = db
      .all<LoginRow>('SELECT * FROM logins WHERE user_id = ? AND id <> ?', login.user_id, id)
      .some((other) => providers.some((provider) => provider.key === other.issuer));
    if (!usable) throw fail(409, 'The last login cannot be removed. Add another one first.');
    db.run('DELETE FROM logins WHERE id = ?', id);
  });
}

export function describeAccount(db: Database, userId: number, providers: readonly Provider[]): Account {
  const nameOf = (issuer: string) => providers.find((provider) => provider.key === issuer)?.name ?? new URL(issuer).host;
  const { name } = db.first<{ name: string }>('SELECT name FROM users WHERE id = ?', userId)!;
  return {
    name,
    logins: db
      .all<LoginRow>('SELECT * FROM logins WHERE user_id = ? ORDER BY created_at, id', userId)
      .map((login) => ({
        id: login.id,
        provider: nameOf(login.issuer),
        email: login.email,
        createdAt: login.created_at,
        lastUsedAt: login.last_used_at,
      })),
    approved: db
      .all<{ issuer: string; email: string }>(
        'SELECT issuer, email FROM approvals WHERE user_id = ? ORDER BY created_at, email',
        userId,
      )
      .map(({ issuer, email }) => ({ provider: nameOf(issuer), email })),
    providers: providers.map(({ id, name }) => ({ id, name })),
  };
}

export const listUserIds = (db: Database) =>
  db.all<{ id: number }>('SELECT id FROM users ORDER BY id').map((user) => user.id);
