import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { calculateJwkThumbprint, SignJWT } from 'jose';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { connect, type PairingNotice } from '../src/daemon/api.js';
import type { AppEnv } from '../src/server/context.js';
import { daemonAdmin, daemonAuth } from '../src/server/daemon-auth.js';
import { hash } from '../src/server/sessions.js';
import type { Database, Queries } from '../src/server/storage.js';
import { SETTINGS, startApp, type TestApp } from './helpers.js';

const origin = SETTINGS.publicUrl;
const name = 'Workshop';
type Notice = Exclude<PairingNotice, { error: string }>;
let app: TestApp;
let db: Database;
let other: Database;
let path: string;
let recheck: (tx: Queries) => Promise<void>;
let poll: Headers;
let assertion: string;
let exchanges: number;
let pairings: number;

function routes(db: Database) {
  const daemon = daemonAuth(db, origin);
  daemon.post('/poll', async (c) => {
    recheck = c.get('authenticate');
    await db.transaction(recheck);
    return c.json({ id: c.get('daemonId') });
  });
  const admin = new Hono<AppEnv>();
  admin.use('*', (c, next) => {
    c.set('session', { userId: 1, userName: 'Demo', loginId: 1, issuer: 'https://idp.example.com', only: null, id: 'demo', signedInAt: Date.now() });
    return next();
  });
  return new Hono().route('/api/daemon', daemon).route('/api/print/daemons', admin.route('/', daemonAdmin(db)));
}

const request = (path: string, data: unknown = {}, headers?: RequestInit['headers'], db = app.db, method = 'POST') =>
  routes(db).request(`http://internal.example.com/api/${path}`, { method, headers, body: JSON.stringify(data) });

const admin = (path: string, body: unknown, db = app.db) => request(`print/daemons${path}`, body, undefined, db);

async function makeKey(id?: number) {
  const response = await admin('', { name, id });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  return await response.json() as { id: number; key: string };
}

function transport(url: string, options: RequestInit) {
  const { pathname } = new URL(url);
  const headers = new Headers(options.headers);
  expect(headers.get('x-requested-with')).toBe('XMLHttpRequest');
  expect(options.redirect).toBe('error');
  if (pathname.endsWith('/token')) {
    exchanges++;
    assertion = String(options.body);
  }
  if (pathname.endsWith('/pair')) pairings++;
  if (pathname.endsWith('/poll')) poll = headers;
  return routes(exchanges % 2 ? db : other).request(`http://internal.example.com${pathname}`, options);
}

beforeEach(async () => {
  app = await startApp();
  db = app.db;
  other = db.kind === 'postgres' ? app.connect() : db;
  path = join(app.directory, 'daemon.pem');
  exchanges = pairings = 0;
  vi.stubEnv('BINV_STATE_DIR', app.directory);
  vi.stubGlobal('fetch', transport);
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (other !== db) await other.close();
  await app.close();
});

async function approve(info: PairingNotice, id?: number) {
  if ('error' in info) throw new Error('Expected a pairing code');
  const { code, fingerprint, expiresAt } = info;
  const check = await admin('/pairing', { code: `${code.slice(0, 6)}-${code.slice(6)}`.toLowerCase() }, other);
  expect(check.status).toBe(200);
  expect(await check.json()).toEqual({ fingerprint, expiresAt });
  expect(expiresAt - Date.now()).toBeGreaterThan(59 * 60_000);
  const confirmation = { code, fingerprint, name, id };
  const responses = await Promise.all([admin('/pair', confirmation), admin('/pair', confirmation, other)]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 400]);
  expect((await admin('/pairing', { code })).status).toBe(400);
}

