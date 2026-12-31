import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { undoFlow } from '../src/server/flow.js';
import type { FlowInput, FlowResult } from '../src/shared/flow.js';
import type { Order, OrderInput } from '../src/shared/orders.js';
import type { Thing } from '../src/shared/types.js';
import { NOTHING, SERVER, SETTINGS, startApp, type TestApp } from './helpers.js';

const PPID = 'XX0ABCDE7403141P0A1B';
const PRODUCT = { vendor: 'Example', name: 'Card', model: 'NC-12', partNumbers: ['0ABCDE'] };
const LINE = { description: 'Spare card', quantity: 2, unitMinor: null, lineMinor: null, productId: null };
const ORDER: OrderInput = {
  seller: null, orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null,
  shippingAddress: null, currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [],
  lines: [LINE, { ...LINE, description: 'Batteries', quantity: 6 }],
};

let app: TestApp;
let bin: Thing;
let order: Order;
const path = (target = order) => `/api/orders/${target.id}/flow`;
const current = () => app.get<Order>(`/api/orders/${order.id}`);
const read = async <T = FlowResult>(response: Response): Promise<T> => {
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
  return await response.json() as T;
};
const create = async (lines = ORDER.lines) => read<Order>(await app.send('POST', '/api/orders', { ...ORDER, lines }));
const target = (line = 0, to = order) => ({ line: to.lines[line]!.id, version: to.version!, parent: bin.id });
const asset = (serialNumber: string, identifiers: string[] = []) =>
  ({ ...target(), as: 'asset', serialNumber, identifiers } satisfies FlowInput);
const batch = (quantity: number) => ({ ...target(1), as: 'consumable', quantity } satisfies FlowInput);
const post = (input: object, key: string = randomUUID(), url = path(), pod?: ReturnType<TestApp['open']>) =>
  app.request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': key },
    body: JSON.stringify(input),
  }, pod);
const undo = (requestId: string, key: string = randomUUID(), to = order) => post({ requestId }, key, `${path(to)}/undo`);

beforeEach(async () => {
  app = await startApp();
  bin = await app.add({ type: 'bin', name: 'Tote' });
  order = await create();
});
afterEach(() => app.close());

it('requires a key on each operation, a real unit number or a positive count, and a valid destination', async () => {
  expect((await app.send('POST', path(), asset('SN-1'))).status).toBe(400);
  expect((await app.send('POST', `${path()}/undo`, { requestId: randomUUID() })).status).toBe(400);
  expect((await post(asset('SN-1'), 'bad')).status).toBe(400);
  for (const input of [asset(''), asset('unknown'), asset(' - '), batch(0), batch(0.5), { ...batch(1), as: 'restock' }]) {
    expect((await post(input)).status).toBe(400);
  }
  const item = await app.add({ name: 'Not a place' });
  expect((await post({ ...asset('SN-1'), parent: item.id })).status).toBe(409);
  expect((await post({ ...asset('SN-1'), link: item.id })).status).toBe(409);
  expect((await post(asset(bin.code))).status).toBe(409);
  expect((await post(asset(`itm-${NOTHING.slice(0, 6)}`))).status).toBe(409);
  expect((await current()).lines[0]!.received).toBe(0);
  expect(await app.scan('SN-1')).toEqual([]);
});

it('guards a partial quantity against the same count on another device, without blocking retries', async () => {
  const key = randomUUID();
  const input = { ...batch(2), received: 0 };
  const first = await read(await post(input, key));
  expect((await read(await post(input, key))).thing.id).toBe(first.thing.id);
  expect((await post(input)).status).toBe(409);
  expect((await current()).lines[1]!.received).toBe(2);
  expect((await post({ ...input, received: 2 })).status).toBe(201);
  expect((await current()).lines[1]!.received).toBe(4);
});

