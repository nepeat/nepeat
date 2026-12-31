import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDirectory } from '../src/server/directory.js';
import { addFile } from '../src/server/files.js';
import { addOrderFile, deleteOrderFile, removeOrder } from '../src/server/orders.js';
import { deleteFile, recoverFiles } from '../src/server/pending-files.js';
import type { FileStore } from '../src/server/storage.js';
import { startApp, type TestApp } from './helpers.js';
import { JPEG } from './photos.js';

let app: TestApp;
let store: FileStore;
beforeEach(async () => {
  app = await startApp();
  store = openDirectory(app.directory);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
});

const actor = () => ({ db: app.db, userId: 1, now: Date.now() });
const photo = () => ({
  kind: 'photo' as const, name: 'lamp.jpg', contentType: 'image/jpeg', size: JPEG.length, body: new Blob([JPEG]).stream(),
});
const pending = () => app.db.all('SELECT id, operation FROM pending_files');
const later = () => recoverFiles(app.db, store, Date.now() + 25 * 60 * 60 * 1000);
const order = async () => {
  const response = await app.send('POST', '/api/orders', {
    seller: 'Sample', orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null,
    shippingAddress: null, currency: 'EUR', taxMinor: null, shippingMinor: null, totalMinor: null, fees: [],
    lines: [{ description: 'Lamp', quantity: 1, unitMinor: 500, lineMinor: null, productId: null }],
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: number }).id;
};

it('cleans up interrupted uploads, not a new upload, an attached photo or an unrelated file', async () => {
  const lamp = await app.add({ name: 'Lamp' });
  const good = await addFile(actor(), store, lamp.id, photo());
  const other = await order();
  const receipt = await addOrderFile(actor(), store, other, photo());
  await store.put('files/untracked', photo());
  const interrupted = {
    ...store,
    async put(key: string) {
      await store.put(key, photo());
      await store.put(`${key}.partial`, photo());
      throw new Error('Lost the reply');
    },
  };
  await expect(addFile(actor(), interrupted, lamp.id, photo())).rejects.toThrow('Lost the reply');
  await expect(addOrderFile(actor(), interrupted, other, photo())).rejects.toThrow('Lost the reply');
  expect(await pending()).toHaveLength(2);
  await recoverFiles(app.db, store);
  expect(await store.list('files/')).toHaveLength(7);
  await Promise.all([later(), later()]);
  expect(await pending()).toEqual([]);
  expect((await store.list('files/')).map(({ key }) => key).sort()).toEqual([`files/${good}`, `files/${receipt}`, 'files/untracked'].sort());
});

it('never deletes an attached file when the database commits and loses the reply', async () => {
  const lamp = await app.add({ name: 'Lamp' });
  const db = {
    ...app.db,
    transaction: async <T>(work: Parameters<TestApp['db']['transaction']>[0]): Promise<T> => {
      await app.db.transaction(work);
      throw new Error('Reply lost');
    },
  };
  await expect(addFile({ ...actor(), db }, store, lamp.id, photo())).rejects.toThrow('Reply lost');
  await later();
  const { files } = await app.detail(lamp.code);
  expect(files).toHaveLength(1);
  expect(await (await app.request(`/files/${files[0]!.id}`)).bytes()).toEqual(JPEG);
});

it('leaves an attached file alone whatever the list of unfinished changes says', async () => {
  const lamp = await app.add({ name: 'Lamp' });
  const other = await order();
  const attached = [await addFile(actor(), store, lamp.id, photo()), await addOrderFile(actor(), store, other, photo())];
  for (const [index, operation] of ['upload', 'remove'].entries()) {
    for (const id of attached) {
      await app.db.run(
        'INSERT INTO pending_files (id, operation, started_at) VALUES (?1, ?2, ?3) ON CONFLICT (id) DO UPDATE SET operation = ?2',
        id, operation, index,
      );
    }
    await later();
    expect((await store.list('files/')).map(({ key }) => key).sort()).toEqual(attached.map((id) => `files/${id}`).sort());
  }
  expect((await app.detail(lamp.code)).files).toHaveLength(1);
});

it('does not attach an upload after recovery has claimed it', async () => {
  const lamp = await app.add({ name: 'Lamp' });
  const paused: FileStore = {
    ...store,
    async put(key, file) {
      await store.put(key, file);
      await later();
    },
  };
  await expect(addFile(actor(), paused, lamp.id, photo())).rejects.toThrow();
  expect(await pending()).toEqual([]);
  expect((await app.detail(lamp.code)).files).toEqual([]);
  expect(await store.list('files/')).toEqual([]);
});

it('retries the object removal after deletion of an order or an item has committed', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const offline = { ...store, delete: async () => { throw new Error('Unavailable'); } };
  const lamp = await app.add({ name: 'Lamp' });
  const id = await addFile(actor(), store, lamp.id, photo());
  const bought = await order();
  await addOrderFile(actor(), store, bought, photo());
  await removeOrder(actor(), offline, bought);
  expect((await app.request(`/api/things/${lamp.id}`, { method: 'DELETE' }, app.open({ files: offline }))).status).toBe(204);
  expect(await pending()).toHaveLength(2);
  expect(await store.list('files/')).toHaveLength(2);
  await recoverFiles(app.db, store);
  const { removed_at } = (await app.db.first<{ removed_at: number }>('SELECT removed_at FROM things WHERE id = ?', lamp.id))!;
  const due = removed_at + 30 * 24 * 60 * 60 * 1000;
  await recoverFiles(app.db, store, due - 1);
  expect(await pending()).toEqual([{ id, operation: 'upload' }]);
  expect(await app.db.all("SELECT id FROM pending_files WHERE operation <> 'upload' OR started_at < ?", due - 86_400_000)).toEqual([]);
  expect(await store.list('files/')).toMatchObject([{ key: `files/${id}` }]);
  await recoverFiles(app.db, offline, due + 1);
  expect(await pending()).toEqual([{ id, operation: 'remove' }]);
  await recoverFiles(app.db, store, due + 1);
  expect(await pending()).toEqual([]);
  expect(await store.list('files/')).toEqual([]);
});

it('repairs missing attachments after an interrupted individual delete but keeps refused deletions', async () => {
  const lamp = await app.add({ name: 'Lamp' });
  const here = await addFile(actor(), store, lamp.id, photo());
  const gone = await addFile(actor(), store, lamp.id, photo());
  const bought = await order();
  const receipt = await addOrderFile(actor(), store, bought, photo());
  const faulty = {
    ...store,
    async delete(key: string) {
      if (key !== `files/${here}`) await store.delete(key);
      throw new Error('Reply lost');
    },
  };
  await expect(deleteFile(app.db, faulty, here)).rejects.toThrow('Reply lost');
  await expect(deleteFile(app.db, faulty, gone)).rejects.toThrow('Reply lost');
  await expect(deleteOrderFile(app.db, faulty, bought, receipt)).rejects.toThrow('Reply lost');
  expect(await pending()).toHaveLength(3);
  await recoverFiles(app.db, store);
  expect(await app.db.all('SELECT id FROM files')).toEqual([{ id: here }]);
  expect(await app.db.all('SELECT id FROM order_files')).toEqual([]);
  expect(await pending()).toEqual([{ id: here, operation: 'check' }]);
  await later();
  expect(await pending()).toEqual([]);
  expect(await (await app.request(`/files/${here}`)).bytes()).toEqual(JPEG);
});
