import { afterEach, beforeEach, expect, it } from 'vitest';
import { labelOf } from '../src/shared/picture.js';
import type { Thing } from '../src/shared/types.js';
import { startApp, type TestApp } from './helpers.js';

const small = { columns: 8, height: 1 };
const wide = { columns: 2, height: 2 };
const rows = [small, small, small, small, wide, wide];
let app: TestApp;
let bin: Thing;
let drawer: Thing;
const detail = () => app.detail(bin.code);
const arrange = async (organizer: typeof rows | null, version?: string) =>
  app.send('POST', `/api/things/${bin.code}/organizer`, { organizer, version: version ?? (await detail()).splitVersion });
const put = (position: string, extra = {}) =>
  app.act(drawer.code, 'move', { to: bin.id, drawer: position, ...extra });
const undo = (moved: Thing) => app.act(moved.code, 'move/undo', { movedAt: moved.lastSeenAt });
const add = (position: string) => app.add({ type: 'bin', parent: bin.id, drawer: position, name: 'Hooks' });

beforeEach(async () => {
  app = await startApp();
  const room = await app.add({ type: 'location', name: 'Studio' });
  bin = await app.add({ type: 'bin', parent: room.id, name: 'Findings' });
  drawer = await app.add({ type: 'bin', parent: bin.id, name: 'Clasps' });
  expect((await arrange(rows)).status).toBe(204);
});
afterEach(() => app.close());

it('turns existing bins into a frame and a removable drawer without making other codes', async () => {
  const item = await app.add({ parent: drawer.id, name: 'Brass' });
  const moved = await put('B2');
  expect(moved).toMatchObject({ code: drawer.code, name: drawer.name, drawer: 'B2' });
  expect(labelOf(moved, undefined)).toMatchObject({ name: drawer.name, code: drawer.code });
  expect((await detail()).contents).toEqual([moved]);
  expect((await app.thing(item.code)).path.at(-1)).toMatchObject({ id: drawer.id, drawer: 'B2' });
  expect((await app.search('Studio, Findings, B2')).map(({ id }) => id)).toContain(drawer.id);
  expect((await app.search('B2')).map(({ id }) => id)).toContain(drawer.id);
  expect((await app.count(bin.code, [drawer.id])).confirmed).toBe(1);
  expect((await app.count(drawer.code, [item.id])).confirmed).toBe(1);
  expect((await app.thing(drawer.id)).drawer).toBe('B2');
  const [shelf, level] = await (await app.send('POST', '/api/shelves', { name: 'Pine', tiers: 1 })).json() as [Thing, Thing];
  await app.act(bin.code, 'move', { to: level.id });
  const reach = await app.detail(item.code);
  expect(reach.racks?.[0]?.shelf.id).toBe(shelf.id);
  expect(reach.racks?.[0]?.levels[0]?.things[0]?.organizer).toEqual(rows);
  expect(reach.nearbyDrawers).toMatchObject([{ id: drawer.id, drawer: 'B2' }]);
  const out = await app.act(drawer.id, 'move', { to: level.id });
  expect(out.drawer).toBeUndefined();
  expect((await undo(out)).drawer).toBe('B2');
  expect((await app.thing(item.id)).parent).toBe(drawer.id);
});

it('trades as one move, undoes either side, and rejects stale or partial trades', async () => {
  await put('B2');
  const other = await add('A4');
  const swap = () => put('A4', { swap: other.id, fromDrawer: 'B2' });
  const moved = await swap();
  expect((await app.thing(other.code)).drawer).toBe('B2');
  expect((await app.detail(drawer.id)).history[0]?.detail).toMatchObject({ fromDrawer: 'B2', toDrawer: 'A4' });
  expect((await undo(await app.thing(other.code))).drawer).toBe('A4');
  expect((await app.thing(moved.id)).drawer).toBe('B2');
  const again = await swap();
  await app.act(other.code, 'move', { to: bin.id, drawer: 'C2' });
  expect((await app.send('POST', `/api/things/${drawer.id}/move/undo`, { movedAt: again.lastSeenAt })).status).toBe(409);
  expect((await app.thing(drawer.id)).drawer).toBe('A4');
  expect((await app.move(drawer.id, bin.id, { fromDrawer: 'B2', drawer: 'D2' })).status).toBe(409);
  expect((await app.move(drawer.id, bin.id, { drawer: 'C2' })).status).toBe(409);
});

