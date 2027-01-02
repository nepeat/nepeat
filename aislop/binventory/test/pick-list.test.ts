import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { GatherAction, GatherPreview } from '../src/shared/gather.js';
import type { PickList, PickSummary } from '../src/shared/picks.js';
import type { Thing } from '../src/shared/types.js';
import { startApp, type TestApp } from './helpers.js';

let app: TestApp;
let bin: Thing;
let asset: Thing;
let stock: Thing;
const lists = '/api/picks';
const add = (target: { id: number } | { name: string }, ...items: { id: string; quantity: number }[]) =>
  app.send('POST', lists, { target, items });
const read = (id: number) => app.get<PickList>(`${lists}/${id}`);
const update = (id: number, body: unknown, key = randomUUID()) => app.request(`${lists}/${id}`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body),
});
const start = async (thing = asset, quantity = 1) => {
  const response = await add({ name: 'Bring upstairs' }, { id: thing.id, quantity });
  expect(response.status).toBe(200);
  return (await response.json() as { id: number }).id;
};
const preview = (id: number, revision: number, action: GatherAction) =>
  app.get<GatherPreview>(`${lists}/${id}/preview?${new URLSearchParams(Object.entries({ revision, ...action }).map(([name, value]): [string, string] => [name, String(value)]))}`);
const mark = (id: string, quantity: number | null, revision = 1) => ({ kind: 'mark', id, quantity, revision });
const history = () => app.db.all('SELECT * FROM events ORDER BY id');

beforeEach(async () => {
  app = await startApp();
  bin = await app.add({ type: 'bin', name: 'Tote' });
  asset = await app.add({ name: 'Cable', parent: bin.id });
  stock = await app.add({ type: 'consumable', name: 'Bolts', parent: bin.id, quantity: 6 });
});
afterEach(async () => app.close());

it('adds batches to open lists, follows the current place and never turns a miss into a count', async () => {
  const id = await start();
  const other = await app.add({ type: 'bin', name: 'Spare' });
  expect((await add({ id }, { id: stock.id, quantity: 5 }, { id: other.id, quantity: 1 })).ok).toBe(true);
  expect((await add({ id }, { id: asset.id, quantity: 1 })).status).toBe(409);
  await app.move(asset.id, other.id);
  const before = await history();
  expect((await update(id, mark(asset.id, 0))).ok).toBe(true);
  const entry = (await read(id)).entries.find((entry) => entry.id === asset.id)!;
  expect(entry).toMatchObject({ markedBy: 'demo', gathered: 0, markedAt: expect.any(Number), thing: { path: [{ id: other.id }] } });
  expect((await update(id, mark(asset.id, null, entry.revision))).ok).toBe(true);
  expect(await history()).toEqual(before);
  expect((await app.thing(asset.id)).sighting).toBe('seen');
  expect(await app.get<PickSummary[]>(lists)).toMatchObject([{ id, total: 3, gathered: 0 }]);
});

it('accepts a retry once, catches stale taps and will not reserve the last item for two lists', async () => {
  const first = await start();
  const second = await start();
  const key = randomUUID();
  const tick = mark(asset.id, 1);
  const before = await history();
  const answers = await Promise.all([update(first, tick, key), update(first, tick, key), update(second, tick)]);
  expect(answers.filter((answer) => answer.ok).length).toBeLessThan(3);
  const [one, two] = await Promise.all([read(first), read(second)]);
  expect(one.entries[0]!.gathered + two.entries[0]!.gathered).toBe(1);
  const winner = one.entries[0]!.gathered ? one : two;
  expect((await update(winner.id, tick)).status).toBe(409);
  const undo = mark(asset.id, null, winner.entries[0]!.revision);
  expect((await update(winner.id, undo)).ok).toBe(true);
  expect((await update(winner.id, tick)).status).toBe(409);
  expect(await history()).toEqual(before);
});

