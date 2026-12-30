import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Quad, RackInput } from '../src/shared/rack-photo.js';
import type { Suggestion } from '../src/shared/suggestions.js';
import type { Thing } from '../src/shared/types.js';
import { startApp, type TestApp } from './helpers.js';
import { JPEG } from './photos.js';

let app: TestApp;
let rack: Thing, top: Thing, bottom: Thing, red: Thing, blue: Thing, green: Thing;
beforeEach(async () => {
  app = await startApp();
  const response = await app.send('POST', '/api/shelves', { name: 'Studio', tiers: 2 });
  [rack, top, bottom] = await response.json() as [Thing, Thing, Thing];
  red = await app.add({ type: 'bin', name: 'Red', parent: top.id });
  blue = await app.add({ type: 'bin', name: 'Blue', parent: bottom.id });
  green = await app.add({ type: 'bin', name: 'Green', parent: bottom.id });
});
afterEach(() => app.close());

const box: Quad = [[0, 0], [0.5, 0], [0.5, 0.5], [0, 0.5]];
const bin = (thing: Thing, level = top, left = 0) => ({
  id: thing.id, level: level.id, from: thing.parent, lastSeenAt: thing.lastSeenAt, box, left, width: 0.5, label: box,
});
const path = () => `/api/things/${rack.code}/rack-photo`;
const save = (bins: RackInput['bins'], base: string | null = null, key: string = randomUUID()) => {
  const body = new FormData();
  body.set('input', JSON.stringify({ bins, anchors: [{ id: top.id, label: box }], base }));
  body.set('photo', new File([JPEG], 'rack.jpg', { type: 'image/jpeg' }));
  return app.request(path(), { method: 'POST', headers: { 'Idempotency-Key': key }, body });
};
const undo = (photo: string) => app.send('POST', `${path()}/undo`, { photo });
const view = async () => (await app.detail(rack.id)).racks![0]!;
const spot = async (thing: Thing) => (await view()).levels.flatMap(({ things }) => things).find(({ id }) => id === thing.id)?.spot;

it('offers deferred moves, strong colour readings and hard labels without applying or reviving a skip', async () => {
  const pending = { ...bin(blue), code: blue.code, later: true, color: 'blue', labelIssue: 'illegible' } as const;
  const { photo } = await (await save([pending, bin(green)])).json() as { photo: string };
  const suggestions = () => app.get<Suggestion[]>('/api/suggestions');
  const rows = await suggestions();
  expect(rows.map(s => [s.kind, s.value])).toEqual([['bin', { binColor: 'blue' }], ['label', 'illegible'], ['place', top.id]]);
  for (const row of rows) expect(row).toMatchObject({ thing: blue.id, source: 'Rack photo', picture: { photo, box } });
  expect(await app.thing(blue.id)).toEqual(blue);
  expect(await spot(blue)).toBeUndefined();
  expect((await app.thing(green.id)).parent).toBe(top.id);
  const { id, version } = rows[0]!;
  const skip = await app.request('/api/suggestions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ action: 'skip', items: [{ id, version }] }),
  });
  expect(skip.ok).toBe(true);
  const newer = await (await save([pending], photo)).json() as { photo: string };
  expect((await suggestions()).map(s => s.kind)).toEqual(['label', 'place']);
  expect((await undo(newer.photo)).ok).toBe(true);
  expect(await suggestions()).toEqual([]);
});

it('still rejects deferred rack moves for individual items', async () => {
  const adapter = await app.add({ name: 'Adapter', parent: bottom.id });
  expect((await save([{ ...bin(adapter), later: true }])).status).toBe(409);
  expect(await app.get('/api/suggestions')).toEqual([]);
});

it('offers a replacement for a legacy code but not a different label on the same bin', async () => {
  const old = await app.addOld('BIN-025', 'Timers', { parent_id: top.id });
  await save([{ ...bin(old), code: old.oldCode!, labelIssue: 'code' }, { ...bin(red), code: blue.code, labelIssue: 'design' }]);
  expect(await app.get('/api/suggestions')).toMatchObject([{ thing: old.id, kind: 'label', value: 'code' }]);
});

