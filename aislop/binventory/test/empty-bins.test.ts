import { afterEach, beforeEach, expect, it } from 'vitest';
import { propose } from '../src/server/suggestions.js';
import { reviewedCount } from '../src/shared/count.js';
import type { Quad } from '../src/shared/rack-photo.js';
import type { Overview, Thing } from '../src/shared/types.js';
import { startApp, type TestApp } from './helpers.js';
import { JPEG } from './photos.js';
import { labelFor, readJobs } from './printing.js';

let app: TestApp;
let rack: Thing, level: Thing, bin: Thing;
beforeEach(async () => {
  app = await startApp();
  [rack, level] = await (await app.send('POST', '/api/shelves', { name: 'Garage', tiers: 1 })).json() as [Thing, Thing];
  bin = await app.add({ type: 'bin', name: 'Overnight tote', parent: level.id, hideWhenEmpty: true, tags: ['Expedition'] });
});
afterEach(() => app.close());

const overview = () => app.get<Overview>('/api/overview');
const onShelf = async () => (await app.detail(rack.id)).racks![0]!.levels[0]!.things;
const hidden = async () => (await app.thing(bin.id)).hidden;

it('shows only by exact code, keeps the physical place, and reappears on stow and undo', async () => {
  expect(bin).toMatchObject({ hidden: true, hideWhenEmpty: true, parent: level.id });
  expect((await overview()).places.map(p => p.id)).not.toContain(bin.id);
  expect((await overview()).hiddenBins).toMatchObject([{ code: bin.code }]);
  expect((await app.detail(level.id)).contents).toEqual([]);
  expect(await onShelf()).toEqual([]);
  expect(await app.thing(rack.id)).toMatchObject({ contentCount: 0, hasHiddenContents: true });
  expect((await app.send('DELETE', `/api/things/${rack.code}`)).status).toBe(409);
  expect(await app.search('Overnight')).toEqual([]);
  expect(await app.search('Overnigt')).toEqual([]);
  expect(await app.get('/api/search?tag=Expedition')).toEqual([]);
  expect(await app.get('/api/tags')).toMatchObject([{ count: 0 }]);
  expect(await app.search(bin.code.slice(0, -1))).toEqual([]);
  expect(await app.search(bin.code)).toMatchObject([{ id: bin.id, hidden: true }]);
  expect(await app.scan(bin.code)).toMatchObject([{ id: bin.id, hidden: true }]);
  const lamp = await app.add({ type: 'bin', name: 'Headlamp case', parent: bin.id });
  expect(await onShelf()).toMatchObject([{ id: bin.id, contentCount: 1 }]);
  expect((await app.thing(level.id)).countableCount).toBe(1);
  expect((await app.move(lamp.id, level.id)).ok).toBe(true);
  expect(await hidden()).toBe(true);
  const movedAt = (await app.thing(lamp.id)).lastSeenAt;
  expect((await app.send('POST', `/api/things/${lamp.id}/move/undo`, { movedAt })).ok).toBe(true);
  expect(await app.search('Expedition')).toMatchObject([{ id: bin.id, parent: level.id, tags: ['Expedition'] }]);
});

it('looks through split and nested fixed bins but not past an ordinary empty bin', async () => {
  const inner = await app.add({ type: 'bin', name: 'Tray', parent: bin.id, portable: false, hideWhenEmpty: true, split: { axis: 'across', cuts: [3] } });
  const slot = (await app.detail(inner.id)).contents[0]!;
  expect(await hidden()).toBe(true);
  expect((await overview()).places.map(p => p.id)).not.toContain(slot.id);
  const supply = await app.add({ type: 'consumable', name: 'Washers', parent: slot.id, quantity: 2 });
  expect(await hidden()).toBeFalsy();
  const used = await app.act(supply.id, 'pick', { take: 2 });
  expect(await hidden()).toBe(true);
  await app.act(supply.id, 'stock/undo', { usedAt: used.lastSeenAt });
  expect(await hidden()).toBeFalsy();
  await app.act(supply.id, 'pick', { take: 2 });
  expect(await hidden()).toBe(true);
  await app.act(supply.id, 'restock', { add: 1 });
  expect(await hidden()).toBeFalsy();
  await app.act(supply.id, 'pick', { take: 1 });
  const tin = await app.add({ type: 'bin', name: 'Tin', parent: slot.id });
  expect(await hidden()).toBeFalsy();
  expect((await app.send('PATCH', `/api/things/${tin.code}`, { hideWhenEmpty: true })).ok).toBe(true);
  expect(await hidden()).toBe(true);
  expect((await app.send('PATCH', `/api/things/${level.code}`, { hideWhenEmpty: true })).status).toBe(409);
  expect((await app.send('POST', '/api/things', { type: 'location', name: 'Office', hideWhenEmpty: true })).status).toBe(409);
});

