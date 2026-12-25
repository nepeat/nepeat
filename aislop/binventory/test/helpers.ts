import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { createApp, type AppOptions } from '../src/server/app.js';
import { openDirectory } from '../src/server/directory.js';
import { createMetrics } from '../src/server/metrics.js';
import { openDatabase } from '../src/server/open.js';
import { createScriptRunner } from '../src/server/script-runner.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { readDatabaseSettings, type Provider, type SignInSettings } from '../src/server/settings.js';
import { createFirstUser, recognizeLogin } from '../src/server/users.js';
import type { ThingInput } from '../src/shared/inputs.js';
import type { CountResult, Thing, ThingDetail } from '../src/shared/types.js';

export const EMAIL = 'demo@example.com';

export const MAIN: Provider = {
  id: 'main',
  name: 'Main',
  issuer: 'https://idp.example.com',
  key: 'https://idp.example.com',
  clientId: 'binventory',
  clientSecret: 'test-secret',
  callback: '/auth/callback',
};
export const OTHER: Provider = {
  id: 'other',
  name: 'Other',
  issuer: 'https://other.example.com/realm/',
  key: 'https://other.example.com/realm',
  clientId: 'binventory-other',
  clientSecret: 'other-secret',
  callback: '/auth/callback/other',
};

export const SETTINGS: SignInSettings = { publicUrl: 'https://binventory.example.com', providers: [MAIN] };

export const identityOf = (email: string, verified = true) => ({
  subject: createHash('sha256').update(email).digest('hex'),
  email,
  verified,
});

export const SERVER = process.env['TEST_DATABASE_URL'];

async function onServer(sql: string): Promise<void> {
  const client = new pg.Client(SERVER);
  await client.connect();
  await client.query(sql);
  await client.end();
}

export async function createStorage() {
  const directory = mkdtempSync(join(tmpdir(), 'binventory-'));
  const name = `binventory_${randomUUID().replaceAll('-', '')}`;
  const env: Record<string, string> = { DATA_DIR: directory };
  if (SERVER) {
    await onServer(`CREATE DATABASE ${name}`);
    env['DATABASE_URL'] = Object.assign(new URL(SERVER), { pathname: name }).href;
  }
  return {
    directory,
    env,
    connect: () => openDatabase(readDatabaseSettings(env)),
    remove: async () => {
      if (SERVER) await onServer(`DROP DATABASE ${name} WITH (FORCE)`);
      rmSync(directory, { recursive: true });
    },
  };
}

export async function startApp() {
  const { directory, env, connect, remove } = await createStorage();
  const db = connect();
  const files = openDirectory(directory);
  const metrics = createMetrics(db, 'abc1234');
  const runner = createScriptRunner();
  const open = (options: Partial<AppOptions> = {}) =>
    createApp({ db, files, metrics, runner, site: 'test/site', signIn: SETTINGS, ...options });
  const app = open();
  await createFirstUser(db, { name: 'demo', emails: [EMAIL] }, MAIN.key);
  const loginId = (await recognizeLogin(db, MAIN.key, identityOf(EMAIL)))!;
  const cookie = sessionCookie(await createSession(db, loginId));

  const request = async (path: string, init: RequestInit = {}, target = app) => {
    const headers = new Headers(init.headers);
    headers.set('cookie', cookie);
    headers.set('x-requested-with', 'XMLHttpRequest');
    return target.request(path, { ...init, headers });
  };
  const send = (method: string, path: string, body: unknown = {}) =>
    request(path, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
  const read = async <T>(response: Response): Promise<T> => {
    if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
    return (await response.json()) as T;
  };
  const get = async <T>(path: string) => read<T>(await request(path));

  return {
    db,
    runner,
    connect,
    directory,
    env,
    loginId,
    open,
    request,
    send,
    get,
    add: async (input: ThingInput) => read<Thing>(await send('POST', '/api/things', input)),
    detail: (code: string) => get<ThingDetail>(`/api/things/${code}`),
    thing: async (code: string) => (await get<ThingDetail>(`/api/things/${code}`)).thing,
    scan: (code: string) => get<Thing[]>(`/api/scan?code=${encodeURIComponent(code)}`),
    search: (query: string) => get<Thing[]>(`/api/search?q=${encodeURIComponent(query)}`),
    move: (code: string, to: string | null, more = {}) => send('POST', `/api/things/${code}/move`, { to, ...more }),
    act: async (code: string, action: string, body: unknown) =>
      read<Thing>(await send('POST', `/api/things/${code}/${action}`, body)),
    count: async (code: string, seen: string[], startedAt = Date.now() + 1000) =>
      read<CountResult>(await send('POST', `/api/things/${code}/count`, { startedAt, seen })),
    upload: (code: string, contentType: string, body: string | Uint8Array<ArrayBuffer>, kind = 'photo') =>
      request(`/api/things/${code}/files?kind=${kind}&name=${kind}`, {
        method: 'POST',
        headers: { 'content-type': contentType, 'content-length': String(Buffer.byteLength(body)) },
        body,
      }),
    metrics: async () => (await metrics.app.request('/metrics')).text(),
    close: async () => {
      await runner.close();
      await db.close();
      await remove();
    },
  };
}

export type TestApp = Awaited<ReturnType<typeof startApp>>;
export const names = (nodes: { name: string }[]) => nodes.map((node) => node.name);
