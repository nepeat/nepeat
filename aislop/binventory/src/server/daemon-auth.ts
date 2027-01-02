import { createHash, randomBytes, randomInt } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { calculateJwkThumbprint, jwtVerify } from 'jose';
import { z } from 'zod';
import { ID_CHARACTERS } from '../shared/codes.js';
import { fail, readBody, type AppEnv } from './context.js';
import { inHousehold, isLimited, requireHousehold } from './households.js';
import { requestAddress, visitor } from './request-address.js';
import { securityEvent } from './security-events.js';
import { hash } from './sessions.js';
import type { Database, Queries } from './storage.js';

export type DaemonEnv = { Variables: { daemonId: number; authenticate: (tx: Queries) => Promise<void> } };

const MINUTE = 60_000;
const secret = () => randomBytes(32).toString('base64url');
const jwk = (x: string) => ({ kty: 'OKP', crv: 'Ed25519', x });
const fingerprint = (x: string) => calculateJwkThumbprint(jwk(x));
const denied = () => fail(401, 'The print daemon must sign in');
const invalidCode = () => fail(400, 'That pairing code is not valid or has expired');
const digest = z.string().regex(/^[\w-]{43}$/).refine((s) => Buffer.from(s, 'base64url').toString('base64url') === s);
const challengeInput = z.strictObject({ publicKey: digest });
const identity = z.strictObject({
  id: z.int().positive().optional(),
  name: z.string().trim().normalize().min(1).max(80).regex(/^[^\p{Cc}]+$/u),
});
const code = z.string().max(32).transform((s) => s.replace(/[\s-]/g, '').toUpperCase()).pipe(z.string().regex(/^[A-HJKMNP-Z2-9]{12}$/));
const assertion = z.strictObject({
  nonce: digest,
  client_assertion_type: z.literal('urn:ietf:params:oauth:client-assertion-type:jwt-bearer'),
  client_assertion: z.string().max(2048),
});

const nextCleanup = new WeakMap<Database, number>();
const tooMany = () => fail(429, 'Too many requests. Try again in a minute.');

async function limit(db: Database, action: string, maximum: number, full?: Map<string, number>) {
  const now = Date.now();
  if ((full?.get(action) ?? 0) > now) throw tooMany();
  const exhausted = await db.first<{ reset_at: number }>(
    'SELECT reset_at FROM daemon_limits WHERE action = ? AND reset_at > ? AND attempts >= ?', action, now, maximum,
  );
  if (exhausted) {
    if (full) {
      if (full.size >= 4096) full.delete(full.keys().next().value!);
      full.set(action, exhausted.reset_at);
    }
    throw tooMany();
  }
  if (now >= (nextCleanup.get(db) ?? 0)) {
    nextCleanup.set(db, now + MINUTE);
    await db.run('DELETE FROM daemon_limits WHERE reset_at <= ?', now);
    await db.run('DELETE FROM daemon_proofs WHERE expires_at <= ?', now);
  }
  const allowed = await db.first(
    `INSERT INTO daemon_limits (action, reset_at, attempts) VALUES (?1, ?2, 1)
     ON CONFLICT (action) DO UPDATE SET
       reset_at = CASE WHEN daemon_limits.reset_at <= ?3 THEN ?2 ELSE daemon_limits.reset_at END,
       attempts = CASE WHEN daemon_limits.reset_at <= ?3 THEN 1 ELSE daemon_limits.attempts + 1 END
     WHERE daemon_limits.reset_at <= ?3 OR daemon_limits.attempts < ?4 RETURNING attempts`,
    action, now + MINUTE, now, maximum,
  );
  if (!allowed) throw tooMany();
}

async function revoke(tx: Queries, id: number, name?: string) {
  const daemon = await tx.first<{ name: string; public_key: string | null; key_hash: string | null }>(
    'SELECT name, public_key, key_hash FROM print_daemons WHERE id = ? AND household_id = ?', id, requireHousehold(),
  );
  if (!daemon || (name !== undefined && name !== daemon.name)) throw fail(409, 'Check the daemon name and ID');
  if (!daemon.public_key && !daemon.key_hash) return false;
  await tx.run('DELETE FROM daemon_tokens WHERE daemon_id = ?', id);
  await tx.run('DELETE FROM daemon_challenges WHERE public_key = ?', daemon.public_key);
  await tx.run('UPDATE print_daemons SET public_key = NULL, key_hash = NULL WHERE id = ?', id);
  return true;
}

