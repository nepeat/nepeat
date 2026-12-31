import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Order } from '../src/shared/orders.js';
import type { Thing } from '../src/shared/types.js';
import { SERVER, startApp, type TestApp } from './helpers.js';

let app: TestApp;
let other: TestApp['db'];
let save: (path: string, input: unknown, key: string) => Promise<Response>;

beforeEach(async () => {
  app = await startApp();
  other = SERVER ? app.connect() : app.db;
  const pods = [app.open(), app.open({ db: other })];
  let turn = 0;
  save = (path, input, key) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify(input),
    }, pods[turn++ % pods.length]);
});

afterEach(async () => {
  if (SERVER) await other.close();
  await app.close();
});

it('recognizes a repeated sale even after it was undone, but not a different sale', async () => {
  const item = await app.add({ name: 'Meter' });
  const path = `/api/things/${item.id}/liquidate`;
  const key = randomUUID();
  const sale = () => save(path, { state: 'sold', priceCents: 500 }, key);
  expect((await sale()).status).toBe(200);
  expect((await sale()).status).toBe(200);
  expect((await save(path, { state: 'sold', priceCents: 600 }, key)).status).toBe(409);
  const { history } = await app.detail(item.id);
  expect(history.filter(({ type }) => type === 'liquidated')).toHaveLength(1);
  const undo = randomUUID();
  for (let i = 0; i < 2; i++) expect((await save(`${path}/undo`, { event: history[0]!.id }, undo)).status).toBe(204);
  expect((await sale()).status).toBe(200);
  expect(await app.thing(item.id)).toEqual(item);
});

it('recognizes a repeated deletion after the item has disappeared', async () => {
  const item = await app.add({ name: 'Duplicate meter' });
  const key = randomUUID();
  const remove = (id: string, requestId: string) => app.request(`/api/things/${id}`, {
    method: 'DELETE', headers: { 'idempotency-key': requestId },
  });
  expect((await remove(item.code, key)).status).toBe(204);
  expect((await remove(item.code, key)).status).toBe(204);
  expect((await remove(item.code, randomUUID())).status).toBe(404);
  const other = await app.add({ name: 'Original meter' });
  expect((await remove(other.code, key)).status).toBe(409);
  expect(await app.thing(other.id)).toEqual(other);
});

it('gives concurrent retries one ID and still allows a second identical thing', async () => {
  const key = randomUUID();
  const input = { name: 'Drill', product: { name: 'Tool', another: true } };
  const add = (id: string) => save('/api/things', input, id);
  const responses = await Promise.all([add(key), add(key), add(key)]);
  expect(responses.map((response) => response.status)).toEqual([201, 201, 201]);
  const things = await Promise.all(responses.map((response) => response.json() as Promise<Thing>));
  const [{ id }] = things as [Thing, ...Thing[]];
  expect(things.map((thing) => thing.id)).toEqual([id, id, id]);
  expect((await app.detail(id)).history).toHaveLength(1);
  expect(await app.get('/api/products')).toHaveLength(1);
  expect((await save('/api/things', { name: 'Saw' }, key)).status).toBe(409);
  expect(((await (await add(randomUUID())).json()) as Thing).id).not.toBe(id);
});

it('does not consume the key on a failed save or recreate a deleted thing', async () => {
  const key = randomUUID();
  const holder = await app.add({ name: 'Toolbox' });
  const add = () => save('/api/things', { name: 'Tape roll', parent: holder.id }, key);
  expect((await add()).status).toBe(409);
  await app.send('PATCH', `/api/things/${holder.code}`, { holdsThings: true });
  const added = await add();
  expect(added.status).toBe(201);
  expect((await app.send('DELETE', `/api/things/${((await added.json()) as Thing).code}`)).status).toBe(204);
  expect((await add()).ok).toBe(false);
  expect(await app.search('Tape roll')).toEqual([]);
});

it('applies each stock adjustment once and returns the current quantity on retry', async () => {
  const { code } = await app.add({ type: 'consumable', name: 'Tape', quantity: 4 });
  const pick = randomUUID();
  const restock = randomUUID();
  const path = `/api/things/${code}`;
  expect((await save(`${path}/pick`, { take: 2 }, pick)).status).toBe(200);
  expect((await save(`${path}/restock`, { add: 1 }, pick)).status).toBe(409);
  expect((await save(`${path}/restock`, { add: 1 }, restock)).status).toBe(200);
  expect(await (await save(`${path}/pick`, { take: 2 }, pick)).json()).toMatchObject({ quantity: 3 });
  expect(await (await save(`${path}/restock`, { add: 1 }, restock)).json()).toMatchObject({ quantity: 3 });
  expect((await app.detail(code)).history).toHaveLength(3);
});

it.each([true, false])('finishes two bursts on exit even when the earlier request arrives first: %s', async (first) => {
  const { code } = await app.add({ type: 'consumable', name: 'Tape', quantity: 0 });
  const path = `/api/things/${code}`;
  const key = randomUUID();
  const both = [{ by: 1, key }, { by: -1, key: randomUUID() }];
  const add = () => save(`${path}/restock`, { add: 1 }, key);
  const flush = () => save(`${path}/stock`, both, randomUUID());
  expect((await (first ? add() : flush())).status).toBe(200);
  expect((await (first ? flush() : add())).status).toBe(200);
  expect(await (await flush()).json()).toMatchObject({ quantity: 0 });
  const { history } = await app.detail(code);
  expect(history.map(({ type }) => type)).toEqual(['picked', 'restocked', 'added']);
});

it('does not return a partial batch when a saved shelf has been deleted or resized', async () => {
  const key = randomUUID();
  const replay = () => save('/api/shelves', { count: 2, tiers: 2, name: 'Test rack' }, key);
  const [rack] = (await (await replay()).json()) as Thing[];
  expect((await app.send('PATCH', `/api/things/${rack!.code}`, { tiers: 3 })).status).toBe(200);
  expect((await replay()).status).toBe(409);
  expect((await app.send('DELETE', `/api/things/${rack!.code}`)).status).toBe(204);
  expect((await replay()).status).toBe(409);
});

it('creates and receives an order only once even when both responses go missing', async () => {
  const into = await app.add({ name: 'Tote', type: 'bin' });
  const input = {
    seller: null, orderNumber: null, purchaseDate: null, paymentDate: null,
    shippingAddress: null, billingAddress: null, currency: null, totalMinor: null,
    taxMinor: null, shippingMinor: null, fees: [],
    lines: [{ description: 'Tools', quantity: 3, unitMinor: null, lineMinor: null, productId: null }],
  };
  const key = randomUUID();
  expect((await save('/api/orders', input, key)).status).toBe(201);
  const order = await (await save('/api/orders', input, key)).json() as Order;
  expect(await app.get('/api/orders')).toHaveLength(1);
  const receipt = randomUUID();
  const receive = () => save(`/api/orders/${order.id}/lines/${order.lines[0]!.id}/receive`,
    { as: 'asset', name: 'Drill', parent: into.id }, receipt);
  expect((await receive()).status).toBe(201);
  expect(await (await receive()).json()).toEqual((await app.search('Drill'))[0]);
  expect((await app.get<Order>(`/api/orders/${order.id}`)).lines[0]!.received).toBe(1);
  expect(await app.search('Drill')).toHaveLength(1);
});