it('shows an API key once, rotates in place and revokes without losing the printer or last contact', async () => {
  const { id, key } = await makeKey();
  expect((await admin('', { name: ' workshop ' })).status).toBe(409);
  expect((await admin('', { id, name: 'Different' })).status).toBe(409);
  expect((await admin('', { name: '  ' })).status).toBe(400);
  const row = await db.first<{ key_hash: string }>('SELECT key_hash FROM print_daemons WHERE id = ?', id);
  expect(row?.key_hash === hash(key)).toBe(true);
  await db.run(`INSERT INTO printers (name, daemon_id, kind, connection, dpi, media)
                VALUES ('Desk', ?, 'zebra', 'usb', 203, '2x1')`, id);
  expect((await request('daemon/poll', {}, { cookie: 'session=present' })).status).toBe(401);
  const keyFile = join(app.directory, 'key');
  writeFileSync(keyFile, `${key}\n`);
  const api = await connect(origin, keyFile, async () => { throw new Error('Unexpected pairing'); });
  expect(await api('poll', {})).toEqual({ id });
  const next = await makeKey(id);
  expect(next.id).toBe(id);
  expect(next.key !== key).toBe(true);
  expect(await db.first('SELECT last_seen_at FROM print_daemons')).toEqual({ last_seen_at: null });
  await expect(other.transaction(recheck)).rejects.toMatchObject({ status: 401 });
  await expect(api('poll', {})).rejects.toThrow('401');
  writeFileSync(keyFile, next.key);
  const rotated = await connect(origin, keyFile);
  expect(await rotated('poll', {})).toEqual({ id });
  const seen = await db.first<{ last_seen_at: number }>('SELECT last_seen_at FROM print_daemons');
  expect(seen?.last_seen_at).toBeGreaterThan(0);
  expect((await request(`print/daemons/${id}`, {}, undefined, other, 'DELETE')).status).toBe(204);
  await expect(rotated('poll', {})).rejects.toThrow('401');
  expect(await db.first('SELECT auth_method, key_hash, last_seen_at FROM print_daemons')).toEqual({
    auth_method: 'key', key_hash: null, last_seen_at: seen?.last_seen_at,
  });
  expect(await db.first('SELECT daemon_id FROM printers WHERE daemon_id IS NOT NULL')).toEqual({ daemon_id: id });
  await expect(connect('http://example.com', keyFile)).rejects.toThrow('HTTPS');
  await expect(connect(`${origin}/path`, keyFile)).rejects.toThrow('origin');
  await expect(rotated('../other', {})).rejects.toThrow('endpoint');
});

it('requires a matching fingerprint and explicit name and ID before replacing an existing key', async () => {
  const { id, key } = await makeKey();
  const api = await connect(origin, undefined, async (notice) => {
    if ('error' in notice) throw new Error('Unexpected offline notice');
    const { code, fingerprint } = notice;
    const own = createPublicKey(readFileSync(path)).export({ format: 'jwk' });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(fingerprint).toBe(await calculateJwkThumbprint(own));
    expect((await admin('/pair', { code, fingerprint: randomBytes(32).toString('base64url'), id, name })).status).toBe(409);
    expect((await admin('/pair', { code, fingerprint, id, name: 'Hall' })).status).toBe(409);
    expect((await admin('/pair', { code, fingerprint, name })).status).toBe(409);
    await approve(notice, id);
  });
  expect((await request('daemon/poll', {}, { authorization: `Bearer ${key}` })).status).toBe(401);
  expect(await api('poll', {})).toEqual({ id });
  const before = await db.first('SELECT auth_method, last_seen_at FROM print_daemons');
  expect(before).toMatchObject({ auth_method: 'paired', last_seen_at: expect.any(Number) });
  expect((await request(`print/daemons/${id}`, {}, undefined, other, 'DELETE')).status).toBe(204);
  expect(await db.first('SELECT auth_method, last_seen_at FROM print_daemons')).toEqual(before);
  await expect(db.transaction(recheck)).rejects.toMatchObject({ status: 401 });
  await expect(api('poll', {})).rejects.toThrow('401');
  await expect(api('poll', {})).rejects.toThrow('Restart');
  await expect(connect(origin)).rejects.toThrow('Restart');
  expect(pairings).toBe(1);
});

