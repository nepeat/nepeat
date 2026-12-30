import { afterEach, beforeEach, expect, it } from 'vitest';
import { propose } from '../src/server/suggestions.js';
import { DEFAULT_GRID } from '../src/shared/cases.js';
import type { Suggestion } from '../src/shared/suggestions.js';
import type { Thing } from '../src/shared/types.js';
import { save, startAssistant, type Assistant } from './assistant.js';
import type { TestApp } from './helpers.js';
import { JPEG } from './photos.js';

let app: TestApp;
let assistant: Assistant;
let connect: (access?: string) => Promise<Assistant>;
let close: () => Promise<void>;
let bin: Thing;
let room: Thing;
beforeEach(async () => {
  ({ app, assistant, connect, close } = await startAssistant());
  bin = await app.add({ name: 'Box', type: 'bin' });
  room = await app.add({ name: 'Workshop', type: 'location' });
});
afterEach(() => close());

it('moves an asset and all of a supply on Apply, then restores drawer, compartment and in-use state on Undo', async () => {
  const organizer = await app.add({ type: 'bin', name: 'Parts', organizer: [{ columns: 4, height: 1 }] });
  const drawer = await app.add({ type: 'bin', name: 'Plugs', parent: organizer.id, drawer: 'A1' });
  const spare = await app.add({ type: 'bin', name: 'Sockets', parent: organizer.id, drawer: 'A2' });
  const box = await app.add({ type: 'bin', name: 'Case', grid: DEFAULT_GRID });
  const split = await app.add({ type: 'bin', name: 'Split', split: { axis: 'across', cuts: [3] } });
  const slot = (await app.detail(split.id)).contents[0]!;
  const adapter = await app.add({ name: 'Adapter', parent: drawer.id });
  const fuses = await app.add({ type: 'consumable', name: 'Fuses', quantity: 8, parent: box.id, compartment: 'B4' });
  const meter = await app.act((await app.add({ name: 'Meter' })).id, 'pick', { inUse: true });
  const items = [
    { code: adapter.code, to: slot.code, reason: 'Slot marking' },
    { code: fuses.code, to: drawer.code, reason: 'Drawer label' },
    { code: meter.code, to: box.code, reason: 'Case label' },
    { code: spare.code, to: room.code, reason: 'Workshop inventory' },
  ];
  expect(await assistant('suggest', { items })).toMatchObject({ results: items.map(() => ({ status: 'left' })) });
  const rows = await app.get<Suggestion[]>('/api/suggestions');
  const key = crypto.randomUUID();
  const apply = (undo?: string) => app.request('/api/suggestions', {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': undo ? crypto.randomUUID() : key },
    body: JSON.stringify({ action: 'apply', items: rows.map(({ id, version }) => ({ id, version })), undo }),
  });
  expect((await apply()).status).toBe(204);
  expect((await app.thing(adapter.id)).parent).toBe(slot.id);
  expect(await app.thing(fuses.id)).toMatchObject({ parent: drawer.id, quantity: 8 });
  expect((await app.thing(fuses.id)).compartment).toBeUndefined();
  expect(await app.thing(meter.id)).toMatchObject({ parent: box.id, state: 'stored' });
  expect((await app.thing(meter.id)).compartment).toBeUndefined();
  expect((await app.thing(spare.id)).parent).toBe(room.id);
  expect(await app.get('/api/suggestions')).toEqual([]);
  expect((await apply(key)).status).toBe(204);
  for (const item of [adapter, fuses, meter, spare]) expect(await app.thing(item.id)).toEqual(item);
  expect(await app.get('/api/suggestions')).toHaveLength(items.length);
});

it('reports the same refusal as a manual item move', async () => {
  const adapter = await app.add({ name: 'Adapter', parent: bin.id });
  const stock = await app.add({ name: 'Fuses', type: 'consumable', quantity: 3 });
  const { error } = await (await app.move(adapter.id, stock.id)).json() as { error: string };
  expect(await assistant('suggest', { items: [{ code: adapter.code, to: stock.code, reason: 'Same kit' }] }))
    .toMatchObject({ results: [{ status: 'not possible', why: error }] });
  expect(await app.get('/api/suggestions')).toEqual([]);
});

it('leaves all four kinds at once, keeps review IDs on retry and retires only fulfilled changes', async () => {
  const item = await app.add({ name: 'Parts', parent: bin.id });
  const items = [
    { code: item.code, name: 'Brass hinges', reason: 'Package text' },
    { code: bin.code, binLook: 'ammo', binColor: 'green', reason: 'Hinged lid' },
    { code: bin.code.slice(4), to: room.code, reason: 'Shelf card' },
    { code: room.code, label: 'illegible', reason: 'Faded' },
  ];
  const left = await assistant('suggest', { items });
  expect(left).toEqual({ results: items.map(({ code }, i) => ({ code, kind: ['name', 'bin', 'place', 'label'][i], status: 'left' })) });
  const open = await assistant('suggestions');
  expect(await assistant('suggest', { items })).toEqual(left);
  expect(await assistant('suggestions')).toEqual(open);
  expect((await app.detail(item.id)).suggestions).toMatchObject([{ source: 'Workbench', reason: 'Package text', value: 'Brass hinges' }]);
  expect(await assistant('suggestions', { code: bin.code })).toMatchObject({ suggestions: [
    { code: bin.code, kind: 'bin', value: { binColor: 'green', binLook: 'ammo' } },
    { code: bin.code, kind: 'place', value: room.code, to: 'Workshop' },
  ], more: false });
  expect(await app.thing(bin.id)).toMatchObject({ parent: null, name: 'Box' });
  expect(await app.db.first('SELECT id FROM print_jobs')).toBeUndefined();
  await assistant('edit', { edits: [
    { code: item.code, patch: { name: 'Brass hinges' } }, { code: bin.code, patch: { binColor: 'green', binLook: 'ammo' } },
  ], ...save() });
  await assistant('move', { codes: [bin.code], to: room.code, ...save() });
  expect(await assistant('suggestions')).toMatchObject({ suggestions: [{ code: room.code, kind: 'label' }] });
  expect(await assistant('suggest', { items })).toMatchObject({ results: [
    { status: 'already so' }, { status: 'already so' }, { status: 'already so' }, { status: 'left' },
  ] });
});

