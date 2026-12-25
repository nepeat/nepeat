import { createHash, randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Provider } from './settings.js';
import type { Database } from './storage.js';

const SESSION_COOKIE = '__Host-binventory';
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const RECENT_MILLISECONDS = 10 * 60 * 1000;
export const COOKIE = { path: '/', secure: true, httpOnly: true, sameSite: 'Lax' } as const;

export interface ActiveSession {
  id: string;
  userId: number;
  userName: string;
  loginId: number;
  signedInAt: number;
}

export const hash = (token: string) => createHash('sha256').update(token).digest('hex');
export const sessionCookie = (token: string) => `${SESSION_COOKIE}=${token}`;
export const isRecent = (session: ActiveSession, now = Date.now()) => now - session.signedInAt < RECENT_MILLISECONDS;

export function createSession(db: Database, loginId: number, now = Date.now()): string {
  const token = randomBytes(32).toString('base64url');
  db.run('DELETE FROM sessions WHERE expires_at <= ?', now);
  db.run(
    'INSERT INTO sessions (token_hash, login_id, signed_in_at, expires_at) VALUES (?, ?, ?, ?)',
    hash(token),
    loginId,
    now,
    now + SESSION_SECONDS * 1000,
  );
  return token;
}

export function readSession(c: Context, db: Database, providers: readonly Provider[]): ActiveSession | null {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const session = db.first<ActiveSession & { issuer: string }>(
    `SELECT s.token_hash AS id, u.id AS userId, u.name AS userName, l.id AS loginId, l.issuer, s.signed_in_at AS signedInAt
     FROM sessions s
     JOIN logins l ON l.id = s.login_id
     JOIN users u ON u.id = l.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
    hash(token),
    Date.now(),
  );
  return session && providers.some((provider) => provider.key === session.issuer) ? session : null;
}

export function endSession(c: Context, db: Database): void {
  db.run('DELETE FROM sessions WHERE token_hash = ?', hash(getCookie(c, SESSION_COOKIE) ?? ''));
  deleteCookie(c, SESSION_COOKIE, COOKIE);
}

export function startSession(c: Context, db: Database, loginId: number): void {
  endSession(c, db);
  setCookie(c, SESSION_COOKIE, createSession(db, loginId), { ...COOKIE, maxAge: SESSION_SECONDS });
}
