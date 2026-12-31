import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { inHousehold, startHousehold } from '../src/server/households.js';
import { createProduct, removeProduct, updateProduct } from '../src/server/products.js';
import { PAGE_HEADER } from '../src/shared/changes.js';
import { productInput } from '../src/shared/inputs.js';
import type { Order, OrderInput } from '../src/shared/orders.js';
import type { ActivityEvent, Product, SubjectEvent } from '../src/shared/types.js';
import { save, startAssistant, type Assistant } from './assistant.js';
import { SERVER, type TestApp } from './helpers.js';

let app: TestApp;
let assistant: Assistant;
let close: () => Promise<void>;
beforeEach(async () => { ({ app, assistant, close } = await startAssistant()); });
afterEach(() => close());

const line = { description: 'Light meter', quantity: 1, unitMinor: 300, lineMinor: 300, productId: null };
const purchase: OrderInput = {
  seller: 'Shop', orderNumber: 'AB-9', currency: 'USD', purchaseDate: null, paymentDate: null,
  billingAddress: null, shippingAddress: 'Sample Lane', taxMinor: null, shippingMinor: null, totalMinor: 300,
  lines: [line], fees: [],
};
const order = async () => (await app.send('POST', '/api/orders', purchase)).json() as Promise<Order>;
const type = async (name = 'Meter') => (await app.send('POST', '/api/products', { name })).json() as Promise<Product>;
const history = (path = '/api') => app.get<SubjectEvent[]>(`${path}/history`);

it('records real changes to a purchase without arrivals, not a retry, a stale edit or a no-op', async () => {
  const bought = await order();
  const path = `/api/orders/${bought.id}`;
  expect(await history(path)).toEqual([]);
  const next = { ...purchase, seller: 'Market', shippingAddress: 'Garden Street', totalMinor: 625,
    lines: [{ ...line, id: bought.lines[0]!.id, quantity: 2, lineMinor: 600 }], fees: [{ name: 'Handling', amountMinor: 25 }] };
  const headers = { 'content-type': 'application/json', 'idempotency-key': randomUUID() };
  const submit = () => app.request(path, { method: 'PUT', headers, body: JSON.stringify({ ...next, version: bought.version }) });
  expect((await submit()).status).toBe(200);
  expect((await submit()).status).toBe(200);
  expect((await app.send('PUT', path, next)).status).toBe(200);
  expect((await app.send('PUT', path, { ...purchase, version: bought.version })).status).toBe(409);
  expect(await history(path)).toMatchObject([{ subject: 'order', actor: 'demo', at: expect.any(Number), changes: [
    { field: 'Seller', before: 'Shop', after: 'Market' },
    { field: 'Shipping address', before: 'Hidden', after: 'Hidden' },
    { field: 'Total', before: '$3.00', after: '$6.25' },
    { field: 'Line 1 quantity', before: '1', after: '2' },
    { field: 'Line 1 total', before: '$3.00', after: '$6.00' },
    { field: 'Fee 1', before: '', after: 'Handling' },
    { field: 'Fee 1 amount', before: '', after: '$0.25' },
  ] }]);
  expect(JSON.stringify(await app.db.all('SELECT detail FROM subject_events ORDER BY id'))).not.toMatch(/Sample Lane|Garden Street/);
  expect(await history()).toMatchObject([{ subject: 'order', title: 'Market AB-9' }]);
  expect(await (await app.request('/api/history', { headers: { [PAGE_HEADER]: 'previous' } })).json()).toEqual([]);
});

it('keeps one general entry per deletion and no dead links, even without any things', async () => {
  const bought = await order();
  const made = await type();
  const path = `/api/products/${made.id}`;
  expect(await history(path)).toEqual([]);
  expect((await app.send('PUT', path, { name: 'Gauge' })).ok).toBe(true);
  expect(await history(path)).toMatchObject([{ changes: [{ field: 'Name', before: 'Meter', after: 'Gauge' }] }]);
  for (const url of [path, `/api/orders/${bought.id}`]) {
    const headers = { 'idempotency-key': randomUUID() };
    for (let i = 0; i < 2; i++) expect((await app.request(url, { method: 'DELETE', headers })).status).toBe(204);
    expect(await history(url)).toEqual([]);
  }
  expect(await history()).toMatchObject([
    { subject: 'order', title: 'Shop AB-9', deleted: true, exists: false, actor: 'demo' },
    { subject: 'type', title: 'Gauge', deleted: true, exists: false },
    { subject: 'type', title: 'Gauge', deleted: false, exists: false },
  ]);
});