it('binds a short token to the signing key and each proof to its request across replicas', async () => {
  const api = await connect(origin, undefined, approve);
  expect(await api('poll', {})).toEqual({ id: 1 });
  const authorization = poll.get('authorization')!;
  const token = authorization.slice(5);
  const saved = await db.first<{ token_hash: string }>('SELECT token_hash FROM daemon_tokens');
  expect(saved?.token_hash === hash(token)).toBe(true);
  expect((await request('daemon/poll', {}, { authorization })).status).toBe(401);
  expect((await request('daemon/poll', {}, poll, other)).status).toBe(401);
  expect((await request('daemon/token', JSON.parse(assertion), undefined, other)).status).toBe(401);
  const key = createPrivateKey(readFileSync(path));
  const claims = {
    htm: 'POST', htu: `${origin}/api/daemon/poll`, ath: createHash('sha256').update(token).digest('base64url'),
    iat: Math.floor(Date.now() / 1000),
  };
  const signed = async (changes: Partial<typeof claims>, signer = key) => {
    const jwk = createPublicKey(signer).export({ format: 'jwk' });
    const dpop = await new SignJWT({ ...claims, ...changes }).setJti(randomUUID())
      .setProtectedHeader({ typ: 'dpop+jwt', alg: 'EdDSA', jwk }).sign(signer);
    return { dpop, authorization };
  };
  for (const change of [{ htm: 'GET' }, { htu: `${origin}/api/daemon/claim` }, { ath: '' }, { iat: claims.iat - 90 }]) {
    expect((await request('daemon/poll', {}, await signed(change))).status).toBe(401);
  }
  const otherKey = generateKeyPairSync('ed25519').privateKey;
  expect((await request('daemon/poll', {}, await signed({}, otherKey))).status).toBe(401);
  const once = await signed({});
  const responses = await Promise.all([request('daemon/poll', {}, once), request('daemon/poll', {}, once, other)]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 401]);
  await makeKey(1);
  await expect(db.transaction(recheck)).rejects.toMatchObject({ status: 401 });
  expect((await request('daemon/poll', {}, await signed({}))).status).toBe(401);
});

it('uses server time despite a skewed daemon clock and renews before expiry', async () => {
  await connect(origin, undefined, approve);
  vi.useFakeTimers({ toFake: ['Date', 'performance'] });
  let serverTime = Date.now();
  let requests = 0;
  vi.setSystemTime(serverTime + 86_400_000);
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    if (requests++ === 0) vi.setSystemTime(serverTime);
    try {
      return await transport(url, options);
    } finally {
      if (--requests === 0) vi.setSystemTime(serverTime + 86_400_000);
    }
  });
  const api = await connect(origin);
  await api('poll', {});
  const first = exchanges;
  await api('poll', {});
  expect(exchanges).toBe(first);
  serverTime += 275_000;
  vi.advanceTimersByTime(275_000);
  expect(await Promise.all([api('poll', {}), api('poll', {})])).toEqual([{ id: 1 }, { id: 1 }]);
  expect(exchanges).toBe(first + 1);
  expect(pairings).toBe(1);
});

it('resumes pairing without another notice, and requires reboot to replace an expired code', async () => {
  let info!: Notice;
  const pause = async (notice: PairingNotice) => {
    if ('error' in notice) throw new Error('Unexpected offline notice');
    info = notice;
    throw new Error('Service stopped');
  };
  await expect(connect(origin, undefined, pause)).rejects.toThrow('Service stopped');
  const original = info.fingerprint;
  await db.run('UPDATE daemon_pairings SET expires_at = 0');
  expect((await admin('/pairing', { code: info.code })).status).toBe(400);
  await expect(connect(origin, undefined, pause)).rejects.toThrow('Restart');
  expect(pairings).toBe(1);
  rmSync(join(app.directory, 'boot.json'));
  await expect(connect(origin, undefined, pause)).rejects.toThrow('Service stopped');
  expect(info.fingerprint).toBe(original);
  await approve(info);
  const api = await connect(origin, undefined, pause);
  expect(await api('poll', {})).toEqual({ id: 1 });
  expect(pairings).toBe(2);
  chmodSync(path, 0o644);
  await expect(connect(origin)).rejects.toThrow('0600');
});