it('uses remaining stock and actual presence for lots, loans and disposal', async () => {
  const lot = { number: 'B', date: '2030-01-02', kind: 'best_by' as const, quantity: 2 };
  const food = await app.add({ type: 'consumable', name: 'Pears', food: true, parent: bin.id, lots: [lot] });
  await app.act(food.id, 'lot', { action: 'take', lot, amount: 2 });
  expect(await hidden()).toBe(true);
  const bag = await app.add({ type: 'consumable', name: 'Peanuts', parent: bin.id, level: 'low' });
  await app.act(bag.id, 'pick', { level: 'out' });
  expect(await hidden()).toBe(true);
  for (const state of ['sold', 'given_away', 'thrown_out']) {
    const tool = await app.add({ name: 'Clamp', parent: bin.id });
    expect(await hidden()).toBeFalsy();
    await app.act(tool.id, 'liquidate', { state, ...(state === 'sold' && { priceCents: 300 }) });
    expect(await hidden()).toBe(true);
  }
  const bolts = await app.add({ type: 'consumable', name: 'Bolts', parent: bin.id, quantity: 3 });
  const lend = async (quantity: number) => {
    const { lendVersion: version } = await app.detail(bolts.id);
    const response = await app.send('POST', `/api/loans/${bolts.code}`, { borrower: 'Pat', quantity, version });
    expect(response.ok).toBe(true);
    return (await response.json() as { id: number }).id;
  };
  const loan = await lend(2);
  expect(await hidden()).toBeFalsy();
  expect((await app.send('POST', `/api/loans/${bolts.id}/undo`, { loan })).ok).toBe(true);
  await lend(3);
  expect(await hidden()).toBe(true);
});

it('reserves the drawer and keeps an already queued label', async () => {
  const owner = await app.add({ type: 'bin', name: 'Parts', organizer: [{ columns: 2, height: 1 }] });
  const drawer = await app.add({ type: 'bin', name: 'Nuts', parent: owner.id, drawer: 'A1', hideWhenEmpty: true });
  expect(await app.detail(owner.id)).toMatchObject({ reservedDrawers: ['A1'], contents: [] });
  expect((await app.move(bin.id, owner.id, { drawer: 'A1' })).status).toBe(409);
  const supply = await app.add({ type: 'consumable', name: 'Nuts', parent: drawer.id, quantity: 1 });
  expect((await app.send('POST', '/api/print/jobs', labelFor(drawer.id))).status).toBe(201);
  await app.act(supply.id, 'pick', { take: 1 });
  expect(await readJobs(app)).toMatchObject([{ state: 'waiting', thing: { code: drawer.code } }]);
  expect(await app.detail(owner.id)).toMatchObject({ reservedDrawers: ['A1'], contents: [] });
  const sibling = await app.add({ type: 'bin', name: 'Bolts', parent: owner.id, drawer: 'A2' });
  expect(await app.detail(sibling.id)).toMatchObject({ nearbyDrawers: [{ code: sibling.code }], reservedNearby: ['A1'] });
});

it('keeps open photos and counts, pauses suggestions in either direction and never marks an empty bin missed', async () => {
  const screw = await app.add({ name: 'Screw', parent: bin.id });
  const other = await app.add({ name: 'Hook' });
  const source = 'Rack photo';
  await app.db.transaction(db => propose({ db, now: Date.now(), userId: 1 }, [
    { thing: bin.id, kind: 'name', value: 'Fasteners', source },
    { thing: other.id, kind: 'place', value: bin.id, source },
  ]));
  expect((await overview()).suggestions).toBe(2);
  const box: Quad = [[0, 0], [0.5, 0], [0.5, 0.5], [0, 0.5]];
  const body = new FormData();
  const before = await app.thing(bin.id);
  body.set('input', JSON.stringify({ bins: [{ id: bin.id, from: level.id, level: level.id, lastSeenAt: before.lastSeenAt, box, left: 0, width: 0.5 }], anchors: [{ id: level.id, label: box }], base: null }));
  body.set('photo', new File([JPEG], 'rack.jpg', { type: 'image/jpeg' }));
  const startedAt = before.lastSeenAt + 1;
  const spare = await app.add({ type: 'bin', name: 'Spare' });
  expect((await app.move(screw.id, spare.id)).ok).toBe(true);
  expect((await overview()).suggestions).toBe(0);
  expect(await app.get('/api/suggestions')).toEqual([]);
  const path = `/api/things/${rack.code}/rack-photo`;
  expect((await app.request(path, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body })).ok).toBe(true);
  const adjust = async (boxes: object[]) => {
    const { photo, revision } = (await app.detail(rack.id)).racks![0]!.photos![0]!;
    return app.send('POST', `${path}/adjust`, { photo, revision, boxes });
  };
  expect((await adjust([{ id: bin.id, level: level.id, box, left: 0.3, width: 0.2 }])).ok).toBe(true);
  expect((await adjust([])).ok).toBe(true);
  expect(await onShelf()).toEqual([]);
  const reviewed = reviewedCount({ confirmed: [before], missed: [], found: [] });
  const count = await app.send('POST', `/api/things/${level.code}/count`, { startedAt, seen: [bin.id], reviewed });
  expect(await count.json()).toMatchObject({ confirmed: 1, missed: [] });
  const current = await app.thing(bin.id);
  const missed = reviewedCount({ confirmed: [], missed: [current], found: [] });
  const untouched = await app.send('POST', `/api/things/${level.code}/count`, { startedAt: Date.now() + 1000, seen: [], reviewed: missed });
  expect(await untouched.json()).toMatchObject({ confirmed: 0, missed: [] });
  expect((await app.thing(bin.id)).sighting).toBe('seen');
  await app.move(screw.id, bin.id);
  expect(await onShelf()).toMatchObject([{ id: bin.id, spot: { left: 0.3 } }]);
  expect((await overview()).suggestions).toBe(2);
});
