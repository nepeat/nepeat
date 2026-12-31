import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDirectory } from '../src/server/directory.js';
import { recoverFiles } from '../src/server/pending-files.js';
import { storedBytes } from '../src/server/storage-usage.js';
import type { FileStore } from '../src/server/storage.js';
import type { ProductDetail, Thing } from '../src/shared/types.js';
import { startApp, type TestApp } from './helpers.js';
import { JPEG } from './photos.js';
import { glb, scanForm, webp, type Changes } from './scan3d.js';

let app: TestApp;
let store: FileStore;
let type: number;
let lamp: Thing;
beforeEach(async () => {
  app = await startApp();
  store = openDirectory(app.directory);
  lamp = await app.add({ type: 'asset', name: 'Lamp', product: { vendor: 'Example', name: 'Lamp', model: 'L-1', partNumbers: [] } });
  type = lamp.product!.id;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
});

const save = ({ raw, headers } = scanForm()) => app.request(`/api/products/${type}/scan`, { method: 'PUT', body: raw, headers });
const detail = () => app.get<ProductDetail>(`/api/products/${type}`);
const kept = async () => (await store.list('files/')).map(({ key }) => key.slice('files/'.length)).sort();
const pending = () => app.db.all('SELECT id FROM pending_files');
const premium = (on: number) => app.db.run('UPDATE households SET premium = ? WHERE id = 1', on);
const later = () => recoverFiles(app.db, store, Date.now() + 25 * 60 * 60 * 1000);