it('keeps the size outside the organizer and checks both size and vacancy on undo', async () => {
  await put('E1');
  const tiny = await add('D8');
  expect((await app.move(drawer.id, bin.id, { drawer: 'D8', swap: tiny.id })).status).toBe(409);
  const away = await app.act(drawer.id, 'move', { to: null });
  await add('E1');
  expect((await app.move(drawer.id, bin.id, { drawer: 'A1' })).status).toBe(409);
  expect((await app.send('POST', `/api/things/${drawer.id}/move/undo`, { movedAt: away.lastSeenAt })).status).toBe(409);
  expect((await app.thing(drawer.id)).parent).toBeNull();
  expect((await put('F2')).drawer).toBe('F2');
});

it('keeps loose bins and their contents on removal, resize and stale saves', async () => {
  await put('B2');
  const old = await detail();
  const gone = await add('E2');
  const item = await app.add({ parent: gone.id, name: 'Hooks' });
  expect((await arrange(null, old.splitVersion)).status).toBe(409);
  expect((await arrange([small, small])).status).toBe(204);
  expect((await app.thing(gone.id)).drawer).toBeUndefined();
  expect((await app.thing(gone.id)).parent).toBe(bin.id);
  expect((await app.thing(item.id)).parent).toBe(gone.id);
  expect((await app.thing(drawer.id)).drawer).toBe('B2');
  await arrange([small, { ...small, height: 2 }]);
  expect((await app.thing(drawer.id)).drawer).toBeUndefined();
  await arrange(null);
  expect((await detail()).thing.organizer).toBeUndefined();
  expect((await detail()).contents).toHaveLength(2);
});

it('puts drawers back after their rows were corrected, also one that was elsewhere', async () => {
  const nine = { ...small, columns: 9 };
  const item = await app.add({ parent: drawer.id, name: 'Brass' });
  await put('A1');
  const away = await add('A2');
  await app.act(away.id, 'move', { to: null });
  await arrange([nine, small]);
  expect((await app.thing(drawer.id)).drawer).toBeUndefined();
  expect((await put('A1')).drawer).toBe('A1');
  expect((await app.move(away.id, bin.id, { drawer: 'A2' })).status).toBe(409);
  await arrange([nine]);
  expect((await app.act(away.id, 'move', { to: bin.id, drawer: 'A2' })).drawer).toBe('A2');
  expect((await app.thing(item.id)).parent).toBe(drawer.id);
});

it('lets a drawer that was put at the wrong height be left loose and go where it belongs, and takes that back', async () => {
  await put('A1');
  expect((await app.move(drawer.id, bin.id, { drawer: 'E1' })).status).toBe(409);
  const loose = await app.act(drawer.id, 'move', { to: bin.id, drawer: null });
  expect((await undo(loose)).drawer).toBe('A1');
  await app.act(drawer.id, 'move', { to: bin.id, drawer: null });
  const right = await put('E1');
  expect(right.drawer).toBe('E1');
  expect((await undo(right)).drawer).toBeUndefined();
});

it('rejects bad rows, collisions, cycles, parts and positions outside the frame', async () => {
  await put('A1');
  for (const position of ['A1', 'A0', 'B9', 'F3', 'G1', 'a1']) {
    const response = await app.send('POST', '/api/things', { type: 'bin', parent: bin.id, drawer: position });
    expect([400, 409]).toContain(response.status);
  }
  expect((await app.move(bin.id, bin.id, { drawer: 'A3' })).status).toBe(409);
  expect((await app.send('POST', '/api/things', { parent: bin.id, drawer: 'A3' })).status).toBe(409);
  expect((await arrange([{ columns: 0, height: 1 }])).status).toBe(400);
  expect((await app.send('POST', `/api/things/${bin.id}/split`, { version: (await detail()).splitVersion, split: { axis: 'across', cuts: [3] } })).status).toBe(409);
  expect((await detail()).contents).toHaveLength(1);
});
