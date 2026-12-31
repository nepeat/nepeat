import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { difference } from '../src/shared/count.js';
import type { FlowResult } from '../src/shared/flow.js';
import type { GatherPreview } from '../src/shared/gather.js';
import type { Lot } from '../src/shared/lots.js';
import type { Order, OrderInput } from '../src/shared/orders.js';
import type { PickList } from '../src/shared/picks.js';
import type { LabelPair } from '../src/shared/printing.js';
import { isUsedUp, type Overview, type Thing } from '../src/shared/types.js';
import { save, startAssistant } from './assistant.js';
import { names, startApp, type TestApp } from './helpers.js';
import { JPEG } from './photos.js';

const LOT: Lot = { number: 'T-1', date: '2031-05', kind: 'best_by', quantity: 3 };
const DAY = '2031-06-15';

let app: TestApp;
let shelf: Thing;
let level: Thing;
let bin: Thing;
let other: Thing;

async function furnish() {
  const kitchen = await app.add({ type: 'location', name: 'Kitchen' });
  [shelf, level] = await (await app.send('POST', '/api/shelves', { name: 'Pantry', tiers: 1, parent: kitchen.id })).json() as [Thing, Thing];
  bin = await app.add({ type: 'bin', name: 'Treat tin', parent: level.id });
  other = await app.add({ type: 'bin', name: 'Spare tin', parent: level.id });
}
const supply = (more: object = {}) => app.add({ type: 'consumable', name: 'Treats', barcode: '4006381333931', parent: bin.id, quantity: 3, ...more });
const food = () => app.add({ type: 'consumable', food: true, name: 'Treats', parent: bin.id, lots: [LOT] });
const edit = async (id: string, patch: object) => {
  const { version } = await app.detail(id);
  const response = await app.send('PATCH', `/api/things/${id}`, { ...patch, version });
  if (!response.ok) throw new Error(await response.text());
};
const post = (url: string, body: object, key: string = randomUUID()) => app.request(url, {
  method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'idempotency-key': key },
});
const ok = async <T>(answer: Promise<Response>) => {
  const response = await answer;
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
  return (response.status === 204 ? undefined : await response.json()) as T;
};
const place = async (id: string) => (await app.get<Overview>('/api/overview')).places.find((each) => each.id === id)!;
const undoUse = (thing: Thing) => post(`/api/things/${thing.id}/stock/undo`, { usedAt: thing.lastSeenAt });

/** Everywhere that says what is in a bin. */
async function inside(id: string) {
  const { thing, contents, racks } = await app.detail(id);
  const { contentCount, countableCount } = await place(id);
  const drawn = racks!.flatMap(({ levels }) => levels.flatMap(({ things }) => things)).find((each) => each.id === id);
  const listed = contents.filter((each) => !each.slot).map((each) => each.id);
  const supplies = contents.filter(({ type }) => type === 'consumable').map((each) => each.id);
  expect(new Set([listed.length, thing.contentCount, contentCount, countableCount, drawn?.contentCount]).size).toBe(1);
  expect(difference(contents, new Set(), id, Date.now() + 1000).missed).toHaveLength(listed.length);
  const pairs = await app.get<LabelPair[]>('/api/print/pairs');
  expect(pairs.filter((pair) => pair.bin.id === id).map((pair) => pair.consumable.id).toSorted()).toEqual(supplies.toSorted());
  return listed;
}

async function expectUsedUp(id: string, last: Thing | null = bin) {
  const thing = await app.thing(id);
  expect(isUsedUp(thing)).toBe(true);
  expect(thing.path.at(-1)?.id).toBe(last?.id);
  if (last) expect(await inside(last.id)).not.toContain(id);
  expect((await app.search(thing.name)).map((each) => each.id)).toContain(id);
  expect(await app.scan(thing.code)).toMatchObject([{ id }]);
  expect((await app.get<Thing[]>('/api/things?list=low')).map((each) => each.id)).toContain(id);
  for (const list of ['missing', 'unplaced']) expect((await app.get<Thing[]>(`/api/things?list=${list}`)).map((each) => each.id)).not.toContain(id);
}
async function expectBack(id: string, where: Thing, stock: object) {
  expect(await app.thing(id)).toMatchObject({ parent: where.id, sighting: 'seen', ...stock });
  expect(await inside(where.id)).toEqual([id]);
}