it('receives a food lot exactly once with the order count and can undo just that batch', async () => {
  const lot = { number: 'DEMO-3', date: '2029-08', kind: 'best_by' } as const;
  const input = { ...batch(3), foodLot: lot };
  expect((await post({ ...input, foodLot: { ...lot, date: '2029-02-29' } })).status).toBe(400);
  expect((await post({ ...input, foodLot: { ...lot, quantity: 7 } })).status).toBe(400);
  const key = randomUUID();
  const receipt = await read(await post(input, key));
  expect(await read(await post(input, key))).toEqual(receipt);
  expect((await post({ ...input, foodLot: { ...lot, number: 'DEMO-4' } }, key)).status).toBe(409);
  expect(await app.thing(receipt.thing.id)).toMatchObject({
    food: true, quantity: 3, parent: bin.id, lots: [{ ...lot, quantity: 3 }],
  });
  const other = await read(await post(input));
  expect(other.thing.id).not.toBe(receipt.thing.id);
  expect((await current()).lines[1]!.received).toBe(6);
  expect((await undo(key)).ok).toBe(true);
  expect((await current()).lines[1]!.received).toBe(3);
  expect((await app.detail(bin.id)).contents.map(({ id }) => id)).toEqual([other.thing.id]);
});

it('uses the line type and never takes a shared product number for a unit', async () => {
  const product = await read<{ id: number }>(await app.send('POST', '/api/products', PRODUCT));
  order = await create(ORDER.lines.map((line) => ({ ...line, productId: product.id })));
  for (const code of ['0-abcde', 'NC12', '036000291452', '4006381333931', '900-9X999-0001-ST0']) {
    expect((await post(asset(code))).status).toBe(409);
  }
  expect((await post(asset('SN-2', ['0ABCDE']))).status).toBe(409);
  const unit = await read(await post(asset(`${PPID}A04`, ['other-1', PPID])));
  const stock = await read(await post(batch(4)));
  expect(unit).toMatchObject({ status: 'received', serialNumber: PPID, quantity: 1, parent: { id: bin.id, code: bin.code, name: bin.name } });
  expect(await app.thing(unit.thing.id)).toMatchObject({ product: PRODUCT, name: 'Example Card', identifiers: ['other-1'] });
  expect(await app.thing(stock.thing.id)).toMatchObject({ product: null, type: 'consumable', name: 'Example Card', quantity: 4 });
  expect((await current()).lines.map(({ received }) => received)).toEqual([1, 4]);
});

it('receives a piece without inventing a maker serial and rejects product numbers in its place', async () => {
  const az = 'AZ:TESTUNIT0123456789ABCDEFGH';
  const gtin = '00087654321095';
  const gs1 = `(01)${gtin}(21)TESTUNIT89`;
  const product = await read<{ id: number }>(await app.send('POST', '/api/products', {
    ...PRODUCT, partNumbers: ['087654321095', 'B0TEST1234'],
  }));
  order = await create([{ ...LINE, productId: product.id }]);
  for (const input of [asset(az), asset(gs1), asset('', ['NOT-A-LABEL']), asset('', [az, gs1])]) {
    expect((await post(input)).status).toBe(400);
  }
  for (const code of ['B0TEST1234', 'https://www.amazon.com/dp/B0TEST1234', 'X00TEST123', '(01)00087654321118(21)OTHER']) {
    expect((await post(code.startsWith('(') ? asset('', [code]) : asset(code))).status).toBe(409);
  }
  for (const [raw, identifier] of [[az.toLowerCase(), az], [`01${gtin}21TESTUNIT89`, gs1]] as const) {
    const received = await read(await post(asset('', [raw])));
    expect(received).toMatchObject({ status: 'received', serialNumber: '', quantity: 1 });
    expect(await app.thing(received.thing.id)).toMatchObject({ serialNumber: '', identifiers: [identifier], product: { id: product.id } });
    expect(await read(await post(asset('', [identifier])))).toMatchObject({ status: 'duplicate', thing: received.thing });
  }
  expect((await current()).lines[0]!.received).toBe(2);
});

