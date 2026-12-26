import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { keepAssets } from '../src/server/assets.js';
import { openDirectory } from '../src/server/directory.js';
import type { FileStore } from '../src/server/storage.js';
import { startApp, type TestApp } from './helpers.js';

let app: TestApp;
let store: FileStore;
let sites: string;

beforeEach(async () => {
  app = await startApp();
  store = openDirectory(app.directory);
  sites = mkdtempSync(join(tmpdir(), 'binventory-sites-'));
});
afterEach(async () => {
  await app.close();
  rmSync(sites, { recursive: true });
});

function version(name: string, files: Record<string, string>) {
  mkdirSync(join(sites, name, 'assets'), { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(sites, name, 'assets', file), text);
  return join(sites, name);
}
const statusOf = async (file: string) => (await app.request(`/assets/${file}`)).status;

it('serves the files of another version, only to people who are signed in', async () => {
  await keepAssets(store, version('old', { 'editor-1a_B-.js': 'old editor', 'reader-1.wasm': 'old reader' }));
  const editor = await app.request('/assets/editor-1a_B-.js');
  expect(await editor.text()).toBe('old editor');
  expect(Object.fromEntries(editor.headers)).toMatchObject({
    'content-type': 'text/javascript; charset=utf-8',
    'content-length': '10',
    'cache-control': 'private, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
  });
  expect((await app.request('/assets/reader-1.wasm')).headers.get('content-type')).toBe('application/wasm');
  expect((await app.open().request('/assets/editor-1a_B-.js')).status).toBe(401);
});

it('serves nothing else from the file store', async () => {
  await store.put('fonts/label.woff2', { body: new Blob(['private']).stream(), size: 7 });
  await keepAssets(store, version('old', { 'editor-1.js': 'old' }));
  for (const file of ['editor-2.js', '..%2Ffonts%2Flabel.woff2', '..%2F', '']) {
    const response = await app.request(`/assets/${file}`, { headers: { accept: '*/*' } });
    expect([file, response.status, response.headers.get('cache-control')]).toEqual([file, 404, 'no-store']);
  }
});

it('deletes the files of a version two weeks after it last ran', async () => {
  const old = version('old', { 'editor-1.js': 'old', 'font.woff2': 'font' });
  const current = version('current', { 'editor-2.js': 'new', 'font.woff2': 'font' });
  const saved = (key: string, daysAgo: number) => {
    const time = Date.now() / 1000 - daysAgo * 24 * 60 * 60;
    utimesSync(join(app.directory, key), time, time);
  };
  const statuses = () => Promise.all(['editor-1.js', 'font.woff2', 'editor-2.js'].map(statusOf));
  await store.put('files/photo', { body: new Blob(['photo']).stream(), size: 5 });
  saved('files/photo', 100);

  await keepAssets(store, old);
  saved('assets/editor-1.js', 13);
  saved('assets/font.woff2', 13);
  await keepAssets(store, current);
  expect(await statuses()).toEqual([200, 200, 200]);

  saved('assets/editor-1.js', 15);
  await keepAssets(store, current);
  expect(await statuses()).toEqual([404, 200, 200]);
  expect(await store.get('files/photo')).not.toBeNull();
});
