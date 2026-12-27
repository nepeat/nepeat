import { createHash, randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll } from 'vitest';
import { createApp, type AppOptions } from '../src/server/app.js';
import { openDirectory } from '../src/server/directory.js';
import { createMetrics } from '../src/server/metrics.js';
import { openDatabase } from '../src/server/open.js';
import { createScriptRunner } from '../src/server/script-runner.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { readDatabaseSettings, type Provider, type SignInSettings } from '../src/server/settings.js';
import type { SqlValue } from '../src/server/storage.js';
import { createFirstUser, recognizeLogin } from '../src/server/users.js';
import type { ThingInput } from '../src/shared/inputs.js';
import { plainText, tagged } from '../src/shared/names.js';
import type { CountResult, Thing, ThingDetail } from '../src/shared/types.js';

export const EMAIL = 'demo@example.com';

/** An ID that nothing has. */
export const NOTHING = 'n4th2ng'.padEnd(26, 'z');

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

async function onServer(sql: string, url = SERVER): Promise<void> {
  const client = new pg.Client(url);
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** A new directory with only the migrations that come before this one. */
export function migrationsBefore(next: string): string {
  const [from, to] = [`migrations/${SERVER ? 'postgres' : 'sqlite'}`, mkdtempSync(join(tmpdir(), 'binventory-migrations-'))];
  for (const name of readdirSync(from).filter((name) => name < next)) cpSync(join(from, name), join(to, name));
  return to;
}

const storageName = () => `binventory_${randomUUID().replaceAll('-', '')}`;
const databaseUrl = (name: string) => Object.assign(new URL(SERVER!), { pathname: name }).href;

function localStorage() {
  const directory = mkdtempSync(join(tmpdir(), 'binventory-'));
  const env: Record<string, string> = { DATA_DIR: directory };
  return { directory, env, connect: () => openDatabase(readDatabaseSettings(env)) };
}

export async function createStorage() {
  const storage = localStorage();
  const name = storageName();
  if (SERVER) {
    await onServer(`CREATE DATABASE ${name}`);
    storage.env['DATABASE_URL'] = databaseUrl(name);
  }
  return {
    ...storage,
    remove: async () => {
      if (SERVER) await onServer(`DROP DATABASE ${name} WITH (FORCE)`);
      rmSync(storage.directory, { recursive: true });
    },
  };
}

let fileDatabase: Promise<string> | undefined;

afterAll(async () => {
  if (fileDatabase) {
    const name = await fileDatabase.catch(() => undefined);
    if (name) await onServer(`DROP DATABASE ${name} WITH (FORCE)`);
    fileDatabase = undefined;
  }
});

async function createAppStorage() {
  if (!SERVER) return createStorage();
  fileDatabase ??= (async () => {
    const name = storageName();
    await onServer(`CREATE DATABASE ${name}`);
    return name;
  })();
  const base = databaseUrl(await fileDatabase);
  const schema = storageName();
  await onServer(`CREATE SCHEMA ${schema}`, base);
  const storage = localStorage();
  const url = new URL(base);
  url.searchParams.set('options', `-c search_path=${schema}`);
  storage.env['DATABASE_URL'] = url.href;
  return {
    ...storage,
    remove: async () => {
      try {
        await onServer(`DROP SCHEMA ${schema} CASCADE`, base);
      } finally {
        rmSync(storage.directory, { recursive: true });
      }
    },
  };
}

export async function startApp() {
  const { directory, env, connect, remove } = await createAppStorage();
  const db = connect();
  const files = openDirectory(directory);
  const metrics = createMetrics(db, 'abc1234');
  const runner = createScriptRunner();
  const open = (options: Partial<AppOptions> = {}) =>
    createApp({ db, files, metrics, runner, site: 'test/site', splash: 'src/splash', signIn: SETTINGS, ...options });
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
    /** Adds something from before the IDs. Its running number is on its label and finds it for good. */
    addOld: async (oldCode: string, name: string, more: Record<string, SqlValue> = {}) => {
      const columns = Object.entries({
        old_code: oldCode, type: oldCode.startsWith('BIN') ? 'bin' : 'asset', name, portable: 1, last_seen_at: 1, created_at: 1, ...more,
      });
      await db.run(
        `INSERT INTO things (id, ${columns.map(([column]) => column).join(', ')}) VALUES (new_thing_id(), ${columns.map(() => '?').join(', ')})`,
        ...columns.map(([, value]) => value),
      );
      return (await get<ThingDetail>(`/api/things/${oldCode}`)).thing;
    },
    /** What was added last. */
    newest: async () => {
      const row = await db.first<{ thing: string }>("SELECT thing_id AS thing FROM events WHERE type = 'added' ORDER BY id DESC LIMIT 1");
      return (await get<ThingDetail>(`/api/things/${row!.thing}`)).thing;
    },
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
/** How a page shows a name: with the start of the ID behind it. */
export const shown = (thing: Pick<Thing, 'name' | 'code'>) => plainText(tagged(thing));
export const tagOf = ({ code }: Pick<Thing, 'code'>) => `#${code.slice(4)}`;
export const names = (nodes: { name: string }[]) => nodes.map((node) => node.name);