it('compares a piece only with the barcodes of its line, and takes a serial number that could be an ISBN', async () => {
  const product = await read<{ id: number }>(await app.send('POST', '/api/products', { ...PRODUCT, partNumbers: ['0123456045'] }));
  order = await create([{ ...LINE, productId: product.id }]);
  expect(await read(await post(asset('', ['(01)00087654321095(21)TESTUNIT89'])))).toMatchObject({ status: 'received' });
  expect(await read(await post(asset('0123456142')))).toMatchObject({ status: 'received', serialNumber: '0123456142' });
});

it('recognizes device links without storing setup codes and never saves an unknown URL as a unit', async () => {
  const link = 'https://qr.ui.com/A1B2/1/02AB34CD56EFK2MDRX0M6';
  expect((await post(asset(`${SETTINGS.publicUrl}/orders`))).status).toBe(409);
  expect((await post(asset('https://vendor.example.com/manual'))).status).toBe(409);
  expect((await post(asset('SN-1', ['https://vendor.example.com/manual']))).status).toBe(409);
  const unit = await read(await post(asset(link)));
  expect(unit.serialNumber).toBe('02AB34CD56EF');
  expect(await read(await post(asset('02:ab:34:cd:56:ef')))).toEqual({ ...unit, status: 'duplicate' });
  expect(JSON.stringify(await app.db.all('SELECT * FROM saved_requests'))).not.toContain('K2MDRX0M6');
});

it('keeps the kind of the first arrival when devices race to receive an asset and a consumable', async () => {
  const db = SERVER ? app.connect() : app.db;
  try {
    const units = asset('SN-1');
    const stock = { ...batch(1), ...target() };
    const results = await Promise.all([post(units), post(stock, randomUUID(), path(), app.open({ db }))]);
    expect(results.map(({ status }) => status).sort()).toEqual([201, 409]);
    const line = (await current()).lines[0]!;
    expect(line.received).toBe(1);
    expect((await post(line.arrivals[0]!.type === 'asset' ? stock : units)).status).toBe(409);
    expect((await app.thing(bin.id)).contentCount).toBe(1);
  } finally {
    if (SERVER) await db.close();
  }
});

it('serializes competing devices across lines and orders, matching any unit number and every PPID spelling', async () => {
  const other = await create();
  const db = SERVER ? app.connect() : app.db;
  try {
    const results = await Promise.all([
      post(asset(`${PPID}A04`, ['aa:bb:cc:dd:ee:ff'])),
      post({ ...asset('XX-0ABCDE-74031-41P-0A1B', ['AABBCCDDEEFF']), ...target(1, other) }, randomUUID(), path(other), app.open({ db })),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 201]);
    const first = await read(results[0]!);
    expect(await read(results[1]!)).toMatchObject({ thing: first.thing, serialNumber: PPID });
    const id = randomUUID();
    expect(await read(await post(asset('New', ['AA-BB-CC-DD-EE-FF']), id))).toMatchObject({ status: 'duplicate', thing: first.thing });
    expect(await read(await post(asset('aabbccddeeff')))).toMatchObject({ status: 'duplicate', thing: first.thing });
    expect(await read(await post(asset('Other', [PPID])))).toMatchObject({ status: 'duplicate', thing: first.thing });
    expect((await undo(id)).status).toBe(409);
    expect((await app.thing(bin.id)).contentCount).toBe(1);
    const counts = await app.get<{ received: number }[]>('/api/orders');
    expect(counts.map(({ received }) => received).sort()).toEqual([0, 1]);
  } finally {
    if (SERVER) await db.close();
  }
});