it('shares stock across lists, finishes a smaller amount and keeps the rest open even after a retry', async () => {
  const first = await start(stock, 6);
  const second = await start(stock, 4);
  const key = randomUUID();
  expect((await update(first, mark(stock.id, 3), key)).ok).toBe(true);
  expect((await update(first, mark(stock.id, 3), key)).ok).toBe(true);
  expect((await update(second, mark(stock.id, 4))).status).toBe(409);
  expect((await update(second, mark(stock.id, 2))).ok).toBe(true);
  expect((await app.thing(stock.id)).quantity).toBe(6);
  const action = { kind: 'in_use' } as const;
  const { version } = await preview(first, 2, action);
  const change = { kind: 'finish', revision: 2, action, version };
  const finishKey = randomUUID();
  expect((await update(first, change, finishKey)).ok).toBe(true);
  expect((await update(first, change, finishKey)).ok).toBe(true);
  expect((await app.thing(stock.id)).quantity).toBe(3);
  expect(await read(first)).toMatchObject({
    closedAt: null, entries: [{ requested: 3, gathered: 0 }], finishes: [{ marks: [{ quantity: 3, by: 'demo' }] }],
  });
  expect((await update(first, { kind: 'undo', revision: 3 })).ok).toBe(true);
  expect((await app.thing(stock.id)).quantity).toBe(6);
  expect(await read(first)).toMatchObject({ entries: [{ requested: 6, gathered: 3, markedBy: 'demo' }], finishes: [] });
});

it('blocks stale finishes, closes completed lists and rolls the whole move back on undo', async () => {
  const id = await start();
  const place = await app.add({ type: 'location', name: 'Desk' });
  await update(id, mark(asset.id, 1));
  const action = { kind: 'move', to: place.id } as const;
  const { version } = await preview(id, 2, action);
  const finish = { kind: 'finish', revision: 2, version, action };
  expect((await update(id, { kind: 'close', revision: 2 })).status).toBe(409);
  await add({ id }, { id: stock.id, quantity: 1 });
  expect((await update(id, finish)).status).toBe(409);
  const entry = (await read(id)).entries.find((entry) => entry.id === stock.id)!;
  await update(id, { kind: 'remove', id: stock.id, revision: entry.revision });
  expect((await update(id, { ...finish, revision: 4 })).ok).toBe(true);
  expect((await app.thing(asset.id)).parent).toBe(place.id);
  expect(await read(id)).toMatchObject({ closedAt: expect.any(Number), entries: [], finishes: [{ actor: 'demo' }] });
  expect((await add({ id }, { id: bin.id, quantity: 1 })).status).toBe(409);
  expect((await update(id, { kind: 'undo', revision: 5 })).ok).toBe(true);
  expect((await app.thing(asset.id)).parent).toBe(bin.id);
  expect(await read(id)).toMatchObject({ closedAt: null, entries: [{ gathered: 1 }] });
});

it('can finish without inventory changes and hides old closed lists from the index', async () => {
  const id = await start();
  const before = await history();
  await update(id, mark(asset.id, 1));
  const action = { kind: 'nothing' } as const;
  const { version } = await preview(id, 2, action);
  expect((await update(id, { kind: 'finish', action, version, revision: 2 })).ok).toBe(true);
  expect(await history()).toEqual(before);
  await app.db.run('UPDATE pick_lists SET closed_at = 1 WHERE id = ?', id);
  expect(await app.get(lists)).toEqual([]);
  expect((await read(id)).finishes[0]!.marks[0]!.name).toBe('Cable');
});

it('rejects sold things, out-of-range quantities and invalid entries without adding the rest of a batch', async () => {
  await app.act(asset.id, 'liquidate', { state: 'sold' });
  const target = { name: 'Later' };
  expect((await add(target, { id: stock.id, quantity: 1 }, { id: asset.id, quantity: 1 })).status).toBe(409);
  expect((await add(target, { id: stock.id, quantity: 7 })).status).toBe(409);
  expect((await add(target, { id: bin.id, quantity: 2 })).status).toBe(409);
  expect((await add(target, { id: stock.id, quantity: 0 })).status).toBe(400);
  expect(await app.get(lists)).toEqual([]);
});
it('previews a loan only if everything inside a bin can go along', async () => {
  const id = await start(bin);
  await update(id, mark(bin.id, 1));
  await app.act(asset.id, 'pick', { inUse: true });
  const query = new URLSearchParams({ revision: '2', kind: 'lend', borrower: 'Ali' });
  const refusal = await app.request(`${lists}/${id}/preview?${query}`);
  expect(refusal.status).toBe(409);
  expect(await refusal.text()).toMatch(/Check Cable.* inside/);
  await app.move(asset.id, bin.id);
  expect((await app.request(`${lists}/${id}/preview?${query}`)).status).toBe(200);
});