it('reserves just one notice across overlapping service starts', async () => {
  let notices = 0;
  let release!: () => void;
  const started = new Promise<void>((resolve) => { release = resolve; });
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    if (url.endsWith('/token')) {
      if (exchanges === 0) {
        const first = transport(url, options);
        await started;
        return first;
      }
      release();
    }
    return transport(url, options);
  });
  const start = () => connect(origin, undefined, async () => { notices++; throw new Error('Paused'); });
  await Promise.allSettled([start(), start()]);
  expect(notices).toBe(1);
  expect(pairings).toBe(1);
});

it('gives one generic notice on initial failure without leaking transport errors', async () => {
  const notices: PairingNotice[] = [];
  const notify = async (notice: PairingNotice) => { notices.push(notice); };
  vi.stubGlobal('fetch', async () => { throw new Error('Simulated outage'); });
  await expect(connect(origin, undefined, notify)).rejects.toThrow();
  await expect(connect(origin, undefined, notify)).rejects.toThrow();
  expect(notices).toEqual([{ error: 'Cannot reach binventory' }]);
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    const response = await transport(url, options);
    if (url.endsWith('/pair')) {
      const { code } = await response.clone().json() as { code: string };
      const { fingerprint } = await (await admin('/pairing', { code })).json() as { fingerprint: string };
      expect((await admin('/pair', { name, code, fingerprint })).status).toBe(200);
    }
    return response;
  });
  await connect(origin, undefined, notify);
  expect(notices).toHaveLength(1);
});

it('expires one-use challenges and shares bounded pairing attempts across replicas', async () => {
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    if (url.endsWith('/token')) await other.run('UPDATE daemon_challenges SET expires_at = 0');
    return transport(url, options);
  });
  await expect(connect(origin)).rejects.toThrow('401');
  for (let n = 0; n < 20; n++) {
    expect((await admin('/pairing', { code: 'NOT-A-CODE' }, n % 2 ? db : other)).status).toBe(400);
  }
  expect((await admin('/pair', {})).status).toBe(429);
  await db.run('UPDATE daemon_limits SET reset_at = 0');
  expect((await admin('/pairing', { code: 'NOT-A-CODE' })).status).toBe(400);
  const publicKey = randomBytes(32).toString('base64url');
  for (let n = 0; n < 180; n++) {
    expect((await request('daemon/challenge', { publicKey }, undefined, n % 2 ? db : other)).status).toBe(200);
  }
  expect((await request('daemon/challenge', { publicKey })).status).toBe(429);
  expect(await db.first('SELECT COUNT(*) AS n FROM daemon_challenges')).toEqual({ n: 180 });
});

it('gives each address a separate allowance for pairing and reads a full counter without updating it', async () => {
  const target = app.open({ signIn: { ...SETTINGS, trustTraefik: true } });
  const post = (ip: string) => app.request('/api/daemon/pair', {
    method: 'POST', headers: { 'x-real-ip': ip, 'content-type': 'application/json' }, body: '{}',
  }, target);
  for (let n = 0; n < 20; n++) expect((await post('192.0.2.1')).status).toBe(400);
  const first = vi.spyOn(db, 'first');
  expect((await post('192.0.2.1')).status).toBe(429);
  expect(first.mock.calls.some(([sql]) => /INSERT INTO daemon_limits/.test(sql))).toBe(false);
  first.mockClear();
  expect((await post('192.0.2.1')).status).toBe(429);
  expect(first).not.toHaveBeenCalled();
  expect((await post('192.0.2.2')).status).toBe(400);
  expect(JSON.stringify(await db.all('SELECT action FROM daemon_limits'))).not.toContain('192.0.2.');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 60_001);
  expect((await post('192.0.2.1')).status).toBe(400);
});

