import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { Context } from 'hono';
import { verifyChallenge } from 'pkce-challenge';
import { active, lifetime } from './assistants.js';
import { inHousehold } from './households.js';
import type { StrangerLimit } from './limit-calls.js';
import { requestAddress, visitor } from './request-address.js';
import { securityEvent } from './security-events.js';
import { hash } from './sessions.js';
import type { SignInSettings } from './settings.js';
import { isConfigured, LOGIN_COUNTS } from './sign-in-scope.js';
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
  only: number | null;
  name: string;
  access: string;
  challenge: string;
  household_id: number;
}

async function redeem(tx: Queries, form: Record<string, string>, client: string, settings: SignInSettings) {
  const { code, code_verifier: verifier, redirect_uri: redirect } = form;
  if (!code || !redirect || !verifier || !/^[\w.~-]{43,128}$/.test(verifier)) return null;
  const now = Date.now();
  const grant = await tx.first<Grant>(
    `SELECT s.login_id, l.user_id, l.issuer, l.only_household_id AS "only", a.name, a.access, a.challenge, a.household_id FROM assistant_authorizations a
     JOIN sessions s ON s.token_hash = a.session_hash JOIN logins l ON l.id = s.login_id
     WHERE a.digest = ? AND a.access IS NOT NULL AND a.redirect_uri = ? AND a.client_id = ? AND a.resource = ?
       AND a.expires_at > ? AND s.expires_at > ?
       AND (l.only_household_id IS NULL OR l.only_household_id = a.household_id) AND ${LOGIN_COUNTS}
       AND EXISTS (SELECT 1 FROM members m JOIN households h ON h.id = m.household_id AND h.closed_at IS NULL
                   WHERE m.household_id = a.household_id AND m.user_id = l.user_id)`,
    hash(code), redirect, client, `${settings.publicUrl}/mcp`, now, now,
  );
  if (!grant || !isConfigured(grant, settings.providers) || !await verifyChallenge(verifier, grant.challenge)) return null;
  await tx.run('DELETE FROM assistant_authorizations WHERE digest = ?', hash(code));
  const connection = await tx.first<{ id: number }>(
    `INSERT INTO assistant_tokens (login_id, token_hash, name, access, created_at, expires_at, client_id, resource, household_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    grant.login_id, hash(secret()), grant.name, grant.access, now, now + lifetime, client, `${settings.publicUrl}/mcp`, grant.household_id,
  );
  const response = await issue(tx, connection!.id, now);
  securityEvent(grant.user_id, { event: 'assistant-created', assistant: connection!.id });
  return { response, household: grant.household_id };
}

async function refresh(tx: Queries, token: string | undefined, client: string, settings: SignInSettings) {
  if (!token || !/^[\w-]{43}$/.test(token)) return null;
  const now = Date.now();
  const digest = hash(token);
  const row = await tx.first<{ id: number; issuer: string; only: number | null; user_id: number; rotated_at: number | null }>(
    `SELECT a.id, l.issuer, l.only_household_id AS "only", l.user_id, k.rotated_at ${active}
     AND a.client_id = ? AND a.resource = ? AND k.refresh_hash = ?`,
    now, client, `${settings.publicUrl}/mcp`, digest,
  );
  if (!row || !isConfigured(row, settings.providers)) return null;
  if (row.rotated_at !== null) {
    if (now < row.rotated_at + grace) return null;
    await tx.run('UPDATE assistant_tokens SET revoked_at = ? WHERE id = ?', now, row.id);
    securityEvent(row.user_id, { event: 'assistant-revoked', assistant: row.id });
    return null;
  }
  const response = await issue(tx, row.id, now);
  await tx.run('UPDATE assistant_credentials SET rotated_at = ?, retry = NULL WHERE refresh_hash = ?', now, digest);
  return { response, household: null };
}

export async function exchange(c: Context, db: Database, settings: SignInSettings, inTurn: StrangerLimit) {
  c.header('Pragma', 'no-cache');
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(c.req.header('content-type') ?? '')) {
    return c.json({ error: 'invalid_request' }, 400);
  }
  const form = parameters(new URLSearchParams(await c.req.text()));
  if (!form) return c.json({ error: 'invalid_request' }, 400);
  if (form.resource !== `${settings.publicUrl}/mcp`) return c.json({ error: 'invalid_target' }, 400);
  if (form.scope && form.scope !== 'mcp') return c.json({ error: 'invalid_scope' }, 400);
  const answer = await inTurn(visitor(requestAddress(c, settings.trustTraefik)), async () => {
    const client = await authenticate(db, form, c.req.header('authorization'));
    if (!client) return c.json({ error: 'invalid_client' }, 401);
    const initial = form.grant_type === 'authorization_code';
    if (!initial && form.grant_type !== 'refresh_token') return c.json({ error: 'unsupported_grant_type' }, 400);
    const tokens = await db.transaction(async (tx) => initial
      ? redeem(tx, form, client, settings) : refresh(tx, form.refresh_token, client, settings));
    if (!tokens) return c.json({ error: 'invalid_grant' }, 400);
    if (tokens.household) await inHousehold(tokens.household, () => db.announce(''));
    return c.json(tokens.response);
  });
  return answer ?? c.json({ error: 'temporarily_unavailable' }, 429, { 'Retry-After': '60' });
}
