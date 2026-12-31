import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { markPlaces } from '../src/server/lots.js';
import { allPlaces } from '../src/server/things.js';
import { DAY_HEADER, PAGE_HEADER } from '../src/shared/changes.js';
import { daysLeft, lastDay, lotStatus, type Lot } from '../src/shared/lots.js';
import type { HistoryEvent, Overview, RackView, Thing } from '../src/shared/types.js';
import { startApp, type TestApp } from './helpers.js';
import { JPEG } from './photos.js';

let app: TestApp;
beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

const early: Lot = { number: 'JB-07', date: '2028-02-14', kind: 'best_by', quantity: 3 };
const later: Lot = { number: 'BA-93', date: '2028-02', kind: 'use_by', quantity: 8 };
const undated: Lot = { number: '', date: '', kind: 'expires', quantity: 2 };
const day = '2028-02-21';
const food = { type: 'consumable', food: true, name: 'Jam', lots: [later, undated, early] } as const;
const add = (parent: string | null = null) => app.add({ ...food, lots: [...food.lots], parent });
const post = (url: string, body: object, key = crypto.randomUUID(), target?: ReturnType<TestApp['open']>) =>
  app.request(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'idempotency-key': key } }, target);
const local = async <T>(url: string, on = day) => (await app.request(url, { headers: { [DAY_HEADER]: on } })).json() as Promise<T>;
const history = () => app.get<HistoryEvent[]>('/api/history?disposals=1');

it('keeps printed dates through the entire last local day and counts soon from today', async () => {
  expect(lastDay('2028-02')).toBe('2028-02-29');
  expect(lastDay('2027-02')).toBe('2027-02-28');
  expect(lastDay('2027-12')).toBe('2027-12-31');
  expect(daysLeft(later, '2028-02-15')).toBe(14);
  expect(lotStatus(later, '2028-02-14')).toBeNull();
  expect(lotStatus(later, '2028-02-15')).toBe('soon');
  expect(lotStatus(later, '2028-02-29')).toBe('soon');
  expect(lotStatus(later, '2028-03-01')).toBe('past');
  expect(lotStatus(undated, day)).toBeNull();
  await add();
  expect((await local<Overview>('/api/overview', '2028-02-14')).dates).toEqual({ past: 0, soon: 1 });
  expect((await local<Overview>('/api/overview', '2028-02-15')).dates).toEqual({ past: 1, soon: 1 });
});

it('converts in place and back, preserving the tag, quantity, photos and history', async () => {
  const item = await app.add({ type: 'consumable', name: 'Apricots', barcode: 'AP-DEMO', quantity: 3 });
  expect((await app.upload(item.code, 'image/jpeg', JPEG)).status).toBe(201);
  const url = `/api/things/${item.code}`;
  const { files, version } = await app.detail(item.code);
  const key = crypto.randomUUID();
  const convert = () => app.request(url, { method: 'PATCH', body: JSON.stringify({ food: true, lots: [early], version }), headers: { 'idempotency-key': key } });
  expect((await convert()).ok).toBe(true);
  expect((await convert()).ok).toBe(true);
  const tracked = await app.detail(item.code);
  expect(tracked).toMatchObject({ files, thing: { ...item, food: true, lots: [early] } });
  expect((await app.send('PATCH', url, { lots: [later], version })).status).toBe(409);
  expect((await app.send('PATCH', url, { food: false, version: tracked.version })).ok).toBe(true);
  const ordinary = await app.detail(item.id);
  expect(ordinary.thing.lots).toEqual([early]);
  expect(ordinary.thing.food).toBeUndefined();
  expect((await app.send('PATCH', url, { lots: null, version: ordinary.version })).ok).toBe(true);
  const after = await app.detail(item.code);
  expect(after.thing).toEqual(item);
  expect(after.files).toEqual(files);
  expect(after.history.map((event) => event.type)).toEqual(['edited', 'edited', 'counted', 'edited', 'added']);
  expect(after.history[0]?.detail.changes).toEqual([{ field: 'Track lots', before: 'Yes', after: 'No' }]);
  expect(after.history[1]?.detail.changes).toEqual([{ field: 'Food', before: 'Yes', after: 'No' }]);
  expect(after.history[3]?.detail.changes).toEqual([
    { field: 'Food', before: 'No', after: 'Yes' }, { field: 'Track lots', before: 'No', after: 'Yes' },
  ]);
});