const LINE = { description: 'Treats', quantity: 9, unitMinor: null, lineMinor: null, productId: null };
const ORDER: OrderInput = {
  seller: null, orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null,
  shippingAddress: null, currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [], lines: [LINE],
};
const buy = (line: object = {}) => ok<Order>(app.send('POST', '/api/orders', { ...ORDER, lines: [{ ...LINE, ...line }] }));
const receive = (order: Order, body: object) => ok<Thing>(app.send('POST', `/api/orders/${order.id}/lines/${order.lines[0]!.id}/receive`, body));
const flow = (order: Order, more: object, key: string) => ok<FlowResult>(post(`/api/orders/${order.id}/flow`, {
  as: 'consumable', line: order.lines[0]!.id, version: order.version!, parent: other.id, ...more,
}, key));

async function finishPicks(id: string, quantity: number) {
  const { id: list } = await ok<{ id: number }>(app.send('POST', '/api/picks', { target: { name: 'Trip' }, items: [{ id, quantity }] }));
  const read = () => app.get<PickList>(`/api/picks/${list}`);
  await ok(post(`/api/picks/${list}`, { kind: 'mark', id, revision: 1, quantity }));
  const { revision } = await read();
  const { version } = await app.get<GatherPreview>(`/api/picks/${list}/preview?revision=${revision}&kind=in_use`);
  await ok(post(`/api/picks/${list}`, { kind: 'finish', action: { kind: 'in_use' }, revision, version }));
  return async () => ok(post(`/api/picks/${list}`, { kind: 'undo', revision: (await read()).revision }));
}

