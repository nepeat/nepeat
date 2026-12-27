import { afterEach, beforeEach, expect, it } from 'vitest';
import { SEARCH_LIMIT } from '../src/shared/match.js';
import { startApp, type TestApp } from './helpers.js';
import { JPEG } from './photos.js';

let app: TestApp;
beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

const kinds = () => app.get<string[]>('/api/kinds');

it('remembers only the kinds in use and two suggestions, without adding types', async () => {
  expect(await kinds()).toEqual(['Manual', 'Paper']);
  const first = await app.add({ name: 'Harbour', oneOffKind: '  Road   map ' });
  const second = await app.add({ name: 'The hills', oneOffKind: 'road MAPS' });
  expect(second.oneOffKind).toBe('Road map');
  expect(await kinds()).toEqual(['Manual', 'Paper', 'Road map']);
  await app.send('PATCH', `/api/things/${first.code}`, { oneOffKind: null });
  expect(await kinds()).toContain('Road map');
  await app.send('DELETE', `/api/things/${second.code}`);
  expect(await kinds()).toEqual(['Manual', 'Paper']);
  expect(await app.get('/api/products')).toEqual([]);
});

it('corrects the spelling of a kind that nothing else has', async () => {
  const first = await app.add({ name: 'Harbour', oneOffKind: 'road map' });
  const respell = async (oneOffKind: string) =>
    ((await (await app.send('PATCH', `/api/things/${first.code}`, { oneOffKind })).json()) as { oneOffKind: string }).oneOffKind;
  expect(await respell('Road map')).toBe('Road map');
  await app.add({ name: 'The hills', oneOffKind: 'road maps' });
  expect(await respell('ROAD MAP')).toBe('Road map');
  expect(await respell('manuals')).toBe('Manual');
});

it('finds the kind and title together, and still moves, counts and sells an asset', async () => {
  const bin = await app.add({ type: 'bin', name: 'Library' });
  const guide = await app.add({ name: 'TI-99 setup', oneOffKind: 'MANUALS' });
  await app.add({ name: 'ZX-81 ports', oneOffKind: 'manual' });
  await app.add({ name: 'TI-99 notes', oneOffKind: 'Paper' });
  expect(guide).toMatchObject({ code: expect.stringMatching(/^itm-/), oneOffKind: 'Manual', type: 'asset', product: null, serialNumber: '' });
  expect(await app.search('manual')).toHaveLength(2);
  expect(await app.search('manual ti-99')).toEqual([guide]);
  expect(await app.scan(guide.code)).toEqual([guide]);
  expect((await app.move(guide.code, bin.id)).ok).toBe(true);
  expect((await app.detail(bin.code)).contents[0]?.oneOffKind).toBe('Manual');
  await app.count(bin.code, [guide.id]);
  expect((await app.act(guide.code, 'pick', { inUse: true })).state).toBe('in_use');
  expect((await app.act(guide.code, 'liquidate', { state: 'sold' })).oneOffKind).toBe('Manual');
});

it('round trips just the kind, preserving the same ID, numbers, purchase and files', async () => {
  const before = await app.add({ name: 'Wire guide', serialNumber: 'DEMO-1', identifiers: ['DEMO-2'], assetTag: 'LAB-A', priceCents: 200, seller: 'Studio' });
  const url = `/api/things/${before.code}`;
  expect((await app.upload(before.code, 'image/jpeg', JPEG)).status).toBe(201);
  const { version, files } = await app.detail(before.code);
  expect((await app.send('PATCH', url, { oneOffKind: 'Paper', version })).ok).toBe(true);
  expect(await app.thing(before.code)).toEqual({ ...before, oneOffKind: 'Paper' });
  expect((await app.send('PATCH', url, { name: 'Stale', version })).status).toBe(409);
  expect((await app.send('PATCH', url, { oneOffKind: null })).ok).toBe(true);
  expect(await app.detail(before.code)).toMatchObject({ thing: before, files, version });
});

it('shows a whole kind even when there are more than a page of results', async () => {
  for (let n = 0; n <= SEARCH_LIMIT; n++) await app.add({ name: `Volume ${n}`, oneOffKind: 'Manual' });
  expect(await app.search('Manual')).toHaveLength(SEARCH_LIMIT + 1);
  expect(await app.search('Volume')).toHaveLength(SEARCH_LIMIT);
});

it('requires a name and a short kind and refuses conflicts with a type or a place', async () => {
  for (const oneOffKind of [' ', 'one two three', 'x'.repeat(41)]) {
    expect((await app.send('POST', '/api/things', { name: 'Notes', oneOffKind })).status).toBe(400);
  }
  expect((await app.send('POST', '/api/things', { oneOffKind: 'Book' })).status).toBe(400);
  for (const item of [{ type: 'bin' }, { type: 'consumable' }, { product: { name: 'Recorder' } }]) {
    expect((await app.send('POST', '/api/things', { name: 'Sample', oneOffKind: 'Book', ...item })).status).toBe(409);
  }
  expect(await app.get('/api/products')).toEqual([]);
  const typed = await app.add({ product: { name: 'Recorder' } });
  expect((await app.send('PATCH', `/api/things/${typed.code}`, { oneOffKind: 'Book' })).status).toBe(409);
});
