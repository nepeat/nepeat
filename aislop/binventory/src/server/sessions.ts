import { createHash, randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { requireHousehold } from './households.js';
import type { Provider } from './settings.js';
import { isConfigured, LOGIN_COUNTS } from './sign-in-scope.js';
import type { Queries } from './storage.js';

const SESSION_COOKIE = '__Host-binventory';
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const RECENT_MILLISECONDS = 10 * 60 * 1000;
export const COOKIE = { path: '/', secure: true, httpOnly: true, sameSite: 'Lax' } as const;

export interface ActiveSession {
  id: string;
  userId: number;
  userName: string;
  loginId: number;
  /** The service of that login. */
  issuer: string;
  /** The only household that it opens, for a login of a household's own provider. */
  only: number | null;
  signedInAt: number;
}

export const hash = (token: string) => createHash('sha256').update(token).digest('hex');
export const sessionCookie = (token: string) => `${SESSION_COOKIE}=${token}`;
export const isRecent = (session: Pick<ActiveSession, 'signedInAt'>, now = Date.now()) => now - session.signedInAt < RECENT_MILLISECONDS;

export async function createSession(db: Queries, loginId: number, now = Date.now(), signedInAt = now): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.run('DELETE FROM sessions WHERE expires_at <= ?', now);
  await db.run(
    'INSERT INTO sessions (token_hash, login_id, signed_in_at, expires_at) VALUES (?, ?, ?, ?)',
    hash(token),
    loginId,
    signedInAt,
    now + SESSION_SECONDS * 1000,
  );
  return token;
}

export async function readSession(
  c: Context,
  db: Queries,
  providers: readonly Provider[],
): Promise<(ActiveSession & { lastUsedAt: number }) | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const session = await db.first<ActiveSession & { lastUsedAt: number }>(
    `SELECT s.token_hash AS id, u.id AS "userId", u.name AS "userName", l.id AS "loginId", l.issuer, l.only_household_id AS "only",
            s.signed_in_at AS "signedInAt", l.last_used_at AS "lastUsedAt"
     FROM sessions s
     JOIN logins l ON l.id = s.login_id
     JOIN users u ON u.id = l.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND ${LOGIN_COUNTS}`,
    hash(token),
    Date.now(),
  );
  return session && isConfigured(session, providers) ? session : null;
}

export const isActive = async (db: Queries, id: string): Promise<boolean> =>
  (await db.first(
    `SELECT 1 FROM sessions s JOIN logins l ON l.id = s.login_id JOIN members m ON m.user_id = l.user_id AND m.household_id = ?
     JOIN households h ON h.id = m.household_id AND h.closed_at IS NULL
     WHERE s.token_hash = ? AND s.expires_at > ? AND (l.only_household_id IS NULL OR l.only_household_id = h.id) AND ${LOGIN_COUNTS}`, requireHousehold(), id, Date.now(),
  )) !== undefined;

export async function endSession(c: Context, db: Queries): Promise<void> {
  await db.run('DELETE FROM sessions WHERE token_hash = ?', hash(getCookie(c, SESSION_COOKIE) ?? ''));
  deleteCookie(c, SESSION_COOKIE, COOKIE);
}

export async function startSession(c: Context, db: Queries, loginId: number, signedInAt?: number): Promise<void> {
  await endSession(c, db);
  setCookie(c, SESSION_COOKIE, await createSession(db, loginId, undefined, signedInAt), { ...COOKIE, maxAge: SESSION_SECONDS });
}