async function register(tx: Queries, { name, id }: z.output<typeof identity>, keyHash: string | null, publicKey: string | null, creator: number) {
  if (isLimited() || !await tx.first(
    "SELECT 1 FROM members WHERE household_id = ? AND user_id = ? AND role = 'owner'", requireHousehold(), creator,
  )) throw fail(403, 'Only owners can set up printers.');
  const method = publicKey ? 'paired' : 'key';
  if (id !== undefined) {
    await revoke(tx, id, name);
    await tx.run(
      'UPDATE print_daemons SET auth_method = ?, key_hash = ?, public_key = ?, created_by = ?, last_seen_at = NULL WHERE id = ?',
      method, keyHash, publicKey, creator, id,
    );
    return id;
  }
  const daemon = await tx.first<{ id: number }>(
    `INSERT INTO print_daemons (name, auth_method, key_hash, public_key, household_id, created_by) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING RETURNING id`, name, method, keyHash, publicKey, requireHousehold(), creator,
  );
  if (!daemon) throw fail(409, 'That daemon name is taken');
  return daemon.id;
}

export async function revokeCreatedStations(tx: Queries, person: number) {
  const stations = await tx.all<{ id: number }>(
    'SELECT id FROM print_daemons WHERE household_id = ? AND created_by = ?', requireHousehold(), person,
  );
  for (const { id } of stations) await revoke(tx, id);
}

async function pairing(db: Queries, code: string) {
  const row = await db.first<{ public_key: string; expires_at: number }>(
    'SELECT public_key, expires_at FROM daemon_pairings WHERE code_hash = ? AND expires_at > ?', hash(code), Date.now(),
  );
  if (!row) throw invalidCode();
  return { publicKey: row.public_key, fingerprint: await fingerprint(row.public_key), expiresAt: row.expires_at };
}

export function daemonAdmin(db: Database): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.post('/', async (c) => {
    const input = await readBody(c, identity);
    const key = `bpd_${secret()}`;
    const id = await db.transaction((tx) => register(tx, input, hash(key), null, c.get('session').userId));
    securityEvent(c.get('session').userId, { event: input.id ? 'station-key-replaced' : 'station-key-created', station: id });
    c.header('cache-control', 'no-store');
    return c.json({ id, key });
  });
  app.delete('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isSafeInteger(id) || id < 1) throw fail(400, 'Invalid daemon ID');
    const revoked = await db.transaction((tx) => revoke(tx, id));
    if (revoked) securityEvent(c.get('session').userId, { event: 'station-revoked', station: id });
    return c.body(null, 204);
  });
  app.post('/pairing', async (c) => {
    await limit(db, `confirm:${c.get('session').userId}`, 20);
    const input = await readBody(c, z.strictObject({ code }));
    const { fingerprint, expiresAt } = await pairing(db, input.code);
    return c.json({ fingerprint, expiresAt });
  });
  app.post('/pair', async (c) => {
    await limit(db, `confirm:${c.get('session').userId}`, 20);
    const input = await readBody(c, identity.extend({ code, fingerprint: digest }));
    const id = await db.transaction(async (tx) => {
      const pending = await pairing(tx, input.code);
      if (input.fingerprint !== pending.fingerprint) throw fail(409, 'Check the fingerprint on the daemon');
      if (await tx.first('SELECT id FROM print_daemons WHERE public_key = ?', pending.publicKey)) {
        throw fail(409, 'That daemon is already paired');
      }
      await tx.run('DELETE FROM daemon_pairings WHERE public_key = ?', pending.publicKey);
      return register(tx, input, null, pending.publicKey, c.get('session').userId);
    });
    securityEvent(c.get('session').userId, { event: 'station-paired', station: id });
    return c.json({ id });
  });
  return app;
}

async function assertedKey(db: Database, c: Context, audience: string) {
  const { nonce, client_assertion } = await readBody(c, assertion);
  const challenge = await db.first<{ public_key: string }>(
    'SELECT public_key FROM daemon_challenges WHERE nonce_hash = ? AND expires_at > ?', hash(nonce), Date.now(),
  );
  if (!challenge) throw denied();
  const key = challenge.public_key;
  const client = await fingerprint(key);
  const { payload } = await jwtVerify(client_assertion, jwk(key), {
    algorithms: ['EdDSA'], typ: 'JWT', audience, issuer: client, subject: client,
    maxTokenAge: 60, clockTolerance: 5, requiredClaims: ['exp', 'jti', 'nonce'],
  }).catch(() => { throw denied(); });
  if (payload.nonce !== nonce || payload.aud !== audience || !z.uuid().safeParse(payload.jti).success) throw denied();
  return { key, nonce };
}