it('records automatic names on their things, leaves custom names alone and does not flood History', async () => {
  const first = await app.add({ product: { name: 'Meter', vendor: 'Acme' } });
  const id = first.product!.id;
  const other = await app.add({ name: 'Meter', product: { id } });
  const custom = await app.add({ name: 'Desk', product: { id } });
  const path = `/api/products/${id}`;
  expect((await app.send('PUT', path, { name: 'Gauge', vendor: 'Acme', partNumbers: ['M-10'] })).ok).toBe(true);
  for (const thing of [first, other]) {
    expect((await app.detail(thing.id)).history[0]).toMatchObject({ type: 'edited', detail: { viaType: true,
      changes: [{ field: 'Name', before: thing.name, after: 'Acme Gauge' }] } });
  }
  expect((await app.detail(custom.id)).history).toHaveLength(1);
  expect(await app.get('/api/history?activity=edits')).toMatchObject([{ subject: 'type' }]);
  expect(await history()).toHaveLength(4);
  expect((await app.send('DELETE', path)).status).toBe(409);
  expect(await history(path)).toHaveLength(1);
});

it('credits the assistant when receiving sets a line type and extends its part numbers', async () => {
  const bought = await order();
  const made = await type();
  const place = await app.add({ name: 'Desk', type: 'location' });
  const result = await assistant('receive', { order: bought.id, line: bought.lines[0]!.id, place: place.code, ...save(),
    things: [{ name: 'Meter', product: { id: made.id, partNumbers: ['M-10'] } }] });
  expect(result.error).toBeUndefined();
  expect(await history(`/api/orders/${bought.id}`)).toMatchObject([{ actor: 'demo via Workbench', changes: [{ field: 'Line 1 type' }] }]);
  expect(await history(`/api/products/${made.id}`)).toMatchObject([{ actor: 'demo via Workbench',
    changes: [{ field: 'Part numbers', before: '', after: 'M-10' }] }]);
});

it('masks private values before storage, through renames, later saves and deletion', async () => {
  const secret = randomUUID();
  const item = await app.add({ product: { name: 'Meter' }, factoryLogin: { password: secret },
    attributes: [{ name: 'UniFi setup code', type: 'text', value: 'ABc123', keepAnyway: true }] });
  const path = `/api/products/${item.product!.id}`;
  expect((await app.send('PUT', path, { name: secret, vendor: 'ABc123', model: 'MT:EXAMPLE' })).ok).toBe(true);
  const bought = await order();
  const url = `/api/orders/${bought.id}`;
  const next = { ...purchase, seller: secret, orderNumber: 'ABc123', lines: [{ ...line, description: `iLO factory defaults, ${secret}` }] };
  expect((await app.send('PUT', url, next)).ok).toBe(true);
  expect((await app.send('PATCH', `/api/things/${item.id}`, { factoryLogin: null })).ok).toBe(true);
  expect((await app.send('PUT', path, { name: 'Gauge' })).ok).toBe(true);
  expect((await app.send('DELETE', url)).ok).toBe(true);
  const stored = JSON.stringify(await app.db.all('SELECT detail FROM subject_events UNION ALL SELECT detail FROM events ORDER BY detail'));
  expect(stored).toContain('Hidden');
  for (const text of [secret, 'ABc123', 'MT:EXAMPLE']) expect(stored).not.toContain(text);
  expect(JSON.stringify(await history(path))).not.toContain('hiddenFields');
});

it('pages in save order across both ID sequences, including many edits after one thing', async () => {
  const made = await type();
  const path = `/api/products/${made.id}`;
  await app.send('PUT', path, { name: 'First' });
  await app.add({ name: 'Anchor' });
  for (let i = 0; i < 51; i++) await app.send('PUT', path, { name: `Meter ${i}` });
  const recent = await history();
  expect(recent).toHaveLength(50);
  expect(recent[0]!.title).toBe('Meter 50');
  expect(await history(path)).toHaveLength(20);
  const older = await app.get<ActivityEvent[]>(`/api/history?before=${recent.at(-1)!.id}`);
  expect(older).toMatchObject([{ title: 'Meter 0' }, { type: 'added' }, { title: 'First' }]);
  expect(await app.get(`/api/history?before=${older[1]!.id}`)).toEqual(older.slice(2));
  expect(await app.get('/api/history?activity=others')).toEqual([]);
  expect(await app.get('/api/history?activity=mine')).toEqual(recent);
});

