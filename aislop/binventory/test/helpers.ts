import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { inject } from 'vitest';
import { createApp, type AppOptions } from '../src/server/app.js';
import { openDirectory } from '../src/server/directory.js';
import { inShared } from '../src/server/households.js';
import { codeHash, inviteKey, lookupHashes } from '../src/server/invites.js';
import { createMetrics } from '../src/server/metrics.js';
import { openDatabase, sqlitePath } from '../src/server/open.js';
import { createScriptRunner } from '../src/server/script-runner.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { readDatabaseSettings, type Provider, type SignInSettings } from '../src/server/settings.js';
import type { SqlValue } from '../src/server/storage.js';
import { createFirstUser, recognizeLogin } from '../src/server/users.js';
import type { ThingInput } from '../src/shared/inputs.js';
import { plainText, tagged } from '../src/shared/names.js';
import type { CountResult, NewInvite, Thing, ThingDetail } from '../src/shared/types.js';
import type { Template } from './template.js';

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

/** What somebody who typed the code brings along. */
export const proofOf = ({ id, code }: Pick<NewInvite, 'id' | 'code'>) =>
  ({ id, hashes: lookupHashes(inviteKey(MAIN.clientSecret, 'lookup'), codeHash(code)) });

export const identityOf = (email: string, verified = true) => ({
  subject: createHash('sha256').update(email).digest('hex'),
  email,
  verified,
});

export const SERVER = process.env['TEST_DATABASE_URL'];

const server = new pg.Pool({ connectionString: SERVER, max: 2, allowExitOnIdle: true });

/** A new directory with only the migrations that come before this one. */
export function migrationsBefore(next: string): string {
  const [from, to] = [`migrations/${SERVER ? 'postgres' : 'sqlite'}`, mkdtempSync(join(tmpdir(), 'binventory-migrations-'))];
  for (const name of readdirSync(from).filter((name) => name < next)) cpSync(join(from, name), join(to, name));
  return to;
}

const databaseUrl = (name: string) => Object.assign(new URL(SERVER!), { pathname: name }).href;

/** In memory where there is such a directory, so that no test waits for a disk. */
const temporary = existsSync('/dev/shm') ? '/dev/shm' : tmpdir();

interface TestDatabase {
  name: string;
  release: () => Promise<unknown>;
}

/** Copies of the template on PostgreSQL that a test of this file has given back. Emptying one is faster than a new one. */
const free: TestDatabase[] = [];

async function takeCopy({ source, emptying }: Template): Promise<TestDatabase> {
  const name = `${source}_${randomUUID().slice(0, 8)}`;
  await server.query(`CREATE DATABASE ${name} TEMPLATE ${source} STRATEGY FILE_COPY`);
  const own = new pg.Pool({ connectionString: databaseUrl(name), max: 1, idleTimeoutMillis: 2000, allowExitOnIdle: true });
  const copy = { name, release: () => own.query(emptying).then(() => free.push(copy)) };
  return copy;
}

async function createDatabase(): Promise<TestDatabase> {
  const name = `binventory_${randomUUID().replaceAll('-', '')}`;
  await server.query(`CREATE DATABASE ${name}`);
  return { name, release: () => server.query(`DROP DATABASE ${name} WITH (FORCE)`) };
}

/** A database without any tables, or an empty one with all of them. */
export async function createStorage(template?: Template) {
  const directory = mkdtempSync(join(temporary, 'binventory-'));
  const env: Record<string, string> = { DATA_DIR: directory };
  const database = SERVER ? await (template ? (free.pop() ?? takeCopy(template)) : createDatabase()) : undefined;
  if (database) env['DATABASE_URL'] = databaseUrl(database.name);
  else if (template) copyFileSync(template.source, sqlitePath(directory));
  return {
    directory,
    env,
    connect: () => openDatabase(readDatabaseSettings(env)),
    remove: async () => {
      await database?.release();
      rmSync(directory, { recursive: true });
    },
  };
}

export async function startApp() {
  const { directory, env, connect, remove } = await createStorage(inject('template'));
  const db = connect();
  const files = openDirectory(directory);
  const metrics = createMetrics(db, 'abc1234');
  const runner = createScriptRunner();
  const open = (options: Partial<AppOptions> = {}) => {
    const made = createApp({ db, files, metrics, runner, site: 'test/site', splash: 'src/splash', signIn: SETTINGS, ...options });
    // A test runs in the first household, and no request may borrow that from it.
    const { fetch, request } = made;
    made.fetch = (...values) => inShared(() => fetch(...values));
    made.request = (...values) => inShared(() => request(...values));
    return made;
  };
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