it('shows the scan of a type on the type and on each thing of it', async () => {
  expect((await detail()).scan).toBeUndefined();
  const scan = glb({ asset: { copyright: 'Moth & Kettle', extras: { author: 'Robin', license: 'CC BY 4.0', changes: 'Smaller' } } });
  const still = webp(20, 30);
  expect((await save(scanForm(scan, still))).status).toBe(204);
  const { scan: shown } = await detail();
  expect(shown).toEqual({
    id: expect.any(String), still: expect.any(String), size: [expect.closeTo(0.06), expect.closeTo(0.1), expect.closeTo(0.02)],
    credit: { author: 'Robin', license: 'CC BY 4.0', copyright: 'Moth & Kettle' },
  });
  expect((await app.detail(lamp.code)).scan).toEqual(shown);
  const other = await app.add({ type: 'asset', name: 'Chair' });
  expect((await app.detail(other.code)).scan).toBeUndefined();
  for (const [id, contentType, bytes] of [[shown!.id, 'model/gltf-binary', scan], [shown!.still, 'image/webp', still]] as const) {
    const answer = await app.request(`/files/${id}`);
    expect(answer.headers.get('content-type')).toBe(contentType);
    expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
    expect(answer.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(Buffer.from(await answer.arrayBuffer()).equals(bytes)).toBe(true);
  }
  expect(await storedBytes(app.db)).toBe(scan.length + still.length);
});

it('replaces and removes a scan together with its files', async () => {
  await save();
  const first = (await detail()).scan!;
  expect((await save()).status).toBe(409);
  expect((await save(scanForm(glb(), webp(), lamp.id.padEnd(36, '0')))).status).toBe(400);
  expect((await save(scanForm(glb(), webp(9, 9), first.id))).status).toBe(204);
  const second = (await detail()).scan!;
  expect(await kept()).toEqual([second.id, second.still].sort());
  const remove = (id: string) => app.request(`/api/products/${type}/scan/${id}`, { method: 'DELETE' });
  expect((await remove(first.id)).status).toBe(404);
  expect((await remove(second.id)).status).toBe(204);
  expect((await detail()).scan).toBeUndefined();
  expect(await kept()).toEqual([]);
  expect(await pending()).toEqual([]);
});

it('saves a repeated request once', async () => {
  const form = scanForm();
  expect((await save(form)).status).toBe(204);
  const { scan } = await detail();
  expect((await save(form)).status).toBe(204);
  expect((await detail()).scan).toEqual(scan);
  expect(await kept()).toEqual([scan!.id, scan!.still].sort());
  expect(await pending()).toEqual([]);
});

it('takes the files along when the type is deleted', async () => {
  await save();
  await app.send('PATCH', `/api/things/${lamp.id}`, { product: null });
  expect((await app.send('DELETE', `/api/products/${type}`)).status).toBe(204);
  expect(await kept()).toEqual([]);
  expect(await app.db.all('SELECT * FROM product_scans')).toEqual([]);
});

it('does not delete the scan files again after a lost type deletion reply', async () => {
  await save();
  await app.send('PATCH', `/api/things/${lamp.id}`, { product: null });
  const { version } = await detail();
  const site = app.open({ files: store });
  const dropped = vi.spyOn(store, 'delete');
  const headers = { 'idempotency-key': crypto.randomUUID() };
  const remove = (expected = version) => app.request(`/api/products/${type}?version=${expected}`, { method: 'DELETE', headers }, site);
  expect((await remove()).status).toBe(204);
  expect((await remove()).status).toBe(204);
  expect((await remove('different')).status).toBe(409);
  expect(dropped).toHaveBeenCalledTimes(2);
  expect(await kept()).toEqual([]);
});

it('keeps a scan added or replaced while the type was open for deletion', async () => {
  await app.send('PATCH', `/api/things/${lamp.id}`, { product: null });
  const remove = ({ version }: ProductDetail) => app.send('DELETE', `/api/products/${type}?version=${version}`);
  const empty = await detail();
  expect((await save()).status).toBe(204);
  expect((await remove(empty)).status).toBe(409);
  const first = await detail();
  expect((await save(scanForm(glb(), webp(9, 9), first.scan!.id))).status).toBe(204);
  expect((await remove(first)).status).toBe(409);
  const current = await detail();
  expect(await kept()).toEqual([current.scan!.id, current.scan!.still].sort());
  expect((await remove(current)).status).toBe(204);
  expect(await kept()).toEqual([]);
});

it('is only added with premium, and stays and can be removed without', async () => {
  expect((await detail()).canAddScan).toBe(true);
  await save();
  await premium(0);
  const { scan, canAddScan } = await detail();
  expect(canAddScan).toBeUndefined();
  expect((await app.request(`/files/${scan!.id}`)).status).toBe(200);
  expect((await save(scanForm(glb(), webp(), scan!.id))).status).toBe(403);
  expect((await app.request(`/api/products/${type}/scan/${scan!.id}`, { method: 'DELETE' })).status).toBe(204);
  expect((await save()).status).toBe(403);
  expect(await kept()).toEqual([]);
});

it('is never cleaned up as an unknown file', async () => {
  await save();
  const { scan } = await detail();
  for (const [index, operation] of ['upload', 'remove'].entries()) {
    for (const id of [scan!.id, scan!.still]) {
      await app.db.run(
        'INSERT INTO pending_files (id, operation, started_at) VALUES (?1, ?2, ?3) ON CONFLICT (id) DO UPDATE SET operation = ?2', id, operation, index,
      );
    }
    await later();
    expect(await kept()).toEqual([scan!.id, scan!.still].sort());
  }
  expect((await app.request(`/api/files/${scan!.id}`, { method: 'DELETE' })).status).toBe(404);
});

const refused: [string, Changes | Buffer][] = [
  ['a photo', Buffer.from(JPEG)],
  ['a file that ends early', glb().subarray(0, -4)],
  ['a file with something after it', Buffer.concat([glb(), Buffer.alloc(4)])],
  ['a texture from an address', { edit: (json) => { json.images[0] = { uri: 'https://example.com/a.webp' }; } }],
  ['a buffer from an address', { edit: (json) => { json.buffers[0].uri = 'https://example.com/a.bin'; } }],
  ['a note', { edit: (json) => { json.nodes[0].extras = { place: 'Kitchen' }; } }],
  ['a name', { edit: (json) => { json.nodes[0].name = 'Kitchen'; } }],
  ['a place in the asset', { asset: { extras: { place: 'Kitchen' } } }],
  ['another extension', { edit: (json) => { json.extensionsUsed.push('KHR_draco_mesh_compression'); } }],
  ['a part outside the file', { edit: (json) => { json.bufferViews[0].byteLength = 1e6; } }],
  ['more points than there are', { edit: (json) => { json.accessors[0].count = 300; } }],
  ['too many triangles', { edit: (json) => { json.scenes[0].nodes = []; json.nodes = []; for (let at = 0; at < 1001; at++) { json.nodes.push({ mesh: 0 }); json.scenes[0].nodes.push(at); } } }],
  ['a large texture', { texture: webp(2049, 4) }],
  ['a texture that is no WebP', { texture: Buffer.from(JPEG) }],
  ['no triangles', { edit: (json) => { json.scenes[0].nodes = []; } }],
  ['a height of 100 m', { edit: (json) => { json.nodes[0].scale = [1000, 1000, 1000]; } }],
  ['no height', { edit: (json) => { json.nodes[0].scale = [1, 0, 1]; } }],
];
it.each(refused)('refuses %s', async (_, wrong) => {
  const answer = await save(scanForm(Buffer.isBuffer(wrong) ? wrong : glb(wrong)));
  expect(answer.status).toBe(415);
  expect(await kept()).toEqual([]);
  expect((await detail()).scan).toBeUndefined();
});

it.each([['a photo', Buffer.from(JPEG)], ['a large picture', webp(1025, 10)]])('refuses %s as the still picture', async (_, still) => {
  expect((await save(scanForm(glb(), still))).status).toBe(415);
  expect(await kept()).toEqual([]);
});

it('opens the security policy for the app and not for the page before signing in', async () => {
  const accept = { accept: 'text/html' };
  const policy = (answer: Response) => answer.headers.get('content-security-policy')!;
  expect(policy(await app.request('/', { headers: accept }))).toMatch(/; connect-src 'self' blob:$/);
  expect(policy(await app.open().request('/', { headers: accept }))).not.toContain('connect-src');
});
