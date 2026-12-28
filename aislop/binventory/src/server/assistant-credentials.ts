import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { Context } from 'hono';
import { CompactEncrypt, compactDecrypt } from 'jose';
import { verifyChallenge } from 'pkce-challenge';
import { active, lifetime } from './assistants.js';
import { securityEvent } from './security-events.js';
import { hash } from './sessions.js';
import type { SignInSettings } from './settings.js';
import type { Database, Queries } from './storage.js';

const accessSeconds = 3600;
const grace = 15_000;
const secret = () => randomBytes(32).toString('base64url');

export function parameters(params: URLSearchParams) {
  const entries = Object.fromEntries(params);
  if (params.size !== Object.keys(entries).length || [...params.values()].some((value) => value.includes('\0'))) return null;
  return entries;
}

async function authenticate(db: Queries, form: Record<string, string>, header?: string) {
  let { client_id: id, client_secret: key } = form;
  let method = key === undefined ? 'none' : 'client_secret_post';
  if (header) {
    if (!/^Basic [\w+/]+=*$/i.test(header) || key !== undefined) return null;
    const pair = Buffer.from(header.slice(6), 'base64').toString().split(':');
    if (pair.length !== 2 || (id !== undefined && id !== pair[0])) return null;
    [id, key] = pair;
    method = 'client_secret_basic';
  }
  if (!id) return null;
  const client = await db.first<{ secret_hash: string | null }>(
    'SELECT secret_hash FROM assistant_clients WHERE id = ? AND auth_method = ?', id, method,
  );
  if (!client || (client.secret_hash && (!key || !timingSafeEqual(Buffer.from(client.secret_hash), Buffer.from(hash(key)))))) return null;
  return id;
}

async function issue(tx: Queries, connection: number, now: number): Promise<OAuthTokens> {
  const access = `binv_at_${secret()}`;
  const refresh = secret();
  await tx.run(
    'INSERT INTO assistant_credentials (access_hash, expires_at, token_id, refresh_hash) VALUES (?, ?, ?, ?)',
    hash(access), now + accessSeconds * 1000, connection, hash(refresh),
  );
  return { token_type: 'Bearer', access_token: access, refresh_token: refresh, expires_in: accessSeconds, scope: 'mcp' };
}

interface Grant {
  login_id: number;
  user_id: number;
  issuer: string;
  name: string;
  access: string;
  challenge: string;
}

async function redeem(tx: Queries, form: Record<string, string>, client: string, settings: SignInSettings) {
  const { code, code_verifier: verifier, redirect_uri: redirect } = form;
  if (!code || !redirect || !verifier || !/^[\w.~-]{43,128}$/.test(verifier)) return null;
  const now = Date.now();
  const grant = await tx.first<Grant>(
    `SELECT s.login_id, l.user_id, l.issuer, a.name, a.access, a.challenge FROM assistant_authorizations a
     JOIN sessions s ON s.token_hash = a.session_hash JOIN logins l ON l.id = s.login_id
     WHERE a.digest = ? AND a.access IS NOT NULL AND a.redirect_uri = ? AND a.client_id = ? AND a.resource = ?
       AND a.expires_at > ? AND s.expires_at > ?
       AND NOT EXISTS (SELECT 1 FROM invites i WHERE i.accepted_by = l.user_id AND i.removed_at IS NOT NULL)`,
    hash(code), redirect, client, `${settings.publicUrl}/mcp`, now, now,
  );
  if (!grant || !settings.providers.some((p) => p.key === grant.issuer) || !await verifyChallenge(verifier, grant.challenge)) return null;
  await tx.run('DELETE FROM assistant_authorizations WHERE digest = ?', hash(code));
  const connection = await tx.first<{ id: number }>(
    `INSERT INTO assistant_tokens (login_id, token_hash, name, access, created_at, expires_at, client_id, resource)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    grant.login_id, hash(secret()), grant.name, grant.access, now, now + lifetime, client, `${settings.publicUrl}/mcp`,
  );
  const response = await issue(tx, connection!.id, now);
  securityEvent(grant.user_id, { event: 'assistant-created', assistant: connection!.id });
  return response;
}

async function refresh(tx: Queries, token: string | undefined, client: string, settings: SignInSettings) {
  if (!token || !/^[\w-]{43}$/.test(token)) return null;
  const now = Date.now();
  const digest = hash(token);
  const row = await tx.first<{ id: number; issuer: string; user_id: number; rotated_at: number | null; retry: string | null }>(
    `SELECT a.id, l.issuer, l.user_id, k.rotated_at, k.retry ${active}
     AND a.client_id = ? AND a.resource = ? AND k.refresh_hash = ?`,
    now, client, `${settings.publicUrl}/mcp`, digest,
  );
  if (!row || !settings.providers.some((p) => p.key === row.issuer)) return null;
  const key = Buffer.from(token, 'base64url');
  if (row.rotated_at !== null) {
    if (row.retry && now < row.rotated_at + grace) {
      const { plaintext } = await compactDecrypt(row.retry, key, { keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'] });
      return JSON.parse(Buffer.from(plaintext).toString()) as OAuthTokens;
    }
    await tx.run('UPDATE assistant_tokens SET revoked_at = ? WHERE id = ?', now, row.id);
    securityEvent(row.user_id, { event: 'assistant-revoked', assistant: row.id });
    return null;
  }
  const response = await issue(tx, row.id, now);
  const retry = await new CompactEncrypt(Buffer.from(JSON.stringify(response)))
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).encrypt(key);
  await tx.run('UPDATE assistant_credentials SET retry = NULL WHERE token_id = ? AND retry IS NOT NULL', row.id);
  await tx.run('UPDATE assistant_credentials SET rotated_at = ?, retry = ? WHERE refresh_hash = ?', now, retry, digest);
  return response;
}

export async function exchange(c: Context, db: Database, settings: SignInSettings) {
  c.header('Pragma', 'no-cache');
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(c.req.header('content-type') ?? '')) {
    return c.json({ error: 'invalid_request' }, 400);
  }
  const form = parameters(new URLSearchParams(await c.req.text()));
  if (!form) return c.json({ error: 'invalid_request' }, 400);
  if (form.resource !== `${settings.publicUrl}/mcp`) return c.json({ error: 'invalid_target' }, 400);
  if (form.scope && form.scope !== 'mcp') return c.json({ error: 'invalid_scope' }, 400);
  const client = await authenticate(db, form, c.req.header('authorization'));
  if (!client) return c.json({ error: 'invalid_client' }, 401);
  const initial = form.grant_type === 'authorization_code';
  if (!initial && form.grant_type !== 'refresh_token') return c.json({ error: 'unsupported_grant_type' }, 400);
  const tokens = await db.transaction((tx) => initial
    ? redeem(tx, form, client, settings) : refresh(tx, form.refresh_token, client, settings));
  if (!tokens) return c.json({ error: 'invalid_grant' }, 400);
  if (initial) await db.announce('');
  return c.json(tokens);
}