describe('in the app', () => {
  beforeEach(async () => {
    app = await startApp();
    await furnish();
  });
  afterEach(() => app.close());

  it('refuses an exact Take if another device has already taken some', async () => {
    const { id } = await supply({ quantity: 5 });
    await app.act(id, 'pick', { take: 4 });
    expect((await post(`/api/things/${id}/pick`, { take: 5, exact: true })).status).toBe(409);
    expect((await app.thing(id)).quantity).toBe(1);
    expect((await app.detail(id)).history).toHaveLength(2);
  });

  it.each([[140, 90], [1, 0], [0, 4]])('corrects %i to %i once and undoes only that count', async (before, after) => {
    const { id } = await supply({ quantity: before });
    await edit(id, { quantity: after, name: 'Short screws' });
    await edit(id, { quantity: after });
    const { history } = await app.detail(id);
    expect(history.map(({ type }) => type)).toEqual(['counted', 'edited', 'added']);
    expect(history[1]?.detail.changes).toEqual([{ field: 'Name', before: 'Treats', after: 'Short screws' }]);
    expect(history[0]?.detail).toEqual({ previousQuantity: before, left: after });
    const undo = (key?: string) => post(`/api/things/${id}/stock/undo`, { correction: history[0]!.id }, key);
    const key = randomUUID();
    expect(await ok(undo(key))).toMatchObject({ name: 'Short screws', quantity: before });
    await ok(undo(key));
    expect((await undo()).status).toBe(409);
    expect((await app.detail(id)).history.map(({ type }) => type)).toEqual(['counted', 'counted', 'edited', 'added']);
  });

  it('does not undo a correction over another stock change, even back to the same amount', async () => {
    const { id } = await supply();
    await edit(id, { quantity: 2 });
    const correction = (await app.detail(id)).history[0]!.id;
    await app.act(id, 'pick', { take: 1 });
    await app.act(id, 'restock', { add: 1 });
    expect((await post(`/api/things/${id}/stock/undo`, { correction })).status).toBe(409);
    expect((await app.thing(id)).quantity).toBe(2);
  });

  it('can undo the correction after saving tags and an attribute alongside it', async () => {
    const { id } = await supply();
    await edit(id, { quantity: 8, addTags: ['Travel'], attributes: [{ name: 'Size', type: 'text', value: 'Small' }] });
    const correction = (await app.detail(id)).history[0]!.id;
    await ok(post(`/api/things/${id}/stock/undo`, { correction }));
    expect(await app.detail(id)).toMatchObject({ thing: { quantity: 3, tags: ['Travel'] }, attributes: [{ value: 'Small' }] });
  });

  it('keeps a used-up supply off To sell and finds it again when buying more', async () => {
    const { id } = await supply({ quantity: 1 });
    const sale = async () => (await app.get<Thing[]>('/api/things?list=for_sale')).map((thing) => thing.id);
    await app.act(id, 'liquidate', { state: 'for_sale' });
    expect(await sale()).toEqual([id]);
    await app.act(id, 'pick', { take: 1 });
    expect(await sale()).toEqual([]);
    await expectUsedUp(id);
    expect((await app.get<Overview>('/api/overview')).lists).toMatchObject({ for_sale: 0, low: 1 });
    expect(await receive(await buy(), { as: 'consumable', name: 'Treats', parent: bin.id, quantity: 4 })).toMatchObject({ id });
    expect(await sale()).toEqual([id]);
  });

  const WAYS: [string, () => Promise<Thing>, (thing: Thing) => Promise<unknown>][] = [
    ['taking the last', supply, ({ id }) => app.act(id, 'pick', { take: 3 })],
    ['taps in a list', supply, ({ id }) => app.act(id, 'stock', [{ by: -1, key: randomUUID() }, { by: -2, key: randomUUID() }])],
    ['setting it to out', () => supply({ quantity: null, level: 'low' }), ({ id }) => app.act(id, 'pick', { level: 'out' })],
    ['taking the last of a lot', food, ({ id }) => app.act(id, 'lot', { action: 'take', lot: LOT, amount: 3 })],
    ['discarding the last lot', food, ({ id }) => app.act(id, 'lot', { action: 'discard', lot: LOT, amount: 3 })],
    ['counting none', food, ({ id }) => app.act(id, 'lot', { action: 'count', lot: LOT, amount: 0 })],
    ['throwing out what is past its date', food, ({ id, path }) =>
      ok(post('/api/disposals', { day: DAY, entries: [{ id, path: path.map((node) => node.id), lot: LOT, amount: 3 }] }))],
    ['a pick list', supply, ({ id }) => finishPicks(id, 3)],
    ['editing the quantity', supply, ({ id }) => edit(id, { quantity: 0 })],
    ['editing the level', () => supply({ quantity: null, level: 'low' }), ({ id }) => edit(id, { level: 'out' })],
    ['editing the lots', food, ({ id }) => edit(id, { lots: [{ ...LOT, quantity: 0 }] })],
  ];
  it.each(WAYS)('is out of its bin after %s, and nothing about it is lost', async (_, add, use) => {
    const thing = await add();
    expect(await inside(bin.id)).toEqual([thing.id]);
    await use(thing);
    await expectUsedUp(thing.id);
    expect(await app.thing(thing.id)).toMatchObject({ code: thing.code, name: thing.name, barcode: thing.barcode, createdAt: thing.createdAt });
    expect((await app.detail(thing.id)).history.at(-1)).toMatchObject({ type: 'added' });
    expect(await place(bin.id)).toMatchObject({ name: 'Treat tin', contentCount: 0 });
  });

  it('leaves the rest of the bin alone, and one that is low', async () => {
    const thing = await supply({ quantity: 1 });
    const low = await app.add({ type: 'consumable', name: 'Foil', parent: bin.id, level: 'low' });
    const spoon = await app.add({ name: 'Spoon', parent: bin.id });
    await app.act(thing.id, 'pick', { take: 1 });
    expect((await inside(bin.id)).toSorted()).toEqual([low.id, spoon.id].toSorted());
  });

  it('treats what was at zero before the release the same, without touching what is stored', async () => {
    const thing = await supply();
    await app.db.run('UPDATE things SET quantity = 0, misses = 1 WHERE id = ?', thing.id);
    const before = await app.db.first('SELECT * FROM things WHERE id = ?', thing.id);
    await expectUsedUp(thing.id);
    expect(await app.count(bin.id, [])).toEqual({ confirmed: 0, found: [], missed: [] });
    expect(await app.db.first('SELECT * FROM things WHERE id = ?', thing.id)).toEqual(before);
    await app.act(thing.id, 'restock', { add: 4 });
    await expectBack(thing.id, bin, { quantity: 4 });
  });

  it.each([
    ['a quantity', supply, 'pick', { take: 5 }, { quantity: 3 }, 'restocked'],
    ['a level', () => supply({ quantity: null, level: 'low' }), 'pick', { level: 'out' }, { quantity: null, level: 'low' }, 'restocked'],
    ['a lot', food, 'lot', { action: 'take', lot: LOT, amount: 3 }, { quantity: 3, lots: [LOT] }, 'restocked'],
    ['a disposal', food, 'lot', { action: 'discard', lot: LOT, amount: 3 }, { quantity: 3, lots: [LOT] }, 'restored'],
    ['a count', food, 'lot', { action: 'count', lot: LOT, amount: 0 }, { quantity: 3, lots: [LOT] }, 'counted'],
  ] as const)('puts %s back as it was with Undo, once', async (_, add, action, body, stock, event) => {
    const before = await add();
    const used = await app.act(before.id, action, body);
    const key = randomUUID();
    const undo = () => post(`/api/things/${used.id}/stock/undo`, { usedAt: used.lastSeenAt }, key);
    const back = await ok<Thing>(undo());
    expect({ ...back, lastSeenAt: before.lastSeenAt }).toEqual(before);
    await expectBack(before.id, bin, stock);
    expect((await undo()).ok).toBe(true);
    expect((await undoUse(used)).status).toBe(409);
    expect((await app.detail(before.id)).history.map(({ type }) => type).slice(0, 1)).toEqual([event]);
    expect((await app.detail(before.id)).history).toHaveLength(3);
  });

  it('refuses Undo once something else has happened, and when its bin is gone', async () => {
    const thing = await supply();
    const used = await app.act(thing.id, 'pick', { take: 3 });
    await app.act(thing.id, 'restock', { add: 1 });
    expect((await undoUse(used)).status).toBe(409);
    const again = await app.act(thing.id, 'pick', { take: 1 });
    expect((await undoUse(used)).status).toBe(409);
    expect((await app.request(`/api/things/${bin.id}`, { method: 'DELETE' })).status).toBe(204);
    expect((await undoUse(again)).status).toBe(409);
    await expectUsedUp(thing.id, null);
  });

  it('keeps the photo, history and original Undo when another Take arrives at zero', async () => {
    const thing = await supply();
    const { id } = await ok<{ id: string }>(app.upload(thing.code, 'image/jpeg', JPEG));
    const used = await app.act(thing.id, 'pick', { take: 3 });
    await app.act(thing.id, 'pick', { take: 1 });
    expect((await app.detail(thing.id)).history.filter(({ type }) => type === 'picked')).toHaveLength(1);
    expect(await (await app.request(`/files/${id}`)).bytes()).toEqual(JPEG);
    await ok(undoUse(used));
    await expectBack(thing.id, bin, { quantity: 3 });
  });

  it('offers Undo only on the save that emptied the bin, also after a lost answer', async () => {
    const { id } = await supply();
    const key = randomUUID();
    const first = () => ok<Thing>(post(`/api/things/${id}/pick`, { take: 1 }, key));
    await first();
    const used = await app.act(id, 'pick', { take: 2 });
    expect(used).toMatchObject({ usedAt: used.lastSeenAt });
    const retry = await first();
    expect(retry.quantity).toBe(0);
    expect(retry).not.toHaveProperty('usedAt');
    await ok(undoUse(used));
    await expectBack(id, bin, { quantity: 2 });
  });

  it('does not replace a lot Undo with another count of zero', async () => {
    const { id } = await food();
    const used = await app.act(id, 'lot', { action: 'take', lot: LOT, amount: 3 });
    await app.act(id, 'lot', { action: 'count', lot: { ...LOT, quantity: 0 }, amount: 0 });
    await ok(undoUse(used));
    await expectBack(id, bin, { quantity: 3, lots: [LOT] });
  });

  it('does not undo over a newer quantity edited back to zero', async () => {
    const { id } = await supply();
    const used = await app.act(id, 'pick', { take: 3 });
    await edit(id, { quantity: 2 });
    await edit(id, { quantity: 0 });
    expect((await undoUse(used)).status).toBe(409);
    await expectUsedUp(id);
  });

  it('checks that the old place can still hold stock before undoing a pick list', async () => {
    const box = await app.add({ type: 'bin', name: 'Lunch box' });
    const { id } = await supply({ parent: box.id });
    const undo = await finishPicks(id, 3);
    const { lendVersion } = await app.detail(box.id);
    await ok(post(`/api/loans/${box.id}`, { borrower: 'Sam', version: lendVersion }));
    await expect(undo()).rejects.toThrow('409');
    expect(await app.thing(id)).toMatchObject({ quantity: 0 });
    expect((await app.detail(box.id)).contents).toEqual([]);
  });

  it('counts the same stock found in a bin only once', async () => {
    const { id } = await supply({ quantity: 0 });
    const found = () => post(`/api/things/${id}/restock`, { add: 3, to: bin.id });
    await ok(found());
    expect((await found()).status).toBe(409);
    await expectBack(id, bin, { quantity: 3 });
  });

  it('keeps the undo of a disposal and of a pick list working', async () => {
    const jam = await food();
    const events = await ok<number[]>(post('/api/disposals', { day: DAY, entries: [{ id: jam.id, path: jam.path.map(({ id }) => id), lot: LOT, amount: 3 }] }));
    await expectUsedUp(jam.id);
    await ok(post('/api/disposals/undo', { events }));
    await expectBack(jam.id, bin, { quantity: 3, lots: [LOT] });
    await app.move(jam.id, other.id);
    const thing = await supply();
    const undo = await finishPicks(thing.id, 3);
    await expectUsedUp(thing.id);
    await undo();
    await expectBack(thing.id, bin, { quantity: 3 });
  });

  it.each([
    ['its last bin', undefined], ['the bin somebody is stowing into', 'other'],
  ])('comes back into %s, by quantity, level and lot, as the same thing', async (_, into) => {
    const to = into && other.id;
    const where = into ? other : bin;
    for (const [add, action, use, stow, stock] of [
      [supply, 'restock', () => ({ quantity: 0 }), { add: 5, to }, { quantity: 5 }],
      [() => supply({ quantity: null, level: 'plenty' }), 'restock', () => ({ level: 'out' }), { level: 'low', to }, { level: 'low' }],
      [food, 'lot', () => ({ lots: [{ ...LOT, quantity: 0 }] }), { action: 'stow', lot: { ...LOT, number: 'T-2', quantity: 0 }, amount: 2, to }, { quantity: 2 }],
    ] as const) {
      const thing = await add();
      await edit(thing.id, use());
      await app.act(thing.id, action, stow);
      await expectBack(thing.id, where, stock);
      expect((await app.detail(thing.id)).history[0]).toMatchObject({ type: 'restocked', to: { id: where.id }, from: into ? { id: bin.id } : null });
      expect(await app.search('Treats')).toHaveLength(1);
      await app.request(`/api/things/${thing.id}`, { method: 'DELETE' });
    }
  });

  const LOTS: Lot[] = [{ ...LOT, number: 'T-2', date: '2031-02-01' }, { ...LOT, quantity: 5 }, { ...LOT, number: '', date: '', quantity: 2 }];
  const restock = (id: string, more: object = {}, key?: string) => post(`/api/things/${id}/lot`, { action: 'restock', food: true, lots: LOTS, to: other.id, ...more }, key);
  const undoRestock = (id: string, stowedAt: number, key?: string) => post(`/api/things/${id}/stock/undo`, { stowedAt }, key);

  it.each<[string, () => Promise<Thing>]>([
    ['with lots', () => app.add({ type: 'consumable', food: true, name: 'Treats', parent: bin.id, lots: [{ ...LOT, quantity: 0 }] })],
    ['with only a quantity', () => supply({ quantity: 0 })],
    ['that was plenty, low or out', () => supply({ quantity: null, level: 'out' })],
  ])('takes several lots at once into something %s, and one Undo takes them all back', async (_, add) => {
    const before = await add();
    const key = randomUUID();
    const stowed = await ok<Thing & { stowedAt: number }>(restock(before.id, {}, key));
    expect(stowed).toMatchObject({ quantity: 10, level: null, food: true, lots: LOTS, stowedAt: stowed.lastSeenAt });
    await expectBack(before.id, other, { quantity: 10, lots: LOTS });
    expect(await ok(restock(before.id, {}, key))).toEqual(stowed);
    const { history } = await app.detail(before.id);
    expect(history[0]).toMatchObject({ type: 'restocked', from: { id: bin.id }, to: { id: other.id }, detail: { lots: LOTS, add: 10, left: 10 } });
    expect(history[0]!.detail).not.toHaveProperty('out');
    expect(history).toHaveLength(2);

    const undoKey = randomUUID();
    await ok(undoRestock(before.id, stowed.stowedAt, undoKey));
    await ok(undoRestock(before.id, stowed.stowedAt, undoKey));
    const { lastSeenAt: _seen, ...rest } = before;
    expect(await app.thing(before.id)).toMatchObject(rest);
    expect((await app.thing(before.id)).lots).toEqual(before.lots);
    await expectUsedUp(before.id);
    expect((await app.detail(before.id)).history).toHaveLength(3);
    expect((await undoRestock(before.id, stowed.stowedAt)).status).toBe(409);
  });

  it('adds lots that are the same together', async () => {
    const { id } = await supply({ quantity: 0 });
    await ok(restock(id, { lots: [LOT, { ...LOT, quantity: 4 }] }));
    await expectBack(id, other, { quantity: 7, lots: [{ ...LOT, quantity: 7 }] });
  });

  it('stows all of the lots or none', async () => {
    const thing = await app.add({ type: 'consumable', food: true, name: 'Treats', parent: bin.id, lots: [] });
    const refused = async (more: object, status: number) => {
      expect((await restock(thing.id, more)).status).toBe(status);
      expect(await app.thing(thing.id)).toEqual(thing);
    };
    await refused({ lots: [LOT, { ...LOT, date: '2031-13' }] }, 400);
    await refused({ lots: [{ ...LOT, quantity: 0 }] }, 400);
    await refused({ lots: [LOT, { ...LOT, number: 'T-2', quantity: 999_999 }] }, 409);
    await refused({ to: thing.id }, 409);
    await app.act(thing.id, 'lot', { action: 'stow', lot: { ...LOT, quantity: 0 }, amount: 1 });
    expect((await restock(thing.id)).status).toBe(409);
    expect((await restock(thing.id, { to: undefined })).status).toBe(409);
    expect((await app.thing(thing.id)).quantity).toBe(1);
  });

  it('does not take lots back once something else has happened to them', async () => {
    const { id } = await supply({ quantity: 0 });
    const stow = async (key?: string) => ok<Thing & { stowedAt?: number }>(restock(id, {}, key));
    const key = randomUUID();
    const { stowedAt } = await stow(key);
    await edit(id, { food: false, lots: null, quantity: 10 });
    expect((await undoRestock(id, stowedAt!)).status).toBe(409);
    await app.act(id, 'pick', { take: 10 });
    const next = await stow();
    await app.act(id, 'lot', { action: 'take', lot: LOTS[0], amount: 1 });
    expect((await undoRestock(id, next.stowedAt!)).status).toBe(409);
    expect(await stow(key)).not.toHaveProperty('stowedAt');
    expect((await app.thing(id)).quantity).toBe(9);
  });

  it('takes lots back out when the last place is gone', async () => {
    const { id } = await supply({ quantity: 0 });
    const { lastSeenAt } = await ok<Thing>(restock(id));
    expect((await app.request(`/api/things/${bin.id}`, { method: 'DELETE' })).status).toBe(204);
    await ok(undoRestock(id, lastSeenAt));
    await expectUsedUp(id, null);
  });

  it('gets a quantity instead of plenty, low or out only when that is asked for', async () => {
    const { id } = await supply({ quantity: null, level: 'out' });
    expect((await app.send('POST', `/api/things/${id}/restock`, { add: 6 })).status).toBe(409);
    await app.act(id, 'restock', { add: 6, counted: true, to: other.id });
    await expectBack(id, other, { quantity: 6, level: null });
  });

  it('comes back by an edit too, and goes nowhere that cannot hold it', async () => {
    const thing = await supply({ quantity: 0 });
    await expectUsedUp(thing.id);
    await edit(thing.id, { quantity: 2 });
    await expectBack(thing.id, bin, { quantity: 2 });
    expect((await app.send('POST', `/api/things/${thing.id}/restock`, { add: 1, to: other.id })).status).toBe(409);
    await app.act(thing.id, 'pick', { take: 2 });
    expect((await app.send('POST', `/api/things/${thing.id}/restock`, { add: 1, to: shelf.id })).status).toBe(409);
    await expectUsedUp(thing.id);
    const { lendVersion } = await app.detail(bin.id);
    await ok(post(`/api/loans/${bin.id}`, { borrower: 'Sam', version: lendVersion }));
    expect((await app.thing(thing.id)).loan).toBeUndefined();
    expect((await app.send('POST', `/api/things/${thing.id}/restock`, { add: 1, to: bin.id })).status).toBe(409);
    expect(await app.act(thing.id, 'restock', { add: 1 })).toMatchObject({ parent: null, quantity: 1 });
  });

  it('is not moved, alone, in a group or by a count', async () => {
    const thing = await supply({ quantity: 0 });
    const spoon = await app.add({ name: 'Spoon', parent: bin.id });
    const refused = await app.move(thing.id, other.id);
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain('used up');
    const placed = ({ id, path, state, sighting, lastSeenAt }: Thing) => ({ id, path: path.map((node) => node.id), state, sighting, lastSeenAt });
    const to = { id: other.id, path: other.path.map(({ id }) => id) };
    expect((await app.send('POST', '/api/moves', { items: [placed(spoon), placed(await app.thing(thing.id))], to })).status).toBe(409);
    expect((await app.send('POST', `/api/things/${other.id}/count`, { startedAt: Date.now() + 1000, seen: [thing.id] })).status).toBe(409);
    await expectUsedUp(thing.id);
  });

  it('keeps a last place that is still there when a slot, a level or a bin goes away', async () => {
    const split = await app.add({ type: 'bin', name: 'Drawer', parent: level.id, split: { axis: 'across', cuts: [3] } });
    const slot = (await app.detail(split.id)).contents[0]!;
    const thing = await supply({ parent: slot.id, quantity: 0 });
    expect(await app.detail(split.id)).toMatchObject({ thing: { contentCount: 0 }, slotContents: [] });
    await ok(app.send('POST', `/api/things/${split.id}/split`, { version: (await app.detail(split.id)).splitVersion, split: null }));
    expect((await app.thing(thing.id)).parent).toBe(split.id);
    const [tall, top] = await (await app.send('POST', '/api/shelves', { name: 'Tall', tiers: 2 })).json() as Thing[];
    const loose = await app.add({ type: 'consumable', name: 'Foil', parent: top!.id, quantity: 0 });
    await edit(tall!.id, { tiers: 1 });
    expect((await app.thing(loose.id)).parent).toBe(tall!.id);
    expect((await app.detail(tall!.id)).racks![0]!.levels.flatMap(({ things }) => things)).toEqual([]);
    expect(await app.act(loose.id, 'restock', { add: 1 })).toMatchObject({ parent: null });
    expect((await app.request(`/api/things/${split.id}`, { method: 'DELETE' })).status).toBe(204);
    expect(await app.thing(thing.id)).toMatchObject({ parent: null, path: [] });
  });

  it('names a drawer after something that is still in it', async () => {
    const owner = await app.add({ type: 'bin', name: 'Cabinet', portable: false, organizer: [{ columns: 2, height: 1 }] });
    const drawer = await app.add({ type: 'bin', parent: owner.id, drawer: 'A1' });
    const thing = await supply({ parent: drawer.id });
    const spoon = await app.add({ name: 'Spoon', parent: drawer.id });
    expect((await app.thing(drawer.id)).firstInside).toBe('Treats');
    await app.act(thing.id, 'pick', { take: 3 });
    expect(await app.thing(drawer.id)).toMatchObject({ firstInside: 'Spoon', contentCount: 1 });
    await app.move(spoon.id, bin.id);
    expect((await app.thing(drawer.id)).firstInside).toBeUndefined();
    expect((await app.detail(thing.id)).nearbyDrawers).toBeUndefined();
  });

  it('counts all of it lent as lent, and none back as used up', async () => {
    const thing = await supply();
    const { lendVersion } = await app.detail(thing.id);
    await ok(post(`/api/loans/${thing.id}`, { borrower: 'Sam', quantity: 3, version: lendVersion }));
    const lent = await app.thing(thing.id);
    expect(isUsedUp(lent)).toBe(false);
    await ok(post(`/api/loans/${thing.id}/return`, { loan: lent.loan!.id, to: bin.id, remaining: 3, quantity: 2, keepRest: false }));
    await expectBack(thing.id, bin, { quantity: 2 });
    const { lendVersion: next } = await app.detail(thing.id);
    await ok(post(`/api/loans/${thing.id}`, { borrower: 'Sam', quantity: 2, version: next }));
    await ok(post(`/api/loans/${thing.id}/return`, { loan: (await app.thing(thing.id)).loan!.id, to: null, remaining: 2, quantity: 0, keepRest: false }));
    await expectUsedUp(thing.id);
  });

  it('goes on with the same thing when it is bought again', async () => {
    const thing = await supply({ quantity: 0 });
    const order = await buy();
    expect(await receive(order, { as: 'restock', thing: thing.id, quantity: 2, to: other.id })).toMatchObject({ id: thing.id });
    await expectBack(thing.id, other, { quantity: 2 });
    await app.act(thing.id, 'pick', { take: 2 });
    expect(await receive(order, { as: 'consumable', name: 'Treats', parent: bin.id, quantity: 4 })).toMatchObject({ id: thing.id });
    await expectBack(thing.id, bin, { quantity: 4 });
    expect((await receive(order, { as: 'consumable', name: 'Treats', parent: bin.id, quantity: 1 })).id).not.toBe(thing.id);
  });

  it.each([
    ['by its name', {}, {}], ['by an earlier order of the same', { name: 'Salmon bites', barcode: '' }, { description: 'Example bites, 60 pieces' }],
  ])('is found %s while receiving in a row, and that can be undone', async (_, more, line) => {
    const thing = await supply({ ...more });
    const first = await buy(line);
    await receive(first, { as: 'restock', thing: thing.id, quantity: 1 });
    await app.act(thing.id, 'pick', { take: 4 });
    const order = await buy(line);
    const key = randomUUID();
    expect(await flow(order, { quantity: 6 }, key)).toMatchObject({ status: 'restocked', thing: { id: thing.id }, parent: { id: other.id } });
    await expectBack(thing.id, other, { quantity: 6 });
    await ok(post(`/api/orders/${order.id}/flow/undo`, { requestId: key }));
    await expectUsedUp(thing.id);
    expect((await app.get<Order>(`/api/orders/${order.id}`)).lines[0]).toMatchObject({ received: 0 });
  });

  it('takes a food lot of a delivery, also where lots were not tracked', async () => {
    const thing = await supply({ quantity: 0 });
    const order = await buy();
    const { quantity: _, ...foodLot } = LOT;
    const key = randomUUID();
    await flow(order, { quantity: 6, foodLot }, key);
    await expectBack(thing.id, other, { quantity: 6, food: true, lots: [{ ...LOT, quantity: 6 }] });
    await ok(post(`/api/orders/${order.id}/flow/undo`, { requestId: key }));
    expect((await app.thing(thing.id)).lots).toBeUndefined();
    await expectUsedUp(thing.id);
  });

  it('starts something new for another thing, or for one that is still there', async () => {
    const thing = await supply({ quantity: 0 });
    const order = await buy({ description: 'Salmon oil' });
    expect(await flow(order, { quantity: 1 }, randomUUID())).toMatchObject({ status: 'received' });
    expect(await receive(await buy(), { as: 'consumable', name: 'Tuna treats', parent: bin.id, quantity: 1 })).toMatchObject({ name: 'Tuna treats' });
    await expectUsedUp(thing.id);
    expect(names(await app.search('treats')).toSorted()).toEqual(['Treats', 'Tuna treats']);
  });

  it('keeps a distinct name entered on a delivery even when the line mentions a familiar barcode', async () => {
    const thing = await supply({ quantity: 0 });
    const order = await buy({ description: `Treats ${thing.barcode}` });
    const added = await receive(order, { as: 'consumable', name: 'Tuna treats', parent: other.id, quantity: 1 });
    expect(added.name).toBe('Tuna treats');
    await expectUsedUp(thing.id);
  });
});