it('requires the exact current match to link, reports its actual place, and only unlinks that arrival on undo', async () => {
  const place = await app.add({ type: 'bin', name: 'Elsewhere' });
  const card = await app.add({ name: 'Mine', parent: place.id, serialNumber: 'Orig-1', seller: 'Sample', identifiers: ['NET-01'] });
  const other = await app.add({ name: 'Another', serialNumber: 'Orig-2' });
  const key = randomUUID();
  const input = asset(`${SETTINGS.publicUrl}/${card.code}`.toUpperCase());
  const offer = await read(await post(input, key));
  expect(offer).toMatchObject({ status: 'existing', parent: { id: place.id }, thing: { id: card.id }, serialNumber: 'Orig-1' });
  expect((await undo(key)).status).toBe(409);
  expect((await read(await post(asset(other.id)))).parent).toBeNull();
  expect((await post({ ...input, link: other.id })).status).toBe(409);
  expect((await post(asset('Orig-1', ['Orig-2']))).status).toBe(409);
  const link = { ...input, link: card.id };
  expect(await read(await post(link, key))).toEqual({ ...offer, status: 'linked' });
  expect(await read(await post(link, key))).toEqual({ ...offer, status: 'linked' });
  expect(await read(await post(asset('net01')))).toEqual({ ...offer, status: 'duplicate' });
  expect((await current()).lines[0]!.received).toBe(1);
  expect((await undo(key)).status).toBe(204);
  expect((await app.detail(card.id))).toMatchObject({ thing: card, orders: [], history: [{ type: 'added' }] });
  expect((await post(link)).status).toBe(201);
  expect((await undo(key)).status).toBe(409);
  expect((await current()).lines[0]!.received).toBe(1);
});

it('asks before it adds a unit whose number only differs by the S that a barcode has in front', async () => {
  const key = randomUUID();
  expect((await post(asset('SAB12CD'), key)).status).toBe(201);
  const refused = await post(asset('AB12CD', ['MAC-1']));
  expect(refused.status).toBe(409);
  expect(await refused.text()).toContain('SAB12CD, and barcodes can put an S in front');
  expect((await undo(key)).status).toBe(204);
  expect((await post(asset('AB12CD'))).status).toBe(201);
  expect((await post(asset('SAB12CD'))).status).toBe(409);
  await app.add({ name: 'Tagged', assetTag: '1234' });
  expect((await post(asset('S1234'))).status).toBe(201);
  expect((await current()).lines[0]!.received).toBe(2);
});

it('does not take something that is gone for something that is here', async () => {
  const card = await app.add({ name: 'Sold card', serialNumber: 'Old-1', parent: bin.id });
  await app.act(card.id, 'liquidate', { state: 'sold' });
  const refused = await post(asset('Old-1'));
  expect(refused.status).toBe(409);
  expect(await refused.text()).toContain('is recorded as gone');
  await app.move(card.id, bin.id);
  expect(await read(await post(asset('Old-1')))).toMatchObject({ status: 'existing', thing: { id: card.id } });
});

it('undoes a receipt after its bin was moved and its type got another part number', async () => {
  const product = await read<{ id: number }>(await app.send('POST', '/api/products', PRODUCT));
  order = await create(ORDER.lines.map((line) => ({ ...line, productId: product.id })));
  const key = randomUUID();
  const { thing } = await read(await post(asset(PPID), key));
  await app.move(bin.id, (await app.add({ type: 'location', name: 'Lab' })).id);
  await app.add({ name: 'Other card', product: { id: product.id, partNumbers: ['NC-12-B'] } });
  expect((await app.thing(thing.id)).product!.partNumbers).toContain('NC-12-B');
  expect((await undo(key)).status).toBe(204);
  expect(await app.scan(PPID)).toEqual([]);
});

it('refuses stale and mismatched lines and rolls back overages including simultaneous last units', async () => {
  const old = asset('First');
  const lines = [{ ...LINE, id: old.line, quantity: 1 }];
  order = await read<Order>(await app.send('PUT', `/api/orders/${order.id}`, { ...ORDER, lines }));
  expect((await post(old)).status).toBe(409);
  expect((await post({ ...asset('First'), line: (await create()).lines[0]!.id })).status).toBe(409);
  const results = await Promise.all([post(asset('First')), post(asset('Second'))]);
  expect(results.map(({ status }) => status).sort()).toEqual([201, 409]);
  const { arrivals } = (await current()).lines[0]!;
  expect(arrivals).toHaveLength(1);
  expect((await read(await post(asset(arrivals[0]!.serialNumber)))).status).toBe('duplicate');
  expect((await app.thing(bin.id)).contentCount).toBe(1);
});