it('does not rewrite the remaining lines or fees when the first one is removed', async () => {
  const input = { ...purchase, lines: [line, { ...line, description: 'Lamp' }, { ...line, description: 'Plug' }],
    fees: [{ name: 'Handling', amountMinor: 25 }, { name: 'Packing', amountMinor: 30 }] };
  const bought = await (await app.send('POST', '/api/orders', input)).json() as Order;
  const path = `/api/orders/${bought.id}`;
  const lines = bought.lines.slice(1).map(({ id, description }) => ({ ...line, id, description }));
  const keep = { ...input, fees: input.fees.slice(1), lines };
  expect((await app.send('PUT', path, keep)).ok).toBe(true);
  const [removed] = await history(path);
  expect(removed!.changes!.map(({ field }) => field)).toEqual([
    'Removed fee 1', 'Removed fee 1 amount', 'Removed line 1', 'Removed line 1 quantity', 'Removed line 1 price', 'Removed line 1 total',
  ]);
  expect((await app.send('PUT', path, { ...keep, lines: lines.toReversed() })).ok).toBe(true);
  expect((await history(path))[0]!.changes).toEqual([{ field: 'Line order', before: '2, 1', after: '1, 2' }]);
});

it('does not treat a number attribute as a password when extending a type', async () => {
  const { id } = await type();
  await app.add({ product: { id, partNumbers: ['M-10'] }, attributes: [{ name: 'Ports', type: 'number', value: '1' }] });
  expect(await history(`/api/products/${id}`)).toMatchObject([{ changes: [{ field: 'Part numbers', before: '', after: 'M-10' }] }]);
});

it('remembers which fields were private when a login or code disappears before the first edit', async () => {
  const secret = randomUUID();
  const unit = await app.add({ product: { name: secret }, factoryLogin: { password: secret },
    attributes: [{ name: 'UniFi setup code', type: 'text', value: 'ABc123', keepAnyway: true }] });
  const bought = await (await app.send('POST', '/api/orders', { ...purchase, seller: 'ABc123' })).json() as Order;
  const id = (await app.detail(unit.id)).attributes.find(({ name }) => name === 'UniFi setup code')!.id;
  expect((await app.send('PATCH', `/api/things/${unit.id}`, { factoryLogin: null, attributes: [{ id, value: null }] })).ok).toBe(true);
  const path = `/api/products/${unit.product!.id}`;
  expect(await history(path)).toEqual([]);
  expect(await app.get('/api/history?activity=edits')).not.toContainEqual(expect.objectContaining({ subject: expect.any(String) }));
  expect((await app.send('PUT', path, { name: 'Gauge' })).ok).toBe(true);
  expect((await app.send('DELETE', `/api/orders/${bought.id}`)).ok).toBe(true);
  const stored = JSON.stringify(await app.db.all('SELECT detail FROM subject_events UNION ALL SELECT detail FROM events ORDER BY detail'));
  expect(stored).not.toContain(secret);
  expect(stored).not.toContain('ABc123');
  expect(await history(path)).toMatchObject([{ changes: [{ field: 'Name', before: 'Hidden' }] }]);
});

it.skipIf(!SERVER)('keeps the journal and its storage charge in the current home', async () => {
  const { db } = app;
  const home = await startHousehold(db, 'Orchard', 1);
  await inHousehold(home, async () => {
    const actor = { db, userId: 1, now: Date.now() };
    const made = await createProduct(actor, productInput.parse({ name: 'Orchard meter' }));
    await updateProduct(actor, made.id, productInput.parse({ name: 'Orchard gauge' }));
    await removeProduct(actor, made.id);
    expect(await db.all('SELECT subject_id FROM subject_events ORDER BY id')).toEqual([{ subject_id: made.id }, { subject_id: made.id }]);
    expect(await db.first(`SELECT 1 AS counted FROM pg_class WHERE oid = 'subject_events'::regclass
      AND relnamespace = current_schema()::regnamespace AND relkind = 'r' AND pg_total_relation_size(oid) > 0`)).toBeTruthy();
  });
  expect(await history()).toEqual([]);
  expect(await db.all('SELECT id FROM subject_events ORDER BY id')).toEqual([]);
});
