import { afterEach, beforeEach, expect, it } from 'vitest';
import { finishGather, previewGather, undoGather, type GatherReceipt } from '../src/server/gather.js';
import { getThing } from '../src/server/things.js';
import { gatherAction, type GatherAction, type Gathered } from '../src/shared/gather.js';
import { tagged } from '../src/shared/names.js';
import type { Thing } from '../src/shared/types.js';
import { startApp, type TestApp } from './helpers.js';

let app: TestApp;
let bin: Thing;
let target: Thing;

beforeEach(async () => {
  app = await startApp();
  bin = await app.add({ name: 'Toolbox', type: 'bin' });
  target = await app.add({ name: 'Workroom', type: 'location' });
});
afterEach(() => app.close());

const move = (to: Thing): GatherAction => ({ kind: 'move', to: to.id });
const gathered = (thing: Thing, quantity = 1): Gathered => ({ thing, quantity });
const preview = (items: Gathered[], action: GatherAction) => previewGather(app.db, items, action);
const finish = async (items: Gathered[], action: GatherAction, version?: string) => {
  const checked = version ?? (await preview(items, action)).version;
  return app.db.transaction(async (db) => {
    const live = [];
    for (const { thing, quantity } of items) live.push(gathered(await getThing(db, thing.id), quantity));
    return finishGather({ db, userId: 1, now: Date.now() }, live, action, checked);
  });
};
const undo = (receipt: GatherReceipt) => app.db.transaction((db) =>
  undoGather({ db, userId: 1, now: Date.now() }, JSON.parse(JSON.stringify(receipt)) as GatherReceipt));

it('accepts a place ID, not a partial code or instructions to sell', () => {
  expect(gatherAction.parse(move(target))).toEqual(move(target));
  expect(gatherAction.safeParse({ kind: 'move', to: target.code }).success).toBe(false);
  expect(gatherAction.safeParse({ kind: 'sold' }).success).toBe(false);
  expect(gatherAction.safeParse({ kind: 'for_sale', priceCents: 100 }).success).toBe(false);
});

it('moves only the outermost things, even with an unselected bin between them', async () => {
  const pouch = await app.add({ name: 'Pouch', type: 'bin', parent: bin.id });
  const key = await app.add({ name: 'Key', parent: pouch.id });
  const lamp = await app.add({ name: 'Lamp' });
  const full = await app.thing(bin.id);
  const items = [gathered(key), gathered(full), gathered(lamp)];
  const { lines, version } = await preview(items, move(target));
  expect(lines[0]).toContain(`stays inside ${tagged(bin)}`);
  expect(lines[1]).toContain(`and everything inside to ${tagged(target)}`);
  expect(await app.thing(bin.id)).toEqual(full);
  const result = await finish(items, move(target), version);
  expect(result.lines).toEqual(lines);
  expect((await app.thing(key.id)).path.map(({ id }) => id)).toEqual([target.id, bin.id, pouch.id]);
  expect((await app.detail(key.id)).history.map(({ type }) => type)).toEqual(['added']);
  expect((await app.detail(bin.id)).history[0]).toMatchObject({ type: 'moved', to: { id: target.id } });
  expect((await app.detail(lamp.id)).history[0]).toMatchObject({ type: 'stowed', to: { id: target.id } });
  await undo(result.receipt);
  expect(await app.thing(bin.id)).toEqual(full);
  expect(await app.thing(lamp.id)).toEqual(lamp);
  expect(await app.thing(key.id)).toEqual(key);
  await expect(undo(result.receipt)).rejects.toMatchObject({ status: 409 });
});

it('puts back both the previous state and the previous sighting', async () => {
  const drill = await app.add({ name: 'Drill', parent: bin.id });
  const bits = await app.add({ name: 'Bits', parent: bin.id });
  const away = await app.act(drill.id, 'pick', { inUse: true });
  await app.count(bin.id, []);
  const missing = await app.thing(bits.id);
  expect(missing.sighting).toBe('unverified');
  const { receipt } = await finish([gathered(away), gathered(missing)], move(target));
  expect(await app.thing(drill.id)).toMatchObject({ state: 'stored', parent: target.id });
  expect((await app.thing(bits.id)).sighting).toBe('seen');
  await undo(receipt);
  expect(await app.thing(drill.id)).toEqual(away);
  expect(await app.thing(bits.id)).toEqual(missing);
});