async function consume(tx: Queries, { key, nonce }: { key: string; nonce: string }) {
  const used = await tx.first(
    `DELETE FROM daemon_challenges WHERE nonce_hash = ? AND public_key = ? AND expires_at > ? RETURNING nonce_hash`,
    hash(nonce), key, Date.now(),
  );
  if (!used) throw denied();
  return tx.first<{ id: number }>('SELECT id FROM print_daemons WHERE public_key = ?', key);
}

async function proofFor(c: Context, url: string, token: string | undefined, publicKey: string) {
  const proof = c.req.header('dpop');
  if (!proof || proof.length > 2048) throw denied();
  const { payload, protectedHeader } = await jwtVerify(proof, jwk(publicKey), {
    algorithms: ['EdDSA'], typ: 'dpop+jwt', maxTokenAge: 60, clockTolerance: 5, requiredClaims: ['jti', 'htm', 'htu'],
  }).catch(() => { throw denied(); });
  const key = protectedHeader.jwk;
  const ath = token && createHash('sha256').update(token).digest('base64url');
  if (
    key?.kty !== 'OKP' || key.crv !== 'Ed25519' || key.x !== publicKey || 'd' in key ||
    payload.htm !== c.req.method || payload.htu !== url || payload.ath !== ath || !z.uuid().safeParse(payload.jti).success
  ) throw denied();
  return hash(`${publicKey}:${payload.jti}`);
}

async function rememberProof(db: Queries, proof: string) {
  const fresh = await db.first(
    `INSERT INTO daemon_proofs (proof_hash, expires_at) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING proof_hash`,
    proof, Date.now() + 2 * MINUTE,
  );
  if (!fresh) throw denied();
}

const tokenQuery = `SELECT d.id, d.public_key, d.household_id FROM daemon_tokens t JOIN print_daemons d
                    ON d.id = t.daemon_id AND d.public_key = t.public_key
                    JOIN households h ON h.id = d.household_id AND h.closed_at IS NULL
                    WHERE t.token_hash = ? AND t.expires_at > ?`;

async function authorize(db: Database, c: Context, url: string) {
  const authorization = c.req.header('authorization') ?? '';
  if (/^Bearer bpd_[\w-]{43}$/.test(authorization)) {
    const keyHash = hash(authorization.slice(7));
    const daemon = await db.first<{ id: number; household_id: number }>(
      `UPDATE print_daemons SET last_seen_at = ? WHERE key_hash = ?
       AND household_id IN (SELECT id FROM households WHERE closed_at IS NULL) RETURNING id, household_id`, Date.now(), keyHash,
    );
    if (!daemon) throw denied();
    const authenticate = async (tx: Queries) => {
      if (!(await tx.first(
        'SELECT 1 FROM print_daemons d JOIN households h ON h.id = d.household_id AND h.closed_at IS NULL WHERE d.id = ? AND d.key_hash = ?', daemon.id, keyHash,
      ))) throw denied();
    };
    return { id: daemon.id, household: daemon.household_id, authenticate };
  }
  if (!/^DPoP [\w-]{43}$/.test(authorization)) throw denied();
  const token = authorization.slice(5);
  const tokenHash = hash(token);
  const daemon = await db.first<{ id: number; public_key: string; household_id: number }>(tokenQuery, tokenHash, Date.now());
  if (!daemon) throw denied();
  const proof = await proofFor(c, url, token, daemon.public_key);
  const authenticate = async (tx: Queries) => {
    if (!(await tx.first(tokenQuery, tokenHash, Date.now()))) throw denied();
  };
  await db.transaction(async (tx) => {
    await authenticate(tx);
    const now = Date.now();
    await tx.run('DELETE FROM daemon_proofs WHERE expires_at <= ?', now);
    await rememberProof(tx, proof);
    await tx.run('UPDATE print_daemons SET last_seen_at = ? WHERE id = ?', now, daemon.id);
  });
  return { id: daemon.id, household: daemon.household_id, authenticate };
}