it('reads no lot rows for an empty bin even when its sibling has dated stock', async () => {
  const home = await app.add({ type: 'location', name: 'House' });
  const pantry = await app.add({ type: 'bin', name: 'Pantry', parent: home.id });
  const box = await app.add({ type: 'bin', name: 'Tea chest', parent: home.id, hideWhenEmpty: true });
  await add(pantry.id);
  const all = vi.spyOn(app.db, 'all');
  await markPlaces(app.db, [box]);
  expect(all.mock.settledResults).toMatchObject([{ value: [] }]);
  expect(box.hidden).toBe(true);
  expect(box.firstDate).toBeUndefined();
});

it('reads dates only for the requested places, including overlapping subtrees', async () => {
  const home = await app.add({ type: 'location', name: 'House' });
  const pantry = await app.add({ type: 'bin', name: 'Pantry', parent: home.id });
  const box = await app.add({ type: 'bin', name: 'Tea chest', parent: pantry.id });
  const item = await add(box.id);
  await add(home.id);
  const all = vi.spyOn(app.db, 'all');
  await markPlaces(app.db, [pantry, box]);
  expect(all.mock.settledResults).toMatchObject([{ value: [{ item: item.id }, { item: item.id }] }]);
  expect(pantry.firstDate).toEqual(early);
  expect(pantry.directDates).toBeUndefined();
  expect(box.directDates).toEqual([early, later].map(({ date }) => ({ code: item.code, date })));
});

it('carries the earliest date up the overview without repeating each item for every ancestor', async () => {
  const kitchen = await app.add({ type: 'location', name: 'Kitchen' });
  const pantry = await app.add({ type: 'bin', name: 'Pantry', parent: kitchen.id, hideWhenEmpty: true });
  const box = await app.add({ type: 'bin', name: 'Tea chest', parent: pantry.id, hideWhenEmpty: true });
  const tea = await add(box.id);
  const coffee = await app.add({ type: 'consumable', name: 'Coffee', parent: pantry.id, lots: [later] });
  const all = vi.spyOn(app.db, 'all');
  const { places } = await allPlaces(app.db);
  expect(all.mock.settledResults.at(-1)).toMatchObject({ value: [expect.anything(), expect.anything()] });
  expect(places.find(({ id }) => id === kitchen.id)?.firstDate).toEqual(early);
  expect(places.find(({ id }) => id === pantry.id)).toMatchObject({
    firstDate: early, directDates: [{ code: coffee.code, date: later.date }],
  });
  await app.act(tea.id, 'liquidate', { state: 'thrown_out' });
  const after = await local<Overview>('/api/overview');
  expect(after.hiddenBins).toMatchObject([{ id: box.id }]);
  expect(after.hiddenBins![0]!.firstDate).toBeUndefined();
  expect(after.places.find(({ id }) => id === kitchen.id)?.firstDate).toEqual(later);
});

