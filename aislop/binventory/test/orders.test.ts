import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDirectory } from '../src/server/directory.js';
import { addOrderFile, removeOrder } from '../src/server/orders.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { parseMoney } from '../src/shared/money.js';
import { tagged } from '../src/shared/names.js';
import { checkTotal, landedUnitMinor, lineAmounts, sumOf, type Order, type OrderInput, type OrderSummary } from '../src/shared/orders.js';
import type { CountedProduct, Overview, Thing } from '../src/shared/types.js';
import { ask, newLogin } from './crossing-data.js';
import { NOTHING, startApp, type TestApp } from './helpers.js';
import { JPEG, withMetadata } from './photos.js';

let app: TestApp;
let shelf: Thing;
beforeEach(async () => {
  app = await startApp();
  shelf = await app.add({ type: 'bin', name: 'Shelf' });
});
afterEach(() => app.close());

const CARD = { vendor: 'Example', name: 'Network card', model: 'NC-2', partNumbers: ['0ABCDE'] };
const ORDER: OrderInput = {
  seller: 'example-surplus',
  orderNumber: '00-12345-67890',
  purchaseDate: '2025-05-06',
  paymentDate: null,
  billingAddress: null,
  shippingAddress: 'Sam Sample\n1 Invented Street\nSampletown',
  currency: 'EUR',
  taxMinor: 12_000,
  shippingMinor: 9000,
  totalMinor: 141_000,
  fees: [],
  lines: [{ description: 'Example NC-2 network card 0ABCDE', quantity: 15, unitMinor: null, lineMinor: 120_000, productId: null }],
};

const read = async <T>(response: Response) => {
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
  return (await response.json()) as T;
};
const create = async (more: Partial<OrderInput> = {}) => read<Order>(await app.send('POST', '/api/orders', { ...ORDER, ...more }));
const order = (id: number) => app.get<Order>(`/api/orders/${id}`);
const pathOf = ({ id, lines }: Order, line = 0) => `/api/orders/${id}/lines/${lines[line]!.id}`;
const receive = (to: Order, body: object, line = 0) => app.send('POST', `${pathOf(to, line)}/receive`, body);
const receiveUnit = async (to: Order, serialNumber: string, more = {}) =>
  (await read<{ code: string }>(await receive(to, { as: 'asset', name: 'Network card', parent: shelf.id, serialNumber, ...more }))).code;
const errorOf = async (response: Response) => [response.status, ((await response.json()) as { error: string }).error];
const serial = (index: number) => `NC2-${String(index).padStart(4, '0')}`;

