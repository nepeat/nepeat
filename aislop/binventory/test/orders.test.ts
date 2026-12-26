import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { checkTotal, landedUnitMinor, lineAmounts, sumOf, type Order, type OrderInput, type OrderSummary } from '../src/shared/orders.js';
import type { CountedProduct, Overview, Thing } from '../src/shared/types.js';
import { startApp, type TestApp } from './helpers.js';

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
  (await read<{ code: string }>(await receive(to, { as: 'asset', name: 'Network card', parent: shelf.code, serialNumber, ...more }))).code;
const errorOf = async (response: Response) => [response.status, ((await response.json()) as { error: string }).error];
const serial = (index: number) => `NC2-${String(index).padStart(4, '0')}`;

it('receives an order for 15 in two sittings, with one that was already there', async () => {
  const owned = await app.add({ name: 'My old card', serialNumber: serial(0), parent: shelf.code, seller: 'Someone', priceCents: 500 });
  const bought = await create();
  expect(bought.lines).toMatchObject([{ quantity: 15, unitMinor: 8000, lineMinor: 120_000, received: 0, arrivals: [] }]);

  for (let index = 1; index <= 6; index += 1) await receiveUnit(bought, serial(index), index === 1 ? { product: CARD } : {});
  expect((await order(bought.id)).lines[0]).toMatchObject({ received: 6, product: CARD });

  await read(await app.send('POST', `${pathOf(bought)}/things`, { thing: owned.code }));
  expect((await order(bought.id)).lines[0]!.received).toBe(7);

  for (let index = 7; index <= 14; index += 1) await receiveUnit(bought, serial(index));
  const [line] = (await order(bought.id)).lines;
  expect(line!.received).toBe(15);
  expect(line!.arrivals.map(({ serialNumber }) => serialNumber).sort()).toEqual(Array.from({ length: 15 }, (_, index) => serial(index)));
  expect(await errorOf(await receive(bought, { as: 'asset', name: 'Card', parent: shelf.code }))).toEqual([409, 'All 15 have already arrived']);
  expect(await app.search('card')).toHaveLength(15);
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
  expect(await app.thing(owned.code)).toMatchObject({ name: 'My old card', seller: 'Someone', priceCents: 500, currency: 'USD' });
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
  expect((await receive(bought, { as: 'asset', name: 'Card', parent: shelf.code, serialNumber: 'A-2' })).status).toBe(409);
  expect(await app.scan('A-2')).toEqual([]);
  expect((await receive(bought, { as: 'asset', name: 'Card', serialNumber: 'A-2' })).status).toBe(400);
});

it('links an asset to one line only, and lets go of it again', async () => {
  const bought = await create();
  const { code } = await app.add({ name: 'Card' });
  const link = (thing: string) => app.send('POST', `${pathOf(bought)}/things`, { thing });
  expect((await link(code)).status).toBe(201);
  expect(await errorOf(await link(code))).toEqual([409, 'Card already belongs to an order']);
  expect(await errorOf(await link(shelf.code))).toEqual([409, 'Shelf is not an asset']);
  expect((await link('ITM-0404')).status).toBe(404);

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
  const { code } = await read<{ code: string }>(await receive(bought, { as: 'consumable', name: 'Batteries', parent: shelf.code, quantity: 8 }));
  expect(await app.thing(code)).toMatchObject({ type: 'consumable', quantity: 8, parent: shelf.code });
  await read(await receive(bought, { as: 'restock', thing: code, quantity: 10 }));
  expect((await app.thing(code)).quantity).toBe(18);
  expect((await order(bought.id)).lines[0]).toMatchObject({ received: 18, arrivals: [{ code, quantity: 18 }] });
  expect(await errorOf(await receive(bought, { as: 'restock', thing: code, quantity: 3 }))).toEqual([409, 'Only 2 of 20 are still expected']);
  expect((await app.thing(code)).quantity).toBe(18);

  await app.act(code, 'pick', { take: 5 });
  await read(await app.send('DELETE', `${pathOf(bought)}/things/${code}`));
  expect((await app.thing(code)).quantity).toBe(0);
  expect((await order(bought.id)).lines[0]!.received).toBe(0);

  const tape = await app.add({ type: 'consumable', name: 'Tape', level: 'low' });
  await read(await receive(bought, { as: 'restock', thing: tape.code, quantity: 1 }));
  expect((await app.thing(tape.code)).level).toBe('plenty');
  expect((await receive(bought, { as: 'restock', thing: shelf.code, quantity: 1 })).status).toBe(409);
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
