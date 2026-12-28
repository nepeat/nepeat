import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDirectory } from '../src/server/directory.js';
import { startHousehold } from '../src/server/households.js';
import { drawingFont } from '../src/server/label-canvas.js';
import { removeLabelFont, saveLabelFont } from '../src/server/label-font.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import type { FileStore } from '../src/server/storage.js';
import { ask, newLogin } from './crossing-data.js';
import { SERVER, startApp, type TestApp } from './helpers.js';

const FONT = new Uint8Array(Buffer.from('wOF2 made up'));

let app: TestApp;
let store: FileStore;

beforeEach(async () => {
  app = await startApp();
  store = openDirectory(app.directory);
});
afterEach(() => app.close());

it('serves the font of the label only to people who are signed in', async () => {
  expect((await app.request('/api/print/font')).status).toBe(404);
  await saveLabelFont(store, FONT);
  const font = await app.request('/api/print/font');
  expect([font.status, font.headers.get('content-type'), font.headers.get('cache-control')]).toEqual([
    200,
    'font/woff2',
    'private, max-age=3600',
  ]);
  expect(new Uint8Array(await font.arrayBuffer())).toEqual(FONT);
  expect((await app.open().request('/api/print/font')).status).toBe(401);

  await removeLabelFont(store);
  expect((await app.request('/api/print/font')).status).toBe(404);
});

it.skipIf(!SERVER)('keeps the font with the first household', async () => {
  await saveLabelFont(store, FONT);
  const { userId, loginId } = await newLogin(app, 'River');
  const home = await startHousehold(app.db, 'Elm Street', userId);
  const cookie = sessionCookie(await createSession(app.db, loginId));
  expect((await ask(app.open(), cookie, 'GET', '/api/print/font')).status).toBe(404);
  await app.db.run("INSERT INTO members (household_id, user_id, role, joined_at) VALUES (?, 1, 'member', 1)", home);
  const from = (household: number) => app.request('/api/print/font', { headers: { 'x-binventory-household': String(household) } });
  expect((await from(home)).status).toBe(404);
  expect((await from(1)).status).toBe(200);
});

it('draws without the font when the bucket fails or never answers', async () => {
  await saveLabelFont(store, FONT);
  expect(new Uint8Array((await drawingFont(store))!)).toEqual(FONT);
  expect(await drawingFont({ ...store, get: () => Promise.reject(new Error('down')) })).toBeNull();
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    const font = drawingFont({ ...store, get: () => new Promise(() => undefined) });
    await vi.advanceTimersByTimeAsync(3000);
    expect(await font).toBeNull();
  } finally {
    vi.useRealTimers();
  }
}, 5000);

it('refuses a font of another kind', async () => {
  await expect(saveLabelFont(store, new Uint8Array(Buffer.from('OTTO made up')))).rejects.toThrow('not a WOFF2 file');
  expect((await app.request('/api/print/font')).status).toBe(404);
});