it.each(['receive', 'things'])('checks a lost %s reply without repeating the booking or accepting a stale second device', async (action) => {
  const bought = await create();
  const key = crypto.randomUUID();
  const item = await app.add({ name: 'Spare card' });
  const input = action === 'receive' ? { as: 'asset', parent: shelf.id, serialNumber: serial(1) } : { thing: item.id };
  const save = (request: string, body: object) => app.request(`${pathOf(bought)}/${action}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': request },
    body: JSON.stringify({ ...body, basis: bought.deleteVersion }),
  });
  const check = () => app.request(`/api/orders/${bought.id}`, { headers: { 'idempotency-key': key } }).then(read<Order & { receipt?: string }>);
  expect(await check()).not.toHaveProperty('receipt');
  const [during, response] = await Promise.all([check(), save(key, input)]);
  expect(response.status).toBe(201);
  expect(during.receipt).toBe(during.lines[0]!.arrivals[0]?.id);
  expect(during.deleteVersion === bought.deleteVersion).toBe(!during.receipt);
  expect((await save(key, input)).status).toBe(201);
  const other = action === 'receive' ? input : { thing: (await app.add({ name: 'Another card' })).id };
  expect((await save(crypto.randomUUID(), other)).status).toBe(409);
  const result = await check();
  expect(result.lines[0]!.received).toBe(1);
  expect(result.receipt).toBe(result.lines[0]!.arrivals[0]!.id);
  expect(await order(bought.id)).not.toHaveProperty('receipt');
  await app.send('DELETE', `${pathOf(bought)}/things/${result.receipt}`);
  expect(await check()).toHaveProperty('receipt', null);
});

it('does not add two partial quantities for the same state of a line', async () => {
  const bought = await create();
  const stock = await app.add({ type: 'consumable', name: 'Ties', quantity: 4 });
  const add = () => receive(bought, { as: 'restock', thing: stock.id, quantity: 2, basis: bought.deleteVersion });
  expect((await Promise.all([add(), add()])).map(({ status }) => status).sort()).toEqual([201, 409]);
  expect((await app.thing(stock.id)).quantity).toBe(6);
  expect((await order(bought.id)).lines[0]!.received).toBe(2);
});

it('uses the type another device chose on the line and rejects conflicting receipts atomically', async () => {
  const bought = await create();
  await receiveUnit(bought, serial(1), { product: CARD });
  const second = await receiveUnit(bought, serial(2), { product: null });
  expect((await app.thing(second)).product).toMatchObject(CARD);
  const stale = await receive(bought, {
    as: 'asset', name: 'Lamp', parent: shelf.id, serialNumber: serial(3),
    product: { ...CARD, name: 'Desk light', model: 'DL-5', partNumbers: [] },
  });
  expect(stale.status).toBe(409);
  expect(await app.scan(serial(3))).toEqual([]);
  expect((await order(bought.id)).lines[0]).toMatchObject({ received: 2, product: CARD });
  expect(await app.get('/api/products')).toHaveLength(1);
});

it('refuses a new batch and a restock on a line that received an asset', async () => {
  const bought = await create();
  await receiveUnit(bought, serial(1));
  const stock = await app.add({ type: 'consumable', name: 'Cable', quantity: 4 });
  const batch = await receive(bought, { as: 'consumable', parent: shelf.id, quantity: 2 });
  const restock = await receive(bought, { as: 'restock', thing: stock.id, quantity: 2 });
  expect([batch.status, restock.status]).toEqual([409, 409]);
  expect((await app.thing(shelf.id)).contentCount).toBe(1);
  expect((await app.thing(stock.id)).quantity).toBe(4);
  expect((await order(bought.id)).lines[0]!.received).toBe(1);
});

it('refuses to receive or link an asset on a line that received a quantity', async () => {
  const bought = await create();
  await read(await receive(bought, { as: 'consumable', parent: shelf.id, quantity: 2 }));
  const card = await app.add({ name: 'Spare card' });
  const unit = await receive(bought, { as: 'asset', parent: shelf.id, serialNumber: serial(1) });
  const link = await app.send('POST', `${pathOf(bought)}/things`, { thing: card.id });
  expect([unit.status, link.status]).toEqual([409, 409]);
  expect(await app.scan(serial(1))).toEqual([]);
  expect((await order(bought.id)).lines[0]!.received).toBe(2);
});

it('does not discard a link made after an asset was opened for deletion', async () => {
  const bought = await create();
  const card = await app.add({ name: 'Network card' });
  const { deleteVersion } = await app.detail(card.code);
  expect((await app.send('POST', `${pathOf(bought)}/things`, { thing: card.id })).status).toBe(201);
  expect((await app.send('DELETE', `/api/things/${card.code}?version=${deleteVersion}`)).status).toBe(409);
  expect((await order(bought.id)).lines[0]!.received).toBe(1);
});

it('receives several whose serial number is unknown, and tells them from one without a number', async () => {
  const bought = await create();
  for (const typed of ['unknown', 'Unknown', '']) await receiveUnit(bought, typed);
  const { arrivals } = (await order(bought.id)).lines[0]!;
  expect(arrivals.map(({ serialNumber, serialUnknown }) => [serialNumber, serialUnknown])).toEqual([['', true], ['', true], ['', false]]);
});

it('receives an order for 15 in two sittings, with one that was already there', async () => {
  const owned = await app.add({ name: 'My old network card', serialNumber: serial(0), parent: shelf.id, seller: 'Someone', priceCents: 500 });
  const bought = await create();
  expect(bought.lines).toMatchObject([{ quantity: 15, unitMinor: 8000, lineMinor: 120_000, received: 0, arrivals: [] }]);

  for (let index = 1; index <= 6; index += 1) await receiveUnit(bought, serial(index), index === 1 ? { product: CARD } : {});
  expect((await order(bought.id)).lines[0]).toMatchObject({ received: 6, product: CARD });

  await read(await app.send('POST', `${pathOf(bought)}/things`, { thing: owned.id }));
  expect((await order(bought.id)).lines[0]!.received).toBe(7);

  for (let index = 7; index <= 14; index += 1) await receiveUnit(bought, serial(index));
  const [line] = (await order(bought.id)).lines;
  expect(line!.received).toBe(15);
  expect(line!.arrivals.map(({ serialNumber }) => serialNumber).sort()).toEqual(Array.from({ length: 15 }, (_, index) => serial(index)));
  expect(await errorOf(await receive(bought, { as: 'asset', name: 'Network card', parent: shelf.id }))).toEqual([409, 'All 15 have already arrived']);
  expect(await app.search('network card')).toHaveLength(15);
  expect((await app.thing(shelf.code)).contentCount).toBe(15);

  const [card] = await app.scan(serial(3));
  const { orders, thing } = await app.detail(card!.code);
  expect(orders).toEqual([
    {
      id: bought.id,
      line: line!.id,
      seller: 'example-surplus',
      orderNumber: '00-12345-67890',
      purchaseDate: '2025-05-06',
      currency: 'EUR',
      unitMinor: 8000,
    },
  ]);
  expect(thing).toMatchObject({ priceCents: null, seller: '' });
  expect(await app.thing(owned.code)).toMatchObject({ name: 'My old network card', seller: 'Someone', priceCents: 500, currency: 'USD' });
});

it('does not count what is expected as something in the house', async () => {
  await create({ lines: [{ ...ORDER.lines[0]!, description: 'Unseen gadget' }] });
  expect(await app.search('gadget')).toEqual([]);
  expect((await app.thing(shelf.code)).contentCount).toBe(0);
  const { places, lists } = await app.get<Overview>('/api/overview');
  expect(places).toHaveLength(1);
  expect(Object.values(lists).every((count) => count === 0)).toBe(true);
  expect(await app.metrics()).toContain('binventory_items{type="asset",state="active"} 0');
});

it('adds nothing when a unit is one too many', async () => {
  const bought = await create({ lines: [{ ...ORDER.lines[0]!, quantity: 1 }] });
  await receiveUnit(bought, 'A-1');
  expect((await receive(bought, { as: 'asset', name: 'Card', parent: shelf.id, serialNumber: 'A-2' })).status).toBe(409);
  expect(await app.scan('A-2')).toEqual([]);
  expect((await receive(bought, { as: 'asset', name: 'Card', serialNumber: 'A-2' })).status).toBe(400);
});

it('links an asset to one line only, and lets go of it again', async () => {
  const bought = await create();
  const card = await app.add({ name: 'Card' });
  const { id, code } = card;
  const link = (thing: string) => app.send('POST', `${pathOf(bought)}/things`, { thing });
  expect((await link(id)).status).toBe(201);
  expect(await errorOf(await link(id))).toEqual([409, `${tagged(card)} already belongs to an order`]);
  expect(await errorOf(await link(shelf.id))).toEqual([409, `${tagged(shelf)} is not an asset`]);
  expect((await link(NOTHING)).status).toBe(404);

  expect((await app.send('DELETE', `${pathOf(bought)}/things/${code}`)).status).toBe(200);
  expect((await app.detail(code)).orders).toEqual([]);
  expect((await order(bought.id)).lines[0]!.received).toBe(0);
  expect((await app.send('DELETE', `${pathOf(bought)}/things/${code}`)).status).toBe(404);
});

it('forgets a thing that was deleted as a mistake, and keeps one that was sold', async () => {
  const bought = await create();
  const mistake = await receiveUnit(bought, 'A-1');
  const sold = await receiveUnit(bought, 'A-2');
  await app.send('DELETE', `/api/things/${mistake}`);
  await app.act(sold, 'liquidate', { state: 'sold', priceCents: 9000, currency: 'EUR' });
  expect((await order(bought.id)).lines[0]).toMatchObject({ received: 1, arrivals: [{ code: sold }] });
  expect(await app.thing(sold)).toMatchObject({ soldPriceCents: 9000, soldCurrency: 'EUR' });
});

it('adds consumables to the quantity, and takes them out again', async () => {
  const bought = await create({ lines: [{ description: 'Batteries', quantity: 20, unitMinor: 50, lineMinor: null, productId: null }] });
  const { id, code } = await read<Thing>(await receive(bought, { as: 'consumable', name: 'Batteries', parent: shelf.id, quantity: 8 }));
  expect(await app.thing(code)).toMatchObject({ type: 'consumable', quantity: 8, parent: shelf.id });
  await read(await receive(bought, { as: 'restock', thing: id, quantity: 10 }));
  expect((await app.thing(code)).quantity).toBe(18);
  expect((await order(bought.id)).lines[0]).toMatchObject({ received: 18, arrivals: [{ code, quantity: 18 }] });
  expect(await errorOf(await receive(bought, { as: 'restock', thing: id, quantity: 3 }))).toEqual([409, 'Only 2 of 20 are still expected']);
  expect((await app.thing(code)).quantity).toBe(18);

  await app.act(code, 'pick', { take: 5 });
  await read(await app.send('DELETE', `${pathOf(bought)}/things/${code}`));
  expect((await app.thing(code)).quantity).toBe(0);
  expect((await order(bought.id)).lines[0]!.received).toBe(0);

  const tape = await app.add({ type: 'consumable', name: 'Tape', level: 'low' });
  await read(await receive(bought, { as: 'restock', thing: tape.id, quantity: 1 }));
  expect((await app.thing(tape.code)).level).toBe('plenty');
  expect((await receive(bought, { as: 'restock', thing: shelf.id, quantity: 1 })).status).toBe(409);
});

it('adds a delivery to undated stock and unlinks it without changing other lots or sightings', async () => {
  const bought = await create();
  const lot = { number: 'BOX-T', date: '2030-01', quantity: 12, kind: 'expires' } as const;
  const { id } = await app.add({ name: 'Masks', type: 'consumable', lots: [lot] });
  await read(await receive(bought, { as: 'restock', thing: id, quantity: 3 }));
  const received = await app.thing(id);
  expect(received).toMatchObject({ quantity: 15, lots: [lot, { number: '', date: '', quantity: 3 }] });
  expect((await app.send('DELETE', `${pathOf(bought)}/things/${id}?quantity=3`)).ok).toBe(true);
  expect(await app.thing(id)).toMatchObject({ quantity: 12, lots: [lot, { quantity: 0 }], lastSeenAt: received.lastSeenAt });
});

it('corrects the quantity without counting an unlink as a sighting', async () => {
  const bought = await create();
  const { id, code } = await app.add({ type: 'consumable', name: 'Clips', quantity: 4, parent: shelf.id });
  await read(await receive(bought, { as: 'restock', thing: id, quantity: 3 }));
  await app.count(shelf.code, []);
  const before = await app.thing(code);
  expect(before.sighting).toBe('unverified');
  await read(await app.send('DELETE', `${pathOf(bought)}/things/${code}`));
  expect(await app.thing(code)).toMatchObject({ quantity: 4, sighting: 'unverified', lastSeenAt: before.lastSeenAt });
});

it('edits an order, but not against what has arrived', async () => {
  const cable = { description: 'Cable', quantity: 2, unitMinor: 300, lineMinor: 600, productId: null };
  const bought = await create({ fees: [{ name: 'Handling', amountMinor: 250 }], lines: [ORDER.lines[0]!, cable] });
  await receiveUnit(bought, 'A-1');
  await receiveUnit(bought, 'A-2');
  const [cards, cables] = bought.lines.map(({ id, description, quantity, unitMinor, lineMinor }) => ({
    id, description, quantity, unitMinor, lineMinor, productId: null,
  }));
  const save = (more: Partial<OrderInput>) => app.send('PUT', `/api/orders/${bought.id}`, { ...ORDER, lines: [cards!, cables!], ...more });

  expect(await errorOf(await save({ lines: [cables!] }))).toEqual([
    409,
    'Something has arrived for “Example NC-2 network card 0ABCDE”. Unlink it before you remove the line.',
  ]);
  expect((await save({ lines: [{ ...cards!, quantity: 1 }] })).status).toBe(409);
  expect(await order(bought.id)).toMatchObject({ fees: [{ name: 'Handling' }], lines: [{ quantity: 15 }, { quantity: 2 }] });

  const discount = { name: 'Coupon', amountMinor: -500 };
  const next = await read<Order>(await save({ paymentDate: '2025-05-07', fees: [discount], lines: [{ ...cable, description: 'New' }, cards!] }));
  expect(next).toMatchObject({ paymentDate: '2025-05-07', fees: [discount], lines: [{ description: 'New' }, { id: cards!.id, received: 2 }] });
  expect(next.lines).toHaveLength(2);
});

it('accepts a lost order edit reply without accepting a new stale edit', async () => {
  const bought = await create();
  const input = { ...ORDER, version: bought.version, seller: 'Card shop' };
  const key = crypto.randomUUID();
  const save = (requestId: string) => app.request(`/api/orders/${bought.id}`, {
    method: 'PUT', headers: { 'content-type': 'application/json', 'idempotency-key': requestId }, body: JSON.stringify(input),
  });
  const saved = await read<Order>(await save(key));
  expect(await read(await save(key))).toEqual(saved);
  expect((await save(crypto.randomUUID())).status).toBe(409);
});

it('refuses a stale edit instead of dropping the lines and fees another device added', async () => {
  const bought = await create();
  await receiveUnit(bought, serial(1));
  const lines = [{ ...ORDER.lines[0]!, id: bought.lines[0]!.id }];
  const save = (changes: Partial<OrderInput>) =>
    app.send('PUT', `/api/orders/${bought.id}`, { ...ORDER, version: bought.version, lines, ...changes });
  const fees = [{ name: 'Packing', amountMinor: 200 }];
  const saved = await read<Order>(await save({ fees, lines: [...lines, { ...ORDER.lines[0]!, description: 'Cable' }] }));
  expect(saved.version).not.toEqual(bought.version);
  expect((await save({ seller: 'Changed' })).status).toBe(409);
  expect(await order(bought.id)).toEqual(saved);
});

it('rejects duplicate line IDs, inconsistent prices and totals outside the range of a price', async () => {
  const bought = await create();
  const line = { ...ORDER.lines[0]!, id: bought.lines[0]!.id };
  const save = (lines: OrderInput['lines']) => app.send('PUT', `/api/orders/${bought.id}`, { ...ORDER, lines });
  expect((await save([line, { ...line, description: 'Cable' }])).status).toBe(400);
  expect((await save([{ ...line, quantity: 1_000_000, lineMinor: null, unitMinor: 1_000_000_000_000 }])).status).toBe(400);
  expect((await save([{ ...line, quantity: 3, lineMinor: 1000, unitMinor: 500 }])).status).toBe(400);
  expect(await order(bought.id)).toEqual(bought);
  expect((await save([{ ...line, quantity: 3, lineMinor: 1000, unitMinor: 333 }])).status).toBe(200);
});

const receipt = () => {
  const file = new Blob(['%PDF-1.7 invented']);
  return { name: 'receipt.pdf', contentType: 'application/pdf', size: file.size, body: file.stream() };
};

it('checks the file type of an order receipt and records the size of the saved photo', async () => {
  const { id } = await create();
  const path = `/api/orders/${id}/files`;
  const body = withMetadata(JPEG);
  const send = (type: string) => app.request(path, {
    method: 'POST', headers: { 'content-type': type, 'content-length': String(body.length) }, body,
  });
  expect((await send('application/pdf')).status).toBe(415);
  const file = await read<{ id: string }>(await send('image/jpeg'));
  expect((await order(id)).files).toMatchObject([{ id: file.id, size: JPEG.length }]);
  const saved = await app.request(`${path}/${file.id}`);
  expect(saved.headers.get('content-length')).toBe(String(JPEG.length));
  expect(await saved.bytes()).toEqual(JPEG);
});

it('drops a file whose order disappeared during the upload', async () => {
  const { id } = await create();
  const store = openDirectory(app.directory);
  const put = store.put;
  store.put = async (key, file) => {
    await put(key, file);
    await removeOrder({ db: app.db, now: Date.now(), userId: 1 }, store, id);
  };
  await expect(addOrderFile({ db: app.db, now: Date.now(), userId: 1 }, store, id, receipt())).rejects.toMatchObject({ status: 404 });
  expect(await store.list('files/')).toEqual([]);
});

it('keeps both files if one was uploaded after the order was opened for deletion', async () => {
  const { id } = await create();
  const store = openDirectory(app.directory);
  const upload = () => addOrderFile({ db: app.db, now: Date.now(), userId: 1 }, store, id, receipt());
  await upload();
  const before = await order(id);
  await upload();
  expect((await app.send('DELETE', `/api/orders/${id}?version=${before.deleteVersion}`)).status).toBe(409);
  const { files } = await order(id);
  expect(files).toHaveLength(2);
  expect((await store.list('files/')).map(({ key }) => key).sort()).toEqual(files.map(({ id }) => `files/${id}`).sort());
});

it('retries a lost unlink reply only for its sender and never subtracts a later delivery', async () => {
  const bought = await create();
  const { id } = await app.add({ type: 'consumable', name: 'Clips', quantity: 4 });
  const stock = () => receive(bought, { as: 'restock', thing: id, quantity: 3 });
  await read(await stock());
  const headers = { 'idempotency-key': crypto.randomUUID() };
  const path = `${pathOf(bought)}/things/${id}?quantity=`;
  const unlink = (quantity = 3) => app.request(path + quantity, { method: 'DELETE', headers });
  const saved = await read<Order>(await unlink());
  expect(await read(await unlink())).toEqual(saved);
  expect((await unlink(2)).status).toBe(409);
  const { userId, loginId } = await newLogin(app, 'Robin');
  await app.db.run("INSERT INTO members (household_id, user_id, role, joined_at) VALUES (1, ?, 'member', 2)", userId);
  const cookie = sessionCookie(await createSession(app.db, loginId));
  expect((await ask(app.open(), cookie, 'DELETE', path + 3, undefined, { headers })).status).toBe(404);
  await read(await stock());
  expect((await unlink()).status).toBe(200);
  expect((await order(bought.id)).lines[0]!.received).toBe(3);
  expect((await app.thing(id)).quantity).toBe(7);
});

it('never subtracts an arrival that was not shown when unlinking', async () => {
  const bought = await create();
  const { id, code } = await app.add({ type: 'consumable', name: 'Clips', quantity: 4 });
  const stock = () => receive(bought, { as: 'restock', thing: id, quantity: 3 });
  await read(await stock());
  const before = await order(bought.id);
  await read(await stock());
  const unlink = (quantity: number) => app.send('DELETE', `${pathOf(bought)}/things/${code}?quantity=${quantity}`);
  expect((await unlink(3)).status).toBe(409);
  expect((await app.send('DELETE', `/api/orders/${bought.id}?version=${before.deleteVersion}`)).status).toBe(409);
  expect((await app.thing(code)).quantity).toBe(10);
  expect((await order(bought.id)).lines[0]!.received).toBe(6);
  expect((await app.send('PATCH', `/api/things/${code}`, { level: 'out' })).status).toBe(409);
  expect((await app.send('PATCH', `/api/things/${code}`, { type: 'asset' })).status).toBe(409);
  expect((await unlink(6)).status).toBe(200);
  expect((await app.thing(code)).quantity).toBe(4);
  expect((await app.send('PATCH', `/api/things/${code}`, { level: 'out' })).status).toBe(200);
});

it('deletes an order with its files and keeps what arrived', async () => {
  const bought = await create();
  const code = await receiveUnit(bought, 'A-1');
  const body = '%PDF-1.7 invented';
  const upload = await app.request(`/api/orders/${bought.id}/files?name=receipt.pdf`, {
    method: 'POST',
    headers: { 'content-type': 'application/pdf', 'content-length': String(body.length) },
    body,
  });
  const { id } = await read<{ id: string }>(upload);
  const path = `/api/orders/${bought.id}/files/${id}`;
  expect((await order(bought.id)).files).toEqual([{ id, name: 'receipt.pdf', contentType: 'application/pdf', size: body.length }]);
  expect(await (await app.request(path)).text()).toBe(body);
  expect((await app.request(`/files/${id}`)).status).toBe(404);
  expect((await app.request(`/api/orders/999/files/${id}`)).status).toBe(404);

  expect((await app.send('DELETE', `/api/orders/${bought.id}`)).status).toBe(204);
  expect((await app.request(path)).status).toBe(404);
  expect((await app.request(`/api/orders/${bought.id}`)).status).toBe(404);
  expect(await app.detail(code)).toMatchObject({ orders: [], thing: { serialNumber: 'A-1' } });
  expect(await app.get<OrderSummary[]>('/api/orders')).toEqual([]);
});

it('shows the addresses on the order and nowhere else', async () => {
  const logged = [vi.spyOn(console, 'error'), vi.spyOn(console, 'log')].map((spy) => spy.mockImplementation(() => undefined));
  const bought = await create({ billingAddress: 'Billing Person\nInvented Street' });
  const code = await receiveUnit(bought, 'A-1');
  expect(bought).toMatchObject({ billingAddress: 'Billing Person\nInvented Street', shippingAddress: ORDER.shippingAddress });
  expect(await app.search('invented')).toEqual([]);
  expect(await app.search('sampletown')).toEqual([]);
  const elsewhere = await Promise.all(
    ['/api/orders', `/api/things/${code}`, '/api/history', '/api/overview'].map(async (path) => (await app.request(path)).text()),
  );
  for (const text of [...elsewhere, await app.metrics()]) expect(text).not.toMatch(/invented street|sampletown/i);

  // A row that the database refuses, as a mistake in the code would cause.
  await app.db.run("UPDATE orders SET billing_address = 'Invented Street'").catch(() => undefined);
  const refused = await app.db.run("INSERT INTO orders (billing_address, created_at) VALUES ('Invented Street', NULL)").catch((error: unknown) => error);
  expect(JSON.stringify({ ...(refused as object), message: String(refused) })).not.toContain('Invented');
  expect(JSON.stringify(logged.map((spy) => spy.mock.calls))).not.toContain('Invented');
  vi.restoreAllMocks();
});

it('refuses prices without a currency and a currency that does not exist', async () => {
  const send = (more: Partial<OrderInput>) => app.send('POST', '/api/orders', { ...ORDER, ...more });
  expect(await errorOf(await send({ currency: null }))).toEqual([400, 'currency: Choose the currency of the prices']);
  expect((await send({ currency: 'EURO' })).status).toBe(400);
  expect((await send({ lines: [] })).status).toBe(400);
  const free = { ...ORDER.lines[0]!, lineMinor: null };
  const bare = await create({ currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, seller: ' ', lines: [free] });
  expect(bare).toMatchObject({ currency: null, seller: null });
});

it('lists orders with how much of them has arrived', async () => {
  const older = await create({ purchaseDate: '2024-01-02' });
  const newer = await create({ lines: [{ ...ORDER.lines[0]!, quantity: 3 }, { ...ORDER.lines[0]!, description: 'More', quantity: 2 }] });
  await receiveUnit(newer, 'A-1');
  expect(await app.get<OrderSummary[]>('/api/orders')).toMatchObject([
    { id: newer.id, description: 'Example NC-2 network card 0ABCDE', lines: 2, quantity: 5, received: 1, totalMinor: 141_000 },
    { id: older.id, lines: 1, quantity: 15, received: 0 },
  ]);
});

it('keeps the order when its type is deleted', async () => {
  const product = await read<CountedProduct>(await app.send('POST', '/api/products', CARD));
  const bought = await create({ lines: [{ ...ORDER.lines[0]!, productId: product.id }] });
  expect(bought.lines[0]!.product).toMatchObject(CARD);
  expect((await app.send('DELETE', `/api/products/${product.id}`)).status).toBe(204);
  expect((await order(bought.id)).lines[0]).toMatchObject({ product: null, description: 'Example NC-2 network card 0ABCDE' });
  expect((await app.send('POST', '/api/orders', { ...ORDER, lines: [{ ...ORDER.lines[0]!, productId: product.id }] })).status).toBe(404);
});

it('keeps the currency with the price of a thing', async () => {
  const plain = await app.add({ name: 'Lamp', priceCents: 1999 });
  expect(plain).toMatchObject({ priceCents: 1999, currency: 'USD', soldCurrency: 'USD' });
  const { code } = await app.add({ name: 'Lens', priceCents: 14_000, currency: 'EUR' });
  await app.send('PATCH', `/api/things/${code}`, { name: 'Old lens' });
  expect(await app.thing(code)).toMatchObject({ name: 'Old lens', priceCents: 14_000, currency: 'EUR' });
  expect((await app.send('POST', '/api/things', { name: 'Lens', currency: 'XYZ' })).status).toBe(400);
});

it('works out the cost per item, alone and with everything else shared out', () => {
  const line = { quantity: 15, unitMinor: null, lineMinor: 120_000 };
  const cheap = { quantity: 3, unitMinor: null, lineMinor: 1000 };
  expect(lineAmounts(line)).toEqual({ unitMinor: 8000, lineMinor: 120_000 });
  expect(lineAmounts(cheap)).toEqual({ unitMinor: 333, lineMinor: 1000 });
  expect(lineAmounts({ quantity: 4, unitMinor: 250, lineMinor: null })).toEqual({ unitMinor: 250, lineMinor: 1000 });

  const amounts = { taxMinor: 12_000, shippingMinor: 9000, totalMinor: null, fees: [{ amountMinor: -1000 }], lines: [line] };
  expect(sumOf(amounts)).toBe(140_000);
  expect(landedUnitMinor(amounts, line)).toBe(9333);
  expect(landedUnitMinor({ ...amounts, totalMinor: 141_000 }, line)).toBe(9400);
  const two = { ...amounts, fees: [], taxMinor: 12_100, shippingMinor: 0, lines: [line, cheap] };
  expect([landedUnitMinor(two, line), landedUnitMinor(two, cheap)]).toEqual([8800, 367]);
  expect(checkTotal(amounts)).toBeNull();
  expect(checkTotal({ ...amounts, totalMinor: 140_000 })?.result).toBe('right');
  expect(checkTotal({ ...amounts, totalMinor: 128_000 })?.result).toBe('tax included');
  expect(checkTotal({ ...amounts, totalMinor: 141_000 })).toEqual({ sum: 140_000, total: 141_000, result: 'wrong' });
  expect(sumOf({ ...amounts, lines: [line, { quantity: 1, unitMinor: null, lineMinor: null }] })).toBeNull();
});

it('keeps decimal and grouping separators distinct and rounds half a minor unit consistently', () => {
  expect(parseMoney('12,50', 'EUR')).toBe(1250);
  expect(parseMoney('1.234,50', 'EUR')).toBe(123450);
  expect(parseMoney('1,234.50', 'USD')).toBe(123450);
  expect(parseMoney('1,234', 'JPY')).toBe(1234);
  expect(parseMoney('1,234', 'KWD')).toBe(1234);
  expect(parseMoney('1.005', 'USD')).toBe(101);
  expect(parseMoney('-1.005', 'USD')).toBe(-101);
  expect(parseMoney('1.2.3', 'USD')).toBeNull();
  const line = { quantity: 1, unitMinor: 29, lineMinor: 29 };
  const other = { quantity: 1, unitMinor: 71, lineMinor: 71 };
  expect(landedUnitMinor({ lines: [line, other], taxMinor: null, shippingMinor: null, fees: [], totalMinor: 50 }, line)).toBe(15);
  const large = { quantity: 1, unitMinor: null, lineMinor: 499_999_999_990 };
  const order = { lines: [large, large], taxMinor: 1, shippingMinor: null, fees: [], totalMinor: null };
  expect(landedUnitMinor(order, large)).toBe(499_999_999_991);
});
