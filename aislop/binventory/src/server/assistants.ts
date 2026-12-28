import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { assistantInput, type AssistantToken } from '../shared/assistants.js';
import { actorFor, changeOnce, fail, readBody, type AppEnv } from './context.js';
import { securityEvent } from './security-events.js';
import { hash } from './sessions.js';
import type { Provider } from './settings.js';
import type { Database, Queries } from './storage.js';

const LIFETIME = 90 * 86_400_000;
const REQUESTS_PER_MINUTE = 120;
const owned = 'login_id IN (SELECT id FROM logins WHERE user_id = ?)';

export function assistantRoutes(db: Database) {
  const app = new Hono<AppEnv>();
  app.get('/', async (c) => c.json(await db.all<AssistantToken>(
    `SELECT id, name, access, created_at AS "createdAt", expires_at AS "expiresAt",
            last_used_at AS "lastUsedAt", revoked_at AS "revokedAt"
     FROM assistant_tokens WHERE ${owned} ORDER BY id DESC`,
    c.get('session').userId,
  )));
  app.post('/', async (c) => {
    const input = await readBody(c, assistantInput);
    const { loginId } = c.get('session');
    const actor = actorFor(c, db);
    let token: string | undefined;
    const id = await changeOnce(actor, ['assistant', input], async ({ db, now }) => {
      token = `binv_${randomBytes(32).toString('base64url')}`;
      const row = await db.first<{ id: number }>(
        `INSERT INTO assistant_tokens (login_id, token_hash, name, access, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
        loginId, hash(token), input.name, input.access, now, now + LIFETIME,
      );
      return row!.id;
    });
    if (!token) throw fail(409, 'The token was created and cannot be shown again.');
    securityEvent(actor.userId, { event: 'assistant-created', assistant: id });
    return c.json({ token }, 201);
  });
  app.delete('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const row = Number.isSafeInteger(id) && await db.transaction((tx) => tx.first(
      `UPDATE assistant_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND ${owned} RETURNING id`,
      Date.now(), id, c.get('session').userId,
    ));
    if (!row) throw fail(404, 'That token does not exist.');
    securityEvent(c.get('session').userId, { event: 'assistant-revoked', assistant: id });
    return c.body(null, 204);
  });
  return app;
}

export type Assistant = Pick<AssistantToken, 'id' | 'name' | 'access'> & { userId: number };
const active = `FROM assistant_tokens a JOIN logins l ON l.id = a.login_id
  WHERE a.revoked_at IS NULL AND a.expires_at > ?
  AND NOT EXISTS (SELECT 1 FROM invites i WHERE i.accepted_by = l.user_id AND i.removed_at IS NOT NULL)`;

export async function readAssistant(db: Queries, token: string, providers: readonly Provider[]): Promise<Assistant | null> {
  const row = await db.first<Assistant & { issuer: string }>(
    `SELECT a.id, a.name, a.access, l.user_id AS "userId", l.issuer ${active} AND a.token_hash = ?`,
    Date.now(), hash(token),
  );
  return row && providers.some((provider) => provider.key === row.issuer) ? row : null;
}

export async function requireAssistant(db: Queries, id: number) {
  if (!await db.first(`SELECT 1 ${active} AND a.id = ?`, Date.now(), id)) throw fail(401, 'This token is no longer active.');
}

export async function chargeAssistant(db: Queries, id: number, cost = 1) {
  const now = Date.now();
  const updated = await db.first(
    `UPDATE assistant_tokens SET last_used_at = ?1,
       calls = CASE WHEN window_start <= ?2 THEN ?3 ELSE calls + ?3 END,
       window_start = CASE WHEN window_start <= ?2 THEN ?1 ELSE window_start END
     WHERE id = ?4 AND revoked_at IS NULL AND expires_at > ?1 AND (window_start <= ?2 OR calls + ?3 <= ?5) RETURNING id`,
    now, now - 60_000, cost, id, REQUESTS_PER_MINUTE,
  );
  if (!updated) throw fail(429, 'Too many calls. Wait a minute before trying again.');
}
