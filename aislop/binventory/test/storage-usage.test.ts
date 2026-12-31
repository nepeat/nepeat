import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { offerUpload } from '../src/server/assistant-uploads.js';
import { readAssistant } from '../src/server/assistants.js';
import { openDirectory } from '../src/server/directory.js';
import { inHousehold, startHousehold } from '../src/server/households.js';
import { recoverFiles } from '../src/server/pending-files.js';
import { storedBytes } from '../src/server/storage-usage.js';
import { ask, fill, newLogin, png, type Home, type Site } from './crossing-data.js';
import { SERVER, SETTINGS, startApp, type TestApp } from './helpers.js';
import { JPEG, withMetadata } from './photos.js';
import { glb, scanForm, webp } from './scan3d.js';

const limit = 2_000_000_000;
let app: TestApp;
beforeAll(async () => {
  app = await startApp();
});
afterAll(() => app.close());

it('counts only stored bytes and leaves the first household unlimited', async () => {
  expect(await storedBytes(app.db)).toBe(0);
  const { id } = await app.add({ name: 'Lamp' });
  expect((await app.upload(id, 'image/jpeg', JPEG)).status).toBe(201);
  await app.db.run('UPDATE files SET size = ?', limit);
  expect((await app.upload(id, 'image/jpeg', withMetadata(JPEG))).status).toBe(201);
  expect(await storedBytes(app.db)).toBe(limit + JPEG.length);
  expect((await app.send('DELETE', `/api/things/${id}`)).status).toBe(204);
  expect(await storedBytes(app.db)).toBe(limit + JPEG.length);
  await recoverFiles(app.db, openDirectory(app.directory), Date.now() + 31 * 86_400_000);
  expect(await storedBytes(app.db)).toBe(0);
});

describe.skipIf(!SERVER)('Storage in a second PostgreSQL household', () => {
  let home: Home;
  let site: Site;
  const photo = withMetadata(JPEG);
  const upload = (path: string) => ask(site, home.cookie, 'POST', path, undefined, {
    raw: photo, headers: { 'content-type': 'image/jpeg', 'content-length': String(photo.length) },
  });
  beforeEach(async () => {
    site = app.open();
    const { userId, loginId } = await newLogin(app, randomUUID());
    const second = await startHousehold(app.db, 'Elm Street', userId);
    home = await fill(app, site, `ORCHARD${second}`, second, userId, loginId);
    await inHousehold(second, async () => {
      await app.db.run('UPDATE files SET size = ?', limit - 400);
      await app.db.run('UPDATE product_scans SET scan_size = 70, still_size = 30');
      // One on the order, and one of an invoice that waits.
      await app.db.run('UPDATE order_files SET size = 100');
      await app.db.run('UPDATE place_hints SET size = 100 WHERE photo_id IS NOT NULL');
      expect(await storedBytes(app.db)).toBe(limit);
    });
    expect(await storedBytes(app.db)).toBe(0);
  });

  it('shares the last bytes between concurrent uploads, then frees them on deletion', async () => {
    const path = `/api/things/${home.manual}/files?kind=receipt`;
    await inHousehold(home.household, async () => {
      await app.db.run('UPDATE files SET size = size - ?', JPEG.length);
      const results = await Promise.all([upload(path), upload(`/api/orders/${home.order}/files`)]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 413]);
      expect(await storedBytes(app.db)).toBe(limit);
      expect(await app.db.all('SELECT * FROM pending_files')).toEqual([]);
      expect((await ask(site, home.cookie, 'DELETE', `/api/files/${home.file}`)).status).toBe(204);
      expect((await upload(path)).status).toBe(201);
    });
  });

  it('keeps deleted item attachments in the household limit until cleanup', async () => {
    await inHousehold(home.household, async () => {
      const path = `/api/things/${home.manual}/files?kind=photo`;
      expect((await ask(site, home.cookie, 'DELETE', `/api/things/${home.asset}`)).status).toBe(204);
      expect(await storedBytes(app.db)).toBe(limit);
      expect((await upload(path)).status).toBe(413);
      await recoverFiles(app.db, openDirectory(app.directory), Date.now() + 31 * 86_400_000);
      expect((await upload(path)).status).toBe(201);
    });
  });

  it('recognizes a repeated scan save after it used the last bytes', async () => {
    const path = `/api/products/${home.product}/scan`;
    const scan = glb();
    const still = webp();
    const form = scanForm(scan, still);
    const save = () => ask(site, home.cookie, 'PUT', path, undefined, form);
    await app.db.run('UPDATE households SET premium = 1 WHERE id = ?', home.household);
    expect((await ask(site, home.cookie, 'DELETE', `${path}/${home.scan}`)).status).toBe(204);
    await inHousehold(home.household, async () => {
      await app.db.run('UPDATE files SET size = size + 100 - ?', scan.length + still.length);
      expect((await save()).status).toBe(204);
      expect(await storedBytes(app.db)).toBe(limit);
      expect((await save()).status).toBe(204);
      expect(await storedBytes(app.db)).toBe(limit);
    });
  });

  it('refuses hint photos but still saves notes and scans codes', async () => {
    const form = new FormData();
    form.set('input', JSON.stringify({ note: 'Top shelf', empty: false, at: Date.now(), base: null, keepPhoto: false, remove: false }));
    form.set('photo', new File([photo], 'shelf.jpg', { type: 'image/jpeg' }));
    const save = () => ask(site, home.cookie, 'POST', `/api/things/${home.place}/hint`, undefined, {
      raw: form, headers: { 'idempotency-key': randomUUID() },
    });
    const refused = await save();
    expect(refused.status).toBe(413);
    expect(await refused.json()).toEqual({ error: expect.stringContaining('2 GB') });
    form.delete('photo');
    expect((await save()).status).toBe(204);
    const scan = await ask(site, home.cookie, 'GET', `/api/scan?code=${home.assetCode}`);
    expect(await scan.json()).toContainEqual(expect.objectContaining({ id: home.asset }));
  });

  it('reserves unclaimed assistant photos until cleanup without reporting them as stored', async () => {
    const { db } = app;
    await inHousehold(home.household, async () => {
      const assistant = await readAssistant(db, home.assistant, SETTINGS);
      const actor = { db, userId: home.userId, now: Date.now() };
      const { put, headers } = await offerUpload(actor, assistant!, SETTINGS.publicUrl);
      const send = () => site.request(put, {
        method: 'PUT', headers: { ...headers, 'content-type': 'image/png', 'content-length': String(png.length) }, body: png,
      });
      expect((await send()).status).toBe(413);
      await db.run('UPDATE files SET size = size - 10000');
      expect((await send()).status).toBe(204);
      const pending = await db.first<{ size: number }>('SELECT size FROM pending_files');
      expect(pending!.size).toBeGreaterThan(0);
      await db.run('UPDATE files SET size = size + 10000 - ?', pending!.size);
      expect(await storedBytes(db)).toBe(limit - pending!.size);
      const path = `/api/things/${home.asset}/files?kind=photo`;
      expect((await upload(path)).status).toBe(413);
      await recoverFiles(db, openDirectory(app.directory), Date.now() + 25 * 60 * 60 * 1000);
      expect((await upload(path)).status).toBe(201);
    });
  });
});