it('finds dated lots and carries their first date through a slot, bin, shelf level and location', async () => {
  const kitchen = await app.add({ type: 'location', name: 'Kitchen' });
  const [shelf, level] = await (await app.send('POST', '/api/shelves', { name: 'Pantry', tiers: 1, parent: kitchen.id })).json() as Thing[];
  const bin = await app.add({ type: 'bin', name: 'Jams', parent: level!.id, split: { axis: 'across', cuts: [3] } });
  const slot = (await app.detail(bin.id)).contents[0]!;
  const item = await add(slot.id);
  expect(item).toMatchObject({ quantity: 13, lots: [early, later, undated], firstDate: early });
  expect(await app.search('food jb-07')).toMatchObject([{ id: item.id, firstDate: early }]);
  expect((await app.search('Jams')).find((thing) => thing.id === bin.id)?.firstDate).toEqual(early);
  for (const place of [slot, bin, level!, shelf!, kitchen]) expect((await app.thing(place.id)).firstDate).toEqual(early);
  const places = (await local<Overview>('/api/overview')).places;
  expect(places.filter((place) => place.directDates).map((place) => place.id)).toEqual([slot.id]);
  expect((await app.thing(slot.id)).directDates).toEqual([early, later].map(({ date }) => ({ code: item.code, date })));
  expect((await local<{ racks: RackView[] }>('/api/dates')).racks[0]!.levels[0]!.things[0]!.firstDate).toEqual(early);
  await app.act(item.code, 'lot', { action: 'take', lot: early, amount: 3 });
  expect((await app.thing(bin.id)).firstDate).toEqual(later);
  expect((await app.thing(slot.id)).directDates).toEqual([{ code: item.code, date: later.date }]);
  await app.act(item.code, 'liquidate', { state: 'thrown_out' });
  expect((await app.thing(kitchen.id)).firstDate).toBeUndefined();
  expect((await app.thing(slot.id)).directDates).toBeUndefined();
  expect((await local<Overview>('/api/overview')).dates).toEqual({ past: 0, soon: 0 });
  expect(await local('/api/things?list=dates')).toEqual([]);
});

it('requires a lot for every adjustment, protects the sum, and validates dates and identity', async () => {
  const item = await add();
  const url = `/api/things/${item.id}`;
  for (const [path, body] of [['pick', { take: 1 }], ['restock', { add: 1 }], ['stock', [{ by: 2, key: crypto.randomUUID() }]]] as const) {
    expect((await post(`${url}/${path}`, body)).status).toBe(409);
  }
  expect((await app.send('PATCH', url, { quantity: 42 })).status).toBe(409);
  for (const body of [{ type: 'asset' }, { type: 'asset', oneOffKind: 'Paper' }, { type: 'bin' }, { type: 'consumable', quantity: 5 }]) {
    expect((await app.send('POST', '/api/things', { ...body, lots: [early] })).status).toBe(409);
  }
  for (const date of ['2027-02-29', '2028-00', '2028-13', '11/08/26', '2028-02-01T00:00Z', '0028-02-14', '0028-02']) {
    expect((await app.send('POST', '/api/things', { ...food, lots: [{ ...early, date }] })).status).toBe(400);
  }
  expect((await app.send('POST', '/api/things', { ...food, lots: [early, early] })).status).toBe(409);
  expect((await post(`${url}/lot`, { action: 'take', lot: early, amount: 4 })).status).toBe(409);
  expect((await post(`${url}/lot`, { action: 'discard', lot: early, amount: 0 })).status).toBe(400);
  expect((await app.thing(item.id)).quantity).toBe(13);
});

it('serializes two devices, retries an additive stow once and refuses stale absolute counts', async () => {
  const item = await app.add({ type: 'consumable', name: 'Gloves', lots: [undated] });
  const url = `/api/things/${item.id}/lot`;
  const db = app.db.kind === 'postgres' ? app.connect() : app.db;
  try {
    const second = app.open({ db });
    const key = crypto.randomUUID();
    const input = { action: 'stow', amount: 3, lot: { ...early, quantity: 0 } };
    expect((await post(url, input, key, second)).ok).toBe(true);
    expect((await post(url, input, key)).ok).toBe(true);
    expect((await post(url, { ...input, amount: 4 }, key)).status).toBe(409);
    const requests = [{ action: 'count', amount: 5 }, { action: 'take', amount: 1 }];
    const responses = await Promise.all(requests.map((body, i) => post(url, { ...body, lot: early }, crypto.randomUUID(), i ? second : undefined)));
    expect(responses.map((res) => res.status).sort()).toEqual([200, 409]);
    const { history, thing } = await app.detail(item.id);
    expect(thing.quantity).toBe(responses[0]!.ok ? 7 : 4);
    expect(thing.lots![1]).toEqual(undated);
    expect(history.map((event) => event.type)).toEqual([responses[0]!.ok ? 'counted' : 'picked', 'restocked', 'added']);
    expect(history[1]!.detail.lot).toEqual(early);
  } finally {
    if (db !== app.db) await db.close();
  }
});