it('adjusts, adds and removes outlines without moving or counting, and rejects stale or cross-level changes', async () => {
  await save([bin(red), bin(blue, bottom)]);
  const { photo, revision } = (await view()).photos![0]!;
  const adjust = (boxes: unknown[]) => app.send('POST', `${path()}/adjust`, { photo, revision, boxes });
  const position = { id: red.id, level: top.id, box, left: .3, width: .2 };
  expect((await adjust([{ ...position, level: bottom.id }])).status).toBe(409);
  expect((await adjust([position, { ...position, id: green.id, level: bottom.id }])).status).toBe(204);
  expect((await adjust([])).status).toBe(409);
  expect(await spot(red)).toMatchObject({ left: .3 });
  expect(await spot(green)).toMatchObject({ level: bottom.id });
  expect(await spot(blue)).toBeUndefined();
  for (const thing of [red, blue, green]) expect(await app.thing(thing.id)).toEqual(thing);
});

it('adds overlapping views, moves only the reviewed bins, and undoes the whole last photo', async () => {
  const first = await (await save([bin(red)])).json() as { photo: string };
  expect(await app.thing(red.id)).toEqual(red);
  const key = randomUUID();
  const again = () => save([bin(red, top, 0.5), bin(blue)], first.photo, key);
  const second = await (await again()).json() as { photo: string };
  expect(second.photo).toBeTruthy();
  expect(await (await again()).json()).toEqual(second);
  expect((await view()).photos).toHaveLength(2);
  expect(await spot(red)).toMatchObject({ left: 0.5, photo: second.photo });
  expect(await spot(blue)).toMatchObject({ level: top.id });
  expect((await app.detail(blue.id)).history.map(({ type }) => type)).toEqual(['moved', 'added']);
  expect(await app.thing(green.id)).toEqual(green);
  expect(await spot(green)).toBeUndefined();
  expect((await undo(first.photo)).status).toBe(409);
  expect((await undo(second.photo)).status).toBe(204);
  expect(await app.thing(blue.id)).toEqual(blue);
  expect(await spot(red)).toMatchObject({ left: 0, photo: first.photo });
  expect((await app.request(`/files/${second.photo}`)).status).toBe(404);
});

it('keeps unread places across two photos, but not after a round trip', async () => {
  const { photo } = await (await save([bin(red)])).json() as { photo: string };
  expect((await save([bin(blue, bottom)], photo)).status).toBe(200);
  expect(await spot(red)).toMatchObject({ photo });
  await app.move(red.id, bottom.id);
  await app.move(red.id, top.id);
  expect(await spot(red)).toBeUndefined();
  expect(await spot(blue)).toBeDefined();
});

it('keeps the hidden outline on a corrected photo if a newer view is undone', async () => {
  await save([bin(red), bin(blue, bottom)]);
  const { photo, revision } = (await view()).photos![0]!;
  const newer = await (await save([bin(red, top, .5)], photo)).json() as { photo: string };
  const boxes = [{ id: blue.id, level: bottom.id, box, left: .25, width: .3 }];
  expect((await app.send('POST', `${path()}/adjust`, { photo, revision, boxes })).status).toBe(204);
  expect(await spot(red)).toMatchObject({ photo: newer.photo, left: .5 });
  expect((await undo(newer.photo)).status).toBe(204);
  expect(await spot(red)).toMatchObject({ photo, left: 0 });
  expect(await spot(blue)).toMatchObject({ photo, left: .25 });
});

it('rolls back the upload and earlier moves on a stale review, and refuses partial undo', async () => {
  expect((await save([bin(blue), { ...bin(red), from: null }])).status).toBe(409);
  expect(await app.thing(blue.id)).toEqual(blue);
  expect((await app.detail(rack.id)).files).toEqual([]);
  expect(await app.db.all('SELECT id FROM pending_files ORDER BY id')).toEqual([]);
  expect((await save([bin(red), bin(red)])).status).toBe(400);
  expect((await save([bin(blue, rack)])).status).toBe(409);
  const { photo } = await (await save([bin(blue), bin(green)])).json() as { photo: string };
  expect((await save([bin(red)])).status).toBe(409);
  await app.move(blue.id, bottom.id);
  expect((await undo(photo)).status).toBe(409);
  expect((await app.thing(green.id)).parent).toBe(top.id);
  expect(await spot(green)).toMatchObject({ photo });
});