export function daemonAuth(db: Database, publicUrl?: string, trustTraefik?: boolean): Hono<DaemonEnv> {
  const app = new Hono<DaemonEnv>();
  const url = (c: Context) => new URL(publicUrl ?? c.req.url).origin + new URL(c.req.url).pathname;
  const full = new Map<string, number>();
  const pending = new Map<string, number>();
  const byAddress = async (c: Context, action: string, maximum: number) => {
    const key = `${action}:${visitor(requestAddress(c, trustTraefik))}`;
    const count = pending.get(key) ?? 0;
    if (count >= 8) throw tooMany();
    pending.set(key, count + 1);
    try {
      await limit(db, key, maximum, full);
    } finally {
      const left = pending.get(key)! - 1;
      if (left) pending.set(key, left);
      else pending.delete(key);
    }
  };
  const station = (key: string) => db.first<{ id: number }>('SELECT id FROM print_daemons WHERE public_key = ?', key);
  app.post('/challenge', async (c) => {
    const signed = c.req.header('dpop');
    if (!signed) await byAddress(c, 'challenge', 180);
    const { publicKey } = await readBody(c, challengeInput).catch(async (error: unknown) => {
      if (signed) await byAddress(c, 'challenge', 180);
      throw error;
    });
    const paired = signed && await station(publicKey);
    const proof = paired && await proofFor(c, url(c), undefined, publicKey).catch(() => null);
    if (paired && proof) {
      await rememberProof(db, proof);
      await limit(db, `challenge:station:${paired.id}`, 180);
    } else if (signed) {
      await byAddress(c, 'challenge', 180);
    }
    const nonce = secret();
    const serverTime = Date.now();
    await db.run('DELETE FROM daemon_challenges WHERE expires_at <= ?', serverTime);
    await db.run(
      'INSERT INTO daemon_challenges (nonce_hash, public_key, expires_at) VALUES (?, ?, ?)',
      hash(nonce), publicKey, serverTime + MINUTE,
    );
    return c.json({ nonce, serverTime });
  });
  app.post('/pair', async (c) => {
    await byAddress(c, 'pair', 20);
    const client = await assertedKey(db, c, url(c));
    const result = await db.transaction(async (tx) => {
      if (await consume(tx, client)) throw fail(409, 'This daemon is already paired');
      const now = Date.now();
      const expiresAt = now + 60 * MINUTE;
      await tx.run('DELETE FROM daemon_pairings WHERE expires_at <= ? OR public_key = ?', now, client.key);
      const code = Array.from({ length: 12 }, () => ID_CHARACTERS[randomInt(ID_CHARACTERS.length)]).join('').toUpperCase();
      await tx.run('INSERT INTO daemon_pairings (code_hash, public_key, expires_at) VALUES (?, ?, ?)', hash(code), client.key, expiresAt);
      return { code, expiresAt };
    });
    c.header('cache-control', 'no-store');
    return c.json(result);
  });
  app.post('/token', async (c) => {
    const client = await assertedKey(db, c, url(c)).catch(async (error: unknown) => {
      await byAddress(c, 'token', 180);
      throw error;
    });
    const paired = await station(client.key);
    if (paired) await limit(db, `token:station:${paired.id}`, 180);
    else await byAddress(c, 'token', 180);
    const result = await db.transaction(async (tx) => {
      const daemon = await consume(tx, client);
      const serverTime = Date.now();
      if (!daemon) {
        const pending = await tx.first(
          'SELECT 1 FROM daemon_pairings WHERE public_key = ? AND expires_at > ?', client.key, serverTime,
        );
        return { paired: false, pending: !!pending };
      }
      const token = secret();
      const expiresAt = serverTime + 5 * MINUTE;
      await tx.run('DELETE FROM daemon_tokens WHERE expires_at <= ?', serverTime);
      await tx.run(
        'INSERT INTO daemon_tokens (token_hash, daemon_id, public_key, expires_at) VALUES (?, ?, ?, ?)',
        hash(token), daemon.id, client.key, expiresAt,
      );
      return { paired: true, token, expiresAt, serverTime };
    });
    c.header('cache-control', 'no-store');
    return c.json(result);
  });
  app.use('*', async (c, next) => {
    const { id, household, authenticate } = await authorize(db, c, url(c));
    c.set('daemonId', id);
    c.set('authenticate', authenticate);
    return inHousehold(household, next);
  });
  return app;
}
