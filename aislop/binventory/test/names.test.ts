import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ThingInput } from '../src/shared/inputs.js';
import { defaultName } from '../src/shared/names.js';
import type { Order, OrderInput } from '../src/shared/orders.js';
import type { CountedProduct, Thing } from '../src/shared/types.js';
import { names, startApp, type TestApp } from './helpers.js';

let app: TestApp;
let shelf: Thing;
beforeEach(async () => {
  app = await startApp();
  shelf = await app.add({ type: 'bin', name: 'Shelf' });
});
afterEach(() => app.close());

const RADIO = { vendor: 'Example', name: 'Access point EX-655', model: 'EX-655' };
const patch = (code: string, change: object) => app.send('PATCH', `/api/things/${code}`, change);
const nameOf = async (code: string) => (await app.thing(code)).name;

it.each<[string, ThingInput, string]>([
  ['the vendor and the type', { product: RADIO }, 'Example Access point EX-655'],
  ['the vendor once, also when the type starts with it', { product: { ...RADIO, name: 'EXAMPLE access point' } }, 'Example access point'],
  ['the type alone when no vendor is known', { product: { name: 'Access point' } }, 'Access point'],
  ['the kind and the code of an asset', { serialNumber: 'A-1' }, 'Asset ITM-0001'],
  ['the kind and the code of a consumable', { type: 'consumable', name: '  ' }, 'Consumable ITM-0001'],
  ['the kind and the code of a bin', { type: 'bin' }, 'Bin BIN-002'],
  ['the kind and the code of a location', { type: 'location', name: '' }, 'Location BIN-002'],
])('without a name, it is called by %s', async (_, input, name) => {
  const added = await app.add(input);
  expect(added.name).toBe(name);
  expect(names(await app.search(name))).toEqual([name]);
});

it('keeps a default name within the length of any other name', () => {
  const product = { vendor: 'V'.repeat(150), name: 'n'.repeat(150) };
  expect(defaultName({ type: 'asset', code: 'ITM-0001', product })).toHaveLength(200);
});

it('uses the vendor as it is written already, and a type that is there already', async () => {
  await app.add({ name: 'First', product: RADIO });
  expect((await app.add({ product: { ...RADIO, vendor: 'EXAMPLE' } })).name).toBe('Example Access point EX-655');
  const [{ id }] = (await app.get<CountedProduct[]>('/api/products')) as [CountedProduct];
  expect((await app.add({ product: { id } })).name).toBe('Example Access point EX-655');
});

it('gives the default name again when the name is emptied, and leaves every other name alone', async () => {
  const { code } = await app.add({ name: 'Upstairs radio', product: RADIO });
  await patch(code, { description: 'On the ceiling' });
  expect(await nameOf(code)).toBe('Upstairs radio');
  await patch(code, { name: ' ' });
  expect(await nameOf(code)).toBe('Example Access point EX-655');
  await patch(code, { name: '', product: { vendor: 'Sample', name: 'Switch' } });
  expect(await nameOf(code)).toBe('Sample Switch');
  await patch(code, { product: null });
  expect(await nameOf(code)).toBe('Sample Switch');
  await patch(code, { name: '' });
  expect(await nameOf(code)).toBe(`Asset ${code}`);
  await patch(code, { name: '', type: 'consumable' });
  expect(await nameOf(code)).toBe(`Consumable ${code}`);
  await patch(shelf.code, { name: '' });
  expect(await nameOf(shelf.code)).toBe(`Bin ${shelf.code}`);
});

it('still says what is wrong when there is no name to say it with', async () => {
  const inBin = await app.send('POST', '/api/things', { type: 'location', parent: shelf.code });
  expect([inBin.status, await inBin.json()]).toEqual([409, { error: 'This is a location and cannot go into a bin.' }]);
  const inner = await app.add({ type: 'bin', name: 'Inner', parent: shelf.code });
  const turned = await patch(inner.code, { name: '', type: 'location' });
  expect([turned.status, await turned.json()]).toEqual([409, { error: 'Inner is a location and cannot go into a bin.' }]);
  expect(await nameOf(inner.code)).toBe('Inner');
});

it('never makes a type without a name', async () => {
  expect((await app.send('POST', '/api/things', { product: { vendor: 'Example', name: ' ' } })).status).toBe(400);
  expect((await app.send('POST', '/api/products', { vendor: 'Example', name: '' })).status).toBe(400);
  expect(await app.get('/api/products')).toEqual([]);
});

it('gives a repeated request without a name the same thing', async () => {
  const headers = { 'content-type': 'application/json', 'idempotency-key': randomUUID() };
  const add = () => app.request('/api/things', { method: 'POST', headers, body: JSON.stringify({ type: 'bin' }) }).then((answer) => answer.json());
  const first = await add();
  expect(first).toMatchObject({ code: 'BIN-002', name: 'Bin BIN-002' });
  expect(await add()).toEqual(first);
});

it('names what arrives with an order in the same way', async () => {
  const line = { description: 'Example EX-655, used', unitMinor: null, lineMinor: null, productId: null };
  const order: OrderInput = {
    seller: 'example-surplus', orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null,
    currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [], lines: [{ ...line, quantity: 2 }, { ...line, quantity: 5 }],
  };
  const { id, lines } = (await (await app.send('POST', '/api/orders', order)).json()) as Order;
  const receive = async (index: number, body: object) => {
    const answer = await app.send('POST', `/api/orders/${id}/lines/${lines[index]!.id}/receive`, { parent: shelf.code, ...body });
    return nameOf(((await answer.json()) as { code: string }).code);
  };
  expect(await receive(0, { as: 'asset', serialNumber: 'A-1' })).toBe('Asset ITM-0001');
  expect(await receive(0, { as: 'asset', name: '', serialNumber: 'A-2', product: RADIO })).toBe('Example Access point EX-655');
  expect(await receive(1, { as: 'consumable', name: '', quantity: 5 })).toBe('Consumable ITM-0003');
});