describe('for an assistant', () => {
  let running: Awaited<ReturnType<typeof startAssistant>>;
  beforeEach(async () => {
    running = await startAssistant();
    ({ app } = running);
    await furnish();
  });
  afterEach(() => running.close());

  it('uses up, says where it was, does not add it twice and puts it back', async () => {
    const { assistant } = running;
    const thing = await supply();
    expect(await assistant('stock', { changes: [{ code: thing.code, take: 3 }], ...save() })).toMatchObject({
      changed: [{ place: null, usedUp: true, lastPlace: bin.code, quantity: 0 }],
    });
    await expectUsedUp(thing.id);
    expect(await assistant('look', { code: bin.code })).toMatchObject({ contents: [] });
    expect(await assistant('find', { query: 'treats' })).toMatchObject({ things: [{ code: thing.code, usedUp: true, lastPlace: bin.code }] });
    const twice = await assistant('add', { place: bin.code, things: [{ type: 'consumable', name: 'treats', quantity: 2 }], ...save() });
    expect(twice.error).toContain('used up');
    expect((await assistant('move', { codes: [thing.code], to: other.code, ...save() })).error).toContain('used up');
    expect(await assistant('stock', { changes: [{ code: thing.code, add: 2 }], ...save() })).toMatchObject({ changed: [{ place: bin.code }] });
    await assistant('stock', { changes: [{ code: thing.code, take: 2 }], ...save() });
    await assistant('stock', { changes: [{ code: thing.code, add: 5, place: other.code }], ...save() });
    await expectBack(thing.id, other, { quantity: 5 });
  });

  it('receives a delivery into the place that it names', async () => {
    const thing = await supply({ quantity: 0 });
    const order = await buy();
    await running.assistant('receive', { order: order.id, line: order.lines[0]!.id, place: other.code, things: [{ as: 'restock', thing: thing.code, quantity: 2 }], ...save() });
    await expectBack(thing.id, other, { quantity: 2 });
  });
});
