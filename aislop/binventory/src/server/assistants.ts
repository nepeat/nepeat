import { Hono } from 'hono';
import type { AssistantToken } from '../shared/assistants.js';
import { fail, type AppEnv } from './context.js';
import { requireHousehold } from './households.js';
import { securityEvent } from './security-events.js';
import { hash } from './sessions.js';
import type { ActiveSession } from './sessions.js';
import type { SignInSettings } from './settings.js';
import { isConfigured, LOGIN_COUNTS } from './sign-in-scope.js';
import type { Database, Queries } from './storage.js';

export const lifetime = 90 * 86_400_000;
const REQUESTS_PER_MINUTE = 120;
const owned = 'household_id = ? AND resource IS NOT NULL AND login_id IN (SELECT id FROM logins WHERE user_id = ? AND (CAST(? AS BIGINT) IS NULL OR id = ?))';
/** Who came in through a household's own provider sees only what that login has connected. */
const ownedBy = ({ userId, only, loginId }: ActiveSession) => [requireHousehold(), userId, only, loginId];

export function assistantRoutes(db: Database) {
  const app = new Hono<AppEnv>();
  app.get('/', async (c) => c.json(await db.all<AssistantToken>(
    `SELECT id, name, access, created_at AS "createdAt", expires_at AS "expiresAt",
            last_used_at AS "lastUsedAt", revoked_at AS "revokedAt"
     FROM assistant_tokens WHERE ${owned} ORDER BY id DESC`,
    ...ownedBy(c.get('session')),
  )));
  app.delete('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const row = Number.isSafeInteger(id) && await db.transaction((tx) => tx.first(
      `UPDATE assistant_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND ${owned} RETURNING id`,
      Date.now(), id, ...ownedBy(c.get('session')),
    ));
    if (!row) throw fail(404, 'That connection does not exist.');
    securityEvent(c.get('session').userId, { event: 'assistant-revoked', assistant: id });
    return c.body(null, 204);
  });
  return app;
}

export type Assistant = Pick<AssistantToken, 'id' | 'name' | 'access'> & { userId: number; operationKey: string; household: number };
const connected = `FROM assistant_tokens a JOIN logins l ON l.id = a.login_id`;
const valid = `WHERE a.client_id IS NOT NULL AND a.revoked_at IS NULL AND a.expires_at > ?
  AND EXISTS (SELECT 1 FROM members m JOIN households h ON h.id = m.household_id AND h.closed_at IS NULL
              WHERE m.household_id = a.household_id AND m.user_id = l.user_id)
  AND (l.only_household_id IS NULL OR l.only_household_id = a.household_id) AND ${LOGIN_COUNTS}`;
export const active = `${connected} JOIN assistant_credentials k ON k.token_id = a.id ${valid}`;

export async function readAssistant(db: Queries, token: string, settings: SignInSettings): Promise<Assistant | null> {
  const now = Date.now();
  const row = await db.first<Assistant & { issuer: string; only: number | null }>(
    `SELECT a.id, a.name, a.access, a.token_hash AS "operationKey", a.household_id AS household, l.user_id AS "userId", l.issuer, l.only_household_id AS "only" ${active}
     AND k.access_hash = ? AND k.expires_at > ? AND a.resource = ?`,
    now, hash(token), now, `${settings.publicUrl}/mcp`,
  );
  return row && isConfigured(row, settings.providers) ? row : null;
}

export async function requireAssistant(db: Queries, id: number) {
  if (!await db.first(`SELECT 1 ${connected} ${valid} AND a.id = ? AND a.household_id = ?`, Date.now(), id, requireHousehold())) throw fail(401, 'This connection is no longer active.');
}

export async function chargeAssistant(db: Queries, id: number, cost = 1) {
  const now = Date.now();
  const updated = await db.first(
    `UPDATE assistant_tokens SET last_used_at = ?1, expires_at = ?6,
       calls = CASE WHEN window_start <= ?2 THEN ?3 ELSE calls + ?3 END,
       window_start = CASE WHEN window_start <= ?2 THEN ?1 ELSE window_start END
     WHERE id = ?4 AND revoked_at IS NULL AND expires_at > ?1 AND (window_start <= ?2 OR calls + ?3 <= ?5) RETURNING id`,
    now, now - 60_000, cost, id, REQUESTS_PER_MINUTE, now + lifetime,
  );
  if (!updated) throw fail(429, 'Too many calls. Wait a minute before trying again.');
}