it('takes only the gathered count and puts it back with the normal stock history', async () => {
  const pen = await app.add({ name: 'Pen', parent: bin.id });
  const clips = await app.add({ name: 'Clips', type: 'consumable', quantity: 7, parent: bin.id });
  const items = [gathered(pen), gathered(clips, 3)];
  const action = { kind: 'in_use' } as const;
  const { lines, version } = await preview(items, action);
  expect(lines).toEqual([`Mark ${tagged(pen)} in use.`, `Take 3 of ${tagged(clips)}, leaving 4.`]);
  const { receipt } = await finish(items, action, version);
  expect((await app.thing(pen.id)).state).toBe('in_use');
  const taken = await app.thing(clips.id);
  expect(taken).toMatchObject({ parent: bin.id, quantity: 4, state: 'stored' });
  await undo(receipt);
  expect(await app.thing(pen.id)).toEqual(pen);
  const { thing, history } = await app.detail(clips.id);
  expect(thing.quantity).toBe(7);
  expect(thing.lastSeenAt).toBeGreaterThan(taken.lastSeenAt);
  expect(history.slice(0, 2)).toMatchObject([
    { type: 'restocked', to: { id: bin.id }, detail: { add: 3, left: 7 } },
    { type: 'picked', from: { id: bin.id }, detail: { take: 3, left: 4 } },
  ]);
});

it('puts whole stock on To sell without selling or moving it, and skips items already there', async () => {
  const pack = await app.add({ name: 'Fuses', type: 'consumable', quantity: 5, parent: bin.id });
  const listed = await app.act((await app.add({ name: 'Meter' })).id, 'liquidate', { state: 'for_sale' });
  const { receipt } = await finish([gathered(pack, 5), gathered(listed)], { kind: 'for_sale' });
  expect(await app.thing(pack.id)).toEqual({ ...pack, state: 'for_sale' });
  expect((await app.detail(pack.id)).history[0]).toMatchObject({ type: 'liquidated', detail: { state: 'for_sale' } });
  await undo(receipt);
  expect(await app.thing(pack.id)).toEqual(pack);
  expect((await app.detail(listed.id)).history).toHaveLength(2);
});

it('explains why the whole batch cannot move or change state', async () => {
  const bench = await app.add({ name: 'Bench', type: 'bin', portable: false });
  const pouch = await app.add({ name: 'Pouch', type: 'bin', parent: bin.id });
  const pen = await app.add({ name: 'Pen' });
  const sold = await app.act((await app.add({ name: 'Ladder' })).id, 'liquidate', { state: 'sold' });
  await expect(preview([gathered(pen), gathered(bench)], move(target))).rejects.toThrow(/stationary/);
  await expect(preview([gathered(bin)], move(pouch))).rejects.toThrow(/is inside/);
  await expect(preview([gathered(bin)], move(pen))).rejects.toThrow(/unless you allow/);
  await expect(preview([gathered(sold)], move(target))).rejects.toThrow(/gone/);
  for (const kind of ['in_use', 'for_sale'] as const) {
    await expect(preview([gathered(pen), gathered(bin)], { kind })).rejects.toThrow(/is a place/);
  }
  expect(await app.thing(pen.id)).toEqual(pen);
});

it('never moves or offers the whole stock for a partial pick, including inside a bin', async () => {
  const clips = await app.add({ name: 'Clips', type: 'consumable', quantity: 6, parent: bin.id });
  const some = gathered(clips, 2);
  await expect(preview([some], move(target))).rejects.toThrow(/whole stock/);
  await expect(preview([gathered(bin), some], move(target))).rejects.toThrow(/whole stock/);
  await expect(preview([some], { kind: 'for_sale' })).rejects.toThrow(/whole stock/);
  await expect(preview([gathered(clips, 7)], { kind: 'in_use' })).rejects.toThrow(/available/);
  await expect(preview([some, some], { kind: 'in_use' })).rejects.toThrow(/only once/);
});

it('keeps a line for each gathered item even without any inventory changes', async () => {
  const clips = await app.add({ name: 'Clips', type: 'consumable', quantity: 6 });
  const pen = await app.add({ name: 'Pen' });
  const items = [gathered(clips, 2), gathered(pen)];
  const action = { kind: 'nothing' } as const;
  const { history } = await app.detail(clips.id);
  const { lines, version } = await preview(items, action);
  expect(lines).toEqual([`2 × ${tagged(clips)} · No inventory change.`, `1 × ${tagged(pen)} · No inventory change.`]);
  const result = await finish(items, action, version);
  expect(result.lines).toEqual(lines);
  await undo(result.receipt);
  expect(await app.thing(clips.id)).toEqual(clips);
  expect((await app.detail(clips.id)).history).toEqual(history);
});

