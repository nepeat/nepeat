import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SignInSettings } from '../src/server/settings.js';
import { createApp, type AppOptions } from '../src/server/app.js';
import { openDirectory } from '../src/server/directory.js';
import { createMetrics } from '../src/server/metrics.js';
import { createSession, sessionCookie } from '../src/server/sign-in.js';
import { openSqlite } from '../src/server/sqlite.js';
import type { ThingInput } from '../src/shared/inputs.js';
import type { CountResult, Thing, ThingDetail } from '../src/shared/types.js';

export const EMAIL = 'demo@example.com';

export const SETTINGS: SignInSettings = {
  publicUrl: 'https://binventory.example.com',
  issuer: 'https://idp.example.com',
  clientId: 'binventory',
  clientSecret: 'test-secret',
  allowedEmails: new Set([EMAIL]),
};

export function startApp() {
  const directory = mkdtempSync(join(tmpdir(), 'binventory-'));
  const db = openSqlite(join(directory, 'binventory.db'), 'migrations');
  const files = openDirectory(directory);
  const metrics = createMetrics(db, 'abc1234');
  const open = (options: Partial<AppOptions> = {}) =>
    createApp({ db, files, metrics, site: 'test/site', signIn: SETTINGS, ...options });
  const app = open();
  const cookie = sessionCookie(createSession(db, EMAIL));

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
    directory,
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
    close: () => {
      db.close();
      rmSync(directory, { recursive: true });
    },
  };
}

export type TestApp = ReturnType<typeof startApp>;
export const names = (nodes: { name: string }[]) => nodes.map((node) => node.name);