it('bounds simultaneous counter updates from one address before they reach the database', async () => {
  const target = app.open({ signIn: { ...SETTINGS, trustTraefik: true } });
  const post = (ip: string) => app.request('/api/daemon/challenge', {
    method: 'POST', headers: { 'x-real-ip': ip }, body: JSON.stringify({ publicKey: randomBytes(32).toString('base64url') }),
  }, target);
  const first = vi.spyOn(db, 'first');
  const responses = await Promise.all([...Array.from({ length: 20 }, () => post('192.0.2.1')), post('192.0.2.2')]);
  expect(responses.pop()?.status).toBe(200);
  expect(responses.filter((r) => r.status === 429)).toHaveLength(12);
  expect(first.mock.calls.filter(([sql]) => /INSERT INTO daemon_limits/.test(sql))).toHaveLength(9);
});

it('keeps signed station requests separate from the ordinary address allowance', async () => {
  await connect(origin, undefined, approve);
  const publicKey = createPublicKey(readFileSync(path)).export({ format: 'jwk' }).x;
  await request('daemon/challenge', { publicKey });
  await request('daemon/token', {});
  await db.run("UPDATE daemon_limits SET attempts = 180 WHERE action NOT LIKE '%:station:%'");
  expect((await request('daemon/challenge', { publicKey })).status).toBe(429);
  expect((await request('daemon/token', {})).status).toBe(429);
  const station = await connect(origin);
  expect(await station('poll', {})).toEqual({ id: 1 });
  await db.run("UPDATE daemon_limits SET attempts = 180 WHERE action LIKE 'token:station:%'");
  await expect(connect(origin)).rejects.toThrow('429');
});

it('leaves a second paired station on the same network its own sign-in allowance', async () => {
  await connect(origin, undefined, approve);
  vi.stubEnv('BINV_STATE_DIR', join(app.directory, 'second'));
  await connect(origin, undefined, async (notice) => {
    if ('error' in notice) throw new Error(notice.error);
    const { fingerprint, code } = notice;
    expect((await admin('/pair', { name: 'Side table', fingerprint, code })).status).toBe(200);
  });
  await db.run("UPDATE daemon_limits SET attempts = 180 WHERE action LIKE '%:station:1'");
  expect(await (await connect(origin))('poll', {})).toEqual({ id: 2 });
  vi.stubEnv('BINV_STATE_DIR', app.directory);
  await expect(connect(origin)).rejects.toThrow('429');
});

it('checks the signing identity, exact audience and nonce before consuming the challenge', async () => {
  const key = generateKeyPairSync('ed25519').privateKey;
  const jwk = createPublicKey(key).export({ format: 'jwk' });
  const client = await calculateJwkThumbprint(jwk);
  const response = await request('daemon/challenge', { publicKey: jwk.x });
  const { nonce, serverTime } = await response.json() as { nonce: string; serverTime: number };
  const iat = Math.floor(serverTime / 1000);
  const claims = { nonce, iss: client, sub: client, aud: `${origin}/api/daemon/token`, iat, exp: iat + 60 };
  const assertionFor = async (changes: Partial<typeof claims>, signer = key) => ({
    nonce,
    client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
    client_assertion: await new SignJWT({ ...claims, ...changes }).setJti(randomUUID())
      .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT' }).sign(signer),
  });
  for (const change of [{ nonce: '' }, { sub: 'other' }, { aud: `${origin}/api/daemon/pair` }, { exp: iat - 10 }]) {
    expect((await request('daemon/token', await assertionFor(change))).status).toBe(401);
  }
  expect((await request('daemon/token', await assertionFor({}, generateKeyPairSync('ed25519').privateKey))).status).toBe(401);
  const valid = await assertionFor({});
  const responses = await Promise.all([request('daemon/token', valid), request('daemon/token', valid, undefined, other)]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 401]);
});