it('never guesses which lot or stock level to take from', async () => {
  const byLot = await app.add({ type: 'consumable', name: 'Glue', lots: [{ quantity: 4, number: 'G1', date: '', kind: 'expires' }] });
  const byLevel = await app.add({ type: 'consumable', name: 'Oil', level: 'low' });
  await expect(preview([gathered(byLot)], { kind: 'in_use' })).rejects.toThrow(/choose a lot/);
  await expect(preview([gathered(byLevel)], { kind: 'in_use' })).rejects.toThrow(/stock level/);
  const { receipt } = await finish([gathered(byLot, 4)], move(target));
  await undo(receipt);
  expect(await app.thing(byLot.id)).toEqual(byLot);
});

it('binds the preview to the action, quantity, actual inventory and destination', async () => {
  const clips = await app.add({ name: 'Clips', type: 'consumable', quantity: 6 });
  const items = [gathered(clips, 6)];
  const { version } = await preview(items, move(target));
  await expect(finish(items, { kind: 'for_sale' }, version)).rejects.toThrow(/preview/);
  const use = { kind: 'in_use' } as const;
  const taking = await preview(items, use);
  await expect(finish([gathered(clips, 1)], use, taking.version)).rejects.toThrow(/preview/);
  await app.send('PATCH', `/api/things/${target.id}`, { name: 'Studio' });
  await expect(finish(items, move(target), version)).rejects.toThrow(/preview/);
  await app.act(clips.id, 'restock', { add: 1 });
  await expect(finish(items, use, taking.version)).rejects.toThrow(/preview/);
  expect((await app.thing(clips.id)).quantity).toBe(7);
});

it('rejects undo after a later edit or event even when the state looks the same', async () => {
  const pen = await app.add({ name: 'Pen' });
  const key = await app.add({ name: 'Key' });
  const { receipt } = await finish([gathered(pen), gathered(key)], { kind: 'for_sale' });
  await app.send('PATCH', `/api/things/${key.id}`, { description: 'Small' });
  await expect(undo(receipt)).rejects.toMatchObject({ status: 409 });
  await app.send('PATCH', `/api/things/${key.id}`, { description: '' });
  await app.act(key.id, 'liquidate', { state: 'stored' });
  await app.act(key.id, 'liquidate', { state: 'for_sale' });
  await expect(undo(receipt)).rejects.toMatchObject({ status: 409 });
  expect((await app.thing(pen.id)).state).toBe('for_sale');
});

it('refuses to move new contents on undo, including deep inside another bin', async () => {
  const pouch = await app.add({ name: 'Pouch', type: 'bin', parent: bin.id });
  const { receipt } = await finish([gathered(await app.thing(bin.id))], move(target));
  await app.add({ name: 'Key', parent: pouch.id });
  await expect(undo(receipt)).rejects.toMatchObject({ status: 409 });
  expect((await app.thing(bin.id)).parent).toBe(target.id);
});

it('rolls back the whole undo if an old place no longer accepts things', async () => {
  const car = await app.add({ name: 'Car', holdsThings: true });
  const pen = await app.add({ name: 'Pen', parent: bin.id });
  const key = await app.add({ name: 'Key', parent: car.id });
  const { receipt } = await finish([gathered(pen), gathered(key)], move(target));
  await app.send('PATCH', `/api/things/${car.id}`, { holdsThings: false });
  await expect(undo(receipt)).rejects.toThrow(/unless you allow/);
  expect((await app.thing(pen.id)).parent).toBe(target.id);
  expect((await app.detail(pen.id)).history).toHaveLength(2);
});

it('takes back putting missed drawers into their own organizer', async () => {
  const rows = [{ columns: 2, height: 1 }];
  const organizer = await app.add({ name: 'Findings', type: 'bin', organizer: rows });
  const drawer = await app.add({ name: 'Clasps', type: 'bin', parent: organizer.id, drawer: 'A2' });
  await app.count(organizer.code, []);
  const { receipt } = await finish([gathered(await app.thing(drawer.id))], move(organizer));
  expect(await app.thing(drawer.id)).toMatchObject({ drawer: 'A2', sighting: 'seen' });
  await undo(receipt);
  expect(await app.thing(drawer.id)).toMatchObject({ drawer: 'A2', sighting: 'unverified' });
});
