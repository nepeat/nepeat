import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDirectory } from '../src/server/directory.js';
import { listFiles } from '../src/server/files.js';
import { startApp, type TestApp } from './helpers.js';
import { JPEG } from './photos.js';

let app: TestApp;
beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

it('discards an upload if the item was removed while the photo was being stored', async () => {
  const { code } = await app.add({ name: 'Lamp' });
  const files = openDirectory(app.directory);
  const target = app.open({
    files: {
      ...files,
      async put(key, file) {
        await files.put(key, file);
        expect((await app.send('DELETE', `/api/things/${code}`)).status).toBe(204);
      },
    },
  });
  const headers = { 'content-type': 'image/jpeg', 'content-length': String(JPEG.length) };
  const response = await app.request(`/api/things/${code}/files?kind=photo`, { method: 'POST', headers, body: JPEG }, target);
  expect(response.status).toBe(404);
  expect(await listFiles(app.db, code)).toEqual([]);
  expect(await files.list('files/')).toEqual([]);
});

it('does not cache personal files after the session ends', async () => {
  const { code } = await app.add({ name: 'Lamp' });
  const { id } = (await (await app.upload(code, 'image/jpeg', JPEG)).json()) as { id: string };
  const response = await app.request(`/files/${id}`);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.bytes()).toEqual(JPEG);
});

it('keeps the file and the item together when deletion rolls back', async () => {
  const { code } = await app.add({ name: 'Lamp' });
  const { id } = (await (await app.upload(code, 'image/jpeg', JPEG)).json()) as { id: string };
  const interrupted = app.open({
    db: {
      ...app.db,
      transaction: (work) => app.db.transaction(async (db) => {
        await work(db);
        throw new Error('Private database error');
      }),
    },
  });
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect((await app.request(`/api/things/${code}`, { method: 'DELETE' }, interrupted)).status).toBe(500);
    expect(log.mock.calls.flat().map(String).join(' ')).not.toContain('Private database error');
    expect((await app.detail(code)).files).toMatchObject([{ id }]);
    expect(await (await app.request(`/files/${id}`)).bytes()).toEqual(JPEG);
  } finally {
    log.mockRestore();
  }
});
