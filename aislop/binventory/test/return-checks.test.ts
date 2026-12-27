import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ReturnOrder } from '../src/shared/return-checks.js';
import type { Overview } from '../src/shared/types.js';
import { startApp, type TestApp } from './helpers.js';
import { bought, purchase } from './return-fixture.js';

let app: TestApp;
let bin: string;
beforeEach(async () => {
  app = await startApp();
  bin = (await app.add({ type: 'bin', name: 'Studio' })).id;
});
afterEach(() => app.close());

const day = '2027-01-01';
const onDay = async <T>(path: string, date: string) =>
  (await app.request(path, { headers: { 'x-local-day': date } })).json() as Promise<T>;
const overview = async (date = day) => (await onDay<Overview>('/api/overview', date)).returns;
const open = (date = day) => onDay<ReturnOrder[]>('/api/return-checks', date);

it('leaves undated orders and their things alone, and never invents tests for unreceived units', async () => {
  const undated = await bought(app);
  const unit = await undated.receive(bin, 'Willow-A');
  await bought(app, day);
  const order = await undated.read();
  expect(order).not.toHaveProperty('checks');
  expect(order).not.toHaveProperty('returnBy');
  expect((await app.detail(unit.id)).orders[0]).not.toHaveProperty('check');
  expect(await open()).toEqual([]);
  expect(await overview()).toBeUndefined();
  const guessed = { arrival: 1, version: '0'.repeat(64), result: 'passed' };
  expect((await app.send('POST', `${undated.path}/checks`, guessed)).status).toBe(409);
  expect((await app.send('POST', '/api/orders', { ...purchase, returnBy: '2027-02-29' })).status).toBe(400);
  expect((await undated.change(day)).ok).toBe(true);
  expect((await undated.read()).checks).toHaveLength(1);
  expect((await undated.change()).ok).toBe(true);
  expect((await undated.read()).returnBy).toBe(day);
});

it('orders attention by the local last day, follows moves, and keeps resolved and expired results', async () => {
  const later = await bought(app, '2027-01-02');
  const now = await bought(app, day);
  const unit = await now.receive(bin, 'Willow-A');
  await now.receive(bin, 'Willow-B');
  await later.receive(bin, 'Willow-C');
  const place = await app.add({ type: 'bin', name: 'Listening room' });
  expect((await app.move(unit.code, place.id)).ok).toBe(true);
  expect(await overview()).toEqual({ orders: 2, first: day });
  const orders = await open();
  expect(orders.map(({ id }) => id)).toEqual([now.order.id, later.order.id]);
  expect(orders[0]?.checks).toMatchObject([
    { result: 'untested', units: [{ serialNumber: 'Willow-A', path: [{ name: 'Listening room' }] }] },
    { result: 'untested', units: [{ serialNumber: 'Willow-B', path: [{ name: 'Studio' }] }] },
  ]);
  expect((await now.mark('problem', '  Left input is silent  ')).status).toBe(204);
  expect((await now.mark('passed', undefined, 1)).status).toBe(204);
  expect((await open())[0]?.checks).toMatchObject([{ result: 'problem', by: 'demo', at: expect.any(Number), note: 'Left input is silent' }]);
  expect(await overview('2027-01-02')).toEqual({ orders: 1, first: '2027-01-02' });
  expect(await open('2027-01-03')).toEqual([]);
  expect(await overview('2027-01-03')).toBeUndefined();
  expect((await app.detail(unit.id)).orders[0]?.check).toMatchObject({ result: 'problem', returnBy: day });
  expect((await now.mark('passed')).ok).toBe(true);
  expect(await overview()).toEqual({ orders: 1, first: '2027-01-02' });
  expect((await now.mark('untested')).ok).toBe(true);
  expect((await now.read()).checks?.[0]).toMatchObject({ result: 'untested', note: null, by: 'demo' });
  expect((await now.change(null)).ok).toBe(true);
  expect((await now.read()).checks).toBeUndefined();
  expect((await app.detail(unit.id)).orders[0]?.check).toBeUndefined();
  expect(await overview()).toEqual({ orders: 1, first: '2027-01-02' });
});

it('checks once, guards stale or unrelated saves, and never changes the item, stock, history or sale list', async () => {
  const first = await bought(app, day);
  const other = await bought(app, day);
  const unit = await first.receive(bin, 'Willow-A');
  await app.act(unit.code, 'liquidate', { state: 'for_sale' });
  const before = await app.thing(unit.code);
  expect(before.state).toBe('for_sale');
  const history = await app.get('/api/history');
  const order = await first.read();
  const { arrival, version } = order.checks![0]!;
  const input = { arrival, version, result: 'problem', note: 'Hum' };
  const path = `${first.path}/checks`;
  expect((await app.send('POST', `${other.path}/checks`, input)).status).toBe(409);
  for (const note of ['', '  ', 'Broken\njack', 'A'.repeat(301)]) {
    expect((await app.send('POST', path, { ...input, note })).status).toBe(400);
  }
  const headers = { 'content-type': 'application/json', 'idempotency-key': randomUUID() };
  const save = () => app.request(path, { method: 'POST', headers, body: JSON.stringify(input) });
  expect((await save()).status).toBe(204);
  const saved = await first.read();
  expect((await first.mark('passed')).ok).toBe(true);
  expect((await save()).status).toBe(204);
  expect((await app.send('POST', path, input)).status).toBe(409);
  expect(saved.version).toBe(order.version);
  expect(saved.deleteVersion).not.toBe(order.deleteVersion);
  expect((await first.read()).checks![0]?.result).toBe('passed');
  expect(await app.thing(unit.code)).toEqual(before);
  expect(await app.get('/api/history')).toEqual(history);
  expect((await app.send('DELETE', `${first.line}/things/${unit.id}`)).ok).toBe(true);
  expect(await app.db.all('SELECT arrival FROM return_checks')).toEqual([]);
  expect((await app.send('POST', `${first.line}/things`, { thing: unit.id })).ok).toBe(true);
  expect((await first.read()).checks![0]?.result).toBe('untested');
});

it('shares one check across received quantities and reopens it when more arrive without hiding an open problem', async () => {
  const order = await bought(app, day);
  const first = await order.receive(bin, 2);
  expect((await order.mark('passed')).ok).toBe(true);
  expect(await overview()).toBeUndefined();
  const second = await order.receive(bin, 1);
  expect((await order.read()).checks).toMatchObject([{ result: 'untested', units: [{ quantity: 2 }, { quantity: 1 }] }]);
  expect((await order.mark('problem', 'Wrong plugs')).ok).toBe(true);
  await order.receive(bin, 1);
  expect((await open())[0]?.checks).toMatchObject([{ result: 'problem', note: 'Wrong plugs' }]);
  for (const { id, quantity } of [first, second]) {
    const detail = await app.detail(id);
    expect(detail.orders[0]?.check).toMatchObject({ result: 'problem', note: 'Wrong plugs' });
    expect(detail.thing.quantity).toBe(quantity);
  }
  expect((await order.mark('passed')).ok).toBe(true);
  expect(await overview()).toBeUndefined();
  expect((await app.send('DELETE', order.path)).status).toBe(204);
  expect(await app.db.all('SELECT arrival FROM return_checks')).toEqual([]);
});