it('lets a reader see but never leave or skip suggestions and keeps a skip quiet across sources', async () => {
  const reader = await connect('look');
  const items = [{ code: bin.code, name: 'Clips', reason: 'Contents' }];
  expect((await reader('suggest', { items })).error).toContain('Read only');
  expect(await assistant('suggestions')).toMatchObject({ suggestions: [] });
  await app.db.transaction(db => propose({ db, userId: 1, now: Date.now() }, [
    { thing: bin.id, source: 'Rack photo', kind: 'name', value: 'Clips' },
  ]));
  const { suggestions: [{ id }] } = await reader<{ suggestions: [{ id: string }] }>('suggestions');
  expect((await reader('suggest', { skip: id })).error).toContain('Read only');
  expect(await assistant('suggest', { items })).toMatchObject({ results: [{ status: 'left' }] });
  expect(await assistant('suggestions')).toMatchObject({ suggestions: [{ id, source: 'Rack photo' }] });
  expect(await assistant('suggest', { skip: id })).toEqual({ skipped: id });
  expect(await assistant('suggest', { skip: id })).toEqual({ skipped: id });
  expect(await assistant('suggest', { items })).toMatchObject({ results: [{ status: 'skipped before' }] });
  expect(await assistant('suggestions')).toMatchObject({ suggestions: [] });
  await assistant('suggest', { items: [{ ...items[0], name: 'Paper clips' }] });
  await assistant('suggest', { skip: id });
  await assistant('suggest', { items });
  expect(await assistant('suggestions')).toMatchObject({ suggestions: [{ value: 'Paper clips' }] });
});

it('reports each bad entry without displacing an open suggestion or losing valid neighbors', async () => {
  const row = { code: bin.code, reason: 'Shelf tag' };
  expect(await assistant('suggest', { items: [
    { ...row, name: 'Drivers' }, { ...row, to: bin.code }, { ...row, name: 'Box' }, { ...row, name: 'Other' },
    { ...row, binColor: 'red', code: room.code }, { ...row, label: 'wrong' }, { ...row, name: 'New', reason: ' ' },
    { ...row, name: 'New', to: room.code }, { ...row, code: 'bad', name: 'New' }, { ...row, binColor: 'blue' },
  ] })).toMatchObject({ results: [
    { status: 'left' }, { status: 'not possible', why: expect.stringContaining('itself') }, { status: 'already so' },
    { status: 'not possible', why: 'Another suggestion is open' }, { status: 'not possible', why: 'Not a bin' },
    ...Array(4).fill({ status: 'not possible', why: expect.any(String) }), { status: 'left' },
  ] });
  expect((await app.detail(bin.id)).suggestions).toEqual(expect.arrayContaining([
    expect.objectContaining({ value: 'Drivers' }), expect.objectContaining({ value: { binColor: 'blue' } }),
  ]));
});

it('can point at a photo already attached to this thing, never a different one', async () => {
  await app.upload(bin.id, 'image/jpeg', JPEG);
  const [file] = (await app.detail(bin.id)).files;
  const row = { photo: file!.name, reason: 'Worn sticker', label: 'illegible' };
  expect(await assistant('suggest', { items: [{ ...row, code: room.code }, { ...row, code: bin.code }] })).toMatchObject({
    results: [{ status: 'not possible' }, { status: 'left' }],
  });
  expect((await app.detail(bin.id)).suggestions).toMatchObject([{ picture: { photo: file!.id } }]);
  await app.send('DELETE', `/api/files/${file!.id}`);
  expect(await assistant('suggestions')).toMatchObject({ suggestions: [] });
  expect(await assistant('suggest', { items: [{ code: bin.code, reason: 'Old sticker', label: 'design' }] }))
    .toMatchObject({ results: [{ status: 'left' }] });
});

it('can suggest another place after the old destination disappears, without letting a stale skip mute it', async () => {
  const row = { code: bin.code, reason: 'Shelf card' };
  const leave = (to: string) => assistant('suggest', { items: [{ ...row, to }] });
  await leave(room.code);
  const { suggestions: [{ id }] } = await assistant<{ suggestions: [{ id: string }] }>('suggestions');
  expect((await app.send('DELETE', `/api/things/${room.id}`)).status).toBe(204);
  const other = await app.add({ name: 'Garage', type: 'location' });
  expect(await leave(other.code)).toMatchObject({ results: [{ status: 'left' }] });
  expect((await assistant('suggest', { skip: id })).error).toContain('changed');
  expect(await assistant('suggestions')).toMatchObject({ suggestions: [{ value: other.code }] });
});