it('retries receipt and undo once each, rejecting unrelated requests, actors, orders and changed inputs', async () => {
  const key = randomUUID();
  const unit = asset('FL-001');
  const first = await read(await post(unit, key));
  expect(first.thing.name).toBe(LINE.description);
  expect(await read(await post(unit, key))).toEqual(first);
  expect((await post(asset('FL-002'), key)).status).toBe(409);
  expect((await undo(key, randomUUID(), await create())).status).toBe(409);
  expect((await undo(key, key)).status).toBe(409);
  await expect(undoFlow({ db: app.db, userId: 9999, now: Date.now(), requestId: randomUUID() }, order.id, key)).rejects.toMatchObject({ status: 409 });
  const unrelated = randomUUID();
  expect((await post({ name: 'Unrelated' }, unrelated, '/api/things')).status).toBe(201);
  expect((await undo(unrelated)).status).toBe(409);
  const undoId = randomUUID();
  expect((await undo(key, undoId)).status).toBe(204);
  expect((await undo(key, undoId)).status).toBe(204);
  expect((await post(unit, key)).status).toBe(409);
  expect(await app.scan(unit.serialNumber)).toEqual([]);
  expect((await current()).lines[0]!.received).toBe(0);
  expect(await app.db.all("SELECT id FROM events WHERE thing_id = ? AND type = 'removed'", first.thing.id)).toHaveLength(1);
  expect((await read(await post(unit))).thing.id).not.toBe(first.thing.id);
});

it('receives distinct batches into the same bin and undoes only the requested batch', async () => {
  const key = randomUUID();
  const stock = await read(await post(batch(4), key));
  expect(await read(await post(batch(4), key))).toEqual(stock);
  expect(stock).toMatchObject({ status: 'received', quantity: 4, serialNumber: '', thing: { name: 'Batteries' } });
  expect((await post(batch(3))).status).toBe(409);
  const rest = await read(await post(batch(2)));
  expect(rest.thing.id).not.toBe(stock.thing.id);
  expect((await undo(key)).status).toBe(204);
  expect((await current()).lines[1]).toMatchObject({ received: 2, arrivals: [{ id: rest.thing.id }] });
  expect((await app.thing(bin.id)).contentCount).toBe(1);
  expect((await app.thing(rest.thing.id)).quantity).toBe(2);
});

it.each(['edit', 'move', 'file', 'login', 'stock', 'lots', 'relink'])('does not undo after a later %s', async (change) => {
  const key = randomUUID();
  const { thing: { id } } = await read(await post(change === 'stock' || change === 'lots' ? batch(4) : asset('Guard-1'), key));
  const url = `/api/things/${id}`;
  if (change === 'edit') expect((await app.send('PATCH', url, { name: 'Changed' })).status).toBe(200);
  if (change === 'login') expect((await app.send('PATCH', url, { factoryLogin: { username: 'sample' } })).status).toBe(200);
  if (change === 'move') expect((await app.move(id, (await app.add({ type: 'bin' })).id)).ok).toBe(true);
  if (change === 'file') expect((await app.upload(id, 'application/pdf', '%PDF-1.7 sample', 'receipt')).ok).toBe(true);
  if (change === 'stock') {
    await app.act(id, 'pick', { take: 1 });
    await app.act(id, 'restock', { add: 1 });
  }
  if (change === 'lots') {
    const { version } = await app.detail(id);
    const lots = [{ quantity: 4, date: '2030-04-05', kind: 'expires', number: 'Batch A' }];
    expect((await app.send('PATCH', url, { version, lots })).status).toBe(200);
  }
  if (change === 'relink') {
    const path = `/api/orders/${order.id}/lines/${target().line}/things`;
    expect((await app.send('DELETE', `${path}/${id}`)).status).toBe(200);
    expect((await app.send('POST', path, { thing: id })).status).toBe(201);
  }
  const before = await app.detail(id);
  expect((await undo(key)).status).toBe(409);
  expect(await app.detail(id)).toMatchObject({ thing: before.thing, orders: before.orders, files: before.files });
});