it('throws out part or all with a dated, located audit trail; undo and retries never duplicate stock', async () => {
  const box = await app.add({ type: 'bin', name: 'Medicine' });
  const item = await app.add({ type: 'consumable', name: 'Hand gel', parent: box.id, lots: [early] });
  const row = { id: item.id, path: [box.id], lot: early, amount: 2 };
  const key = crypto.randomUUID();
  const discard = () => post('/api/disposals', { day, entries: [row] }, key);
  const events = await (await discard()).json() as number[];
  expect(await (await discard()).json()).toEqual(events);
  expect(await history()).toMatchObject([{
    id: events[0], actor: 'demo', type: 'discarded', thing: { id: item.id }, from: { id: box.id }, at: expect.any(Number),
    detail: { lot: { ...early, quantity: 2 }, place: 'Medicine', left: 1 },
  }]);
  expect((await app.thing(item.id)).quantity).toBe(1);
  const undoKey = crypto.randomUUID();
  const undo = () => post('/api/disposals/undo', { events }, undoKey);
  expect((await undo()).status).toBe(204);
  expect((await undo()).status).toBe(204);
  expect((await post('/api/disposals/undo', { events })).status).toBe(409);
  expect((await app.thing(item.id)).quantity).toBe(3);
  expect((await history()).map((event) => event.type)).toEqual(['restored', 'discarded']);
  const older = await app.request('/api/history', { headers: { [PAGE_HEADER]: 'previous' } });
  expect(await older.json()).toMatchObject([{ type: 'added' }, { type: 'added' }]);
  await app.act(item.id, 'lot', { action: 'discard', lot: early, amount: 3 });
  expect((await app.thing(item.id)).quantity).toBe(0);
  expect(await app.get('/api/things?list=low')).toMatchObject([{ id: item.id }]);
  expect((await local<Overview>('/api/overview')).dates).toEqual({ past: 0, soon: 0 });
});

it('rejects multiple lots and stale paths, and refuses to undo over a later count', async () => {
  const place = await app.add({ type: 'location', name: 'Bathroom' });
  const box = await app.add({ type: 'bin', name: 'Drawer' });
  const first = await add(place.id);
  const second = await add(box.id);
  const a = { id: first.id, path: [place.id], lot: early, amount: 3 };
  const b = { id: second.id, path: [box.id], lot: early, amount: 3 };
  expect((await post('/api/disposals', { day, entries: [a, b] })).status).toBe(400);
  await app.move(box.id, place.id);
  expect((await post('/api/disposals', { day, entries: [b] })).status).toBe(409);
  expect((await app.thing(first.id)).quantity).toBe(13);
  expect(await history()).toEqual([]);
  const events = await (await post('/api/disposals', { day, entries: [a] })).json() as number[];
  events.push(...await (await post('/api/disposals', { day, entries: [{ ...b, path: [place.id, box.id] }] })).json() as number[]);
  expect(events).toHaveLength(2);
  await app.act(second.code, 'lot', { action: 'count', lot: { ...early, quantity: 0 }, amount: 2 });
  expect((await post('/api/disposals/undo', { events })).status).toBe(409);
  expect((await app.thing(first.id)).quantity).toBe(10);
  expect((await app.thing(second.id)).quantity).toBe(12);
});
