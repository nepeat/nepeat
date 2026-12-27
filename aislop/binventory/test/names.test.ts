import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ThingInput } from '../src/shared/inputs.js';
import { defaultName, nameFromType, plainText, splitTags, tagged } from '../src/shared/names.js';
import type { Order, OrderInput } from '../src/shared/orders.js';
import type { CountedProduct, ProductDetail, Thing } from '../src/shared/types.js';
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
  ['its kind, as an asset', { serialNumber: 'A-1' }, 'Asset'],
  ['its kind, as a consumable', { type: 'consumable', name: '  ' }, 'Consumable'],
  ['its kind, as a bin', { type: 'bin' }, 'Bin'],
  ['its kind, as a location', { type: 'location', name: '' }, 'Location'],
])('without a name, it is called by %s', async (_, input, name) => {
  const added = await app.add(input);
  expect(added.name).toBe(name);
  expect(names(await app.search(name))).toEqual([name]);
});

it('keeps a default name within the length of any other name', () => {
  const product = { vendor: 'V'.repeat(150), name: 'n'.repeat(150), model: '' };
  expect(defaultName({ type: 'asset', product })).toHaveLength(200);
});

it.each([
  ['Example', 'RX', 'RX-41-US', 'Example RX-41'],
  ['Example', 'Example RX', 'RX-42-RW', 'Example RX-42'],
  ['Sample Example Networking', 'RX', 'RX-43-US', 'Sample Example Networking RX-43'],
  ['Example', 'rx', 'RX41', 'Example RX41'],
  ['', 'RX', 'RX-41-X', 'RX-41-X'],
  ['Gridcase', 'GC-100', 'GC-100-ABCD-3', 'Gridcase GC-100'],
  ['Sample', 'Meteor-4 card 10GbE', 'MX9Z001Q', 'Sample Meteor-4 card 10GbE'],
  ['Sample', 'Hallway wireless access point', 'QRS55-5HPx-US', 'Sample Hallway wireless access point'],
  ['Example', 'Movie Link', '2001', 'Example Movie Link'],
  ['Example', 'RX', 'RXIN0041', 'Example RX'],
  ['Example', 'RX', '', 'Example RX'],
  ['Sample', 'Sample', 'Sample-200', 'Sample'],
])('calls an asset of %s, %s, %s: %s', (vendor, name, model, expected) => {
  expect(nameFromType({ vendor, name, model })).toBe(expected);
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
  expect(await nameOf(code)).toBe('Asset');
  await patch(code, { name: '', type: 'consumable' });
  expect(await nameOf(code)).toBe('Consumable');
  await patch(shelf.code, { name: '' });
  expect(await nameOf(shelf.code)).toBe('Bin');
});

it('still says what is wrong when there is no name to say it with', async () => {
  const inBin = await app.send('POST', '/api/things', { type: 'location', parent: shelf.id });
  expect([inBin.status, await inBin.json()]).toEqual([409, { error: 'This is a location and cannot go into a bin.' }]);
  const inner = await app.add({ type: 'bin', name: 'Inner', parent: shelf.id });
  const turned = await patch(inner.code, { name: '', type: 'location' });
  expect([turned.status, await turned.json()]).toEqual([409, { error: `${tagged(inner)} is a location and cannot go into a bin.` }]);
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
  expect(first).toMatchObject({ type: 'bin', name: 'Bin' });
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
    const answer = await app.send('POST', `/api/orders/${id}/lines/${lines[index]!.id}/receive`, { parent: shelf.id, ...body });
    return nameOf(((await answer.json()) as { code: string }).code);
  };
  expect(await receive(0, { as: 'asset', serialNumber: 'A-1' })).toBe('Asset');
  expect(await receive(0, { as: 'asset', name: '', serialNumber: 'A-2', product: RADIO })).toBe('Example Access point EX-655');
  expect(await receive(1, { as: 'consumable', name: '', quantity: 5 })).toBe('Consumable');
});

const RX = { vendor: 'Example', name: 'RX', model: 'RX-41-US', partNumbers: ['0ABCDE'] };
const saveType = async (id: number, change: object) => {
  const { vendor, name, model, partNumbers } = await app.get<ProductDetail>(`/api/products/${id}`);
  return app.send('PUT', `/api/products/${id}`, { vendor, name, model, partNumbers, ...change });
};

it('renames what is only called like its type when the type changes, and nothing else', async () => {
  const unnamed = await app.add({ product: RX });
  const { id } = unnamed.product!;
  const product = { id };
  const older = await app.add({ name: 'Example RX', product });
  const copied = await app.add({ name: 'RX', product });
  const typed = [await app.add({ name: 'Hallway', product }), await app.add({ name: 'example rx-41', product }), await app.add({ name: 'RX' })];
  const supply = await app.add({ name: 'RX', product });
  await patch(supply.code, { type: 'consumable' });
  const other = await app.add({ name: 'RX', product: { ...RX, vendor: 'Sample' } });
  const rest = [...typed, supply, other];
  const following = [unnamed, older, copied];
  const namesOf = (things: Thing[]) => Promise.all(things.map(({ code }) => nameOf(code)));
  const kept = await namesOf(rest);
  expect(await namesOf(following)).toEqual(['Example RX-41', 'Example RX', 'RX']);
  expect((await app.get<ProductDetail>(`/api/products/${id}`)).named).toEqual([
    { name: 'Example RX', things: 1 },
    { name: 'Example RX-41', things: 1 },
    { name: 'RX', things: 1 },
  ]);

  await saveType(id, { partNumbers: ['X-1'] });
  expect(await namesOf(following)).toEqual(['Example RX-41', 'Example RX', 'RX']);
  expect((await saveType(id, { name: 'Radio', version: 'x'.repeat(64) })).status).toBe(409);
  expect(await namesOf(following)).toEqual(['Example RX-41', 'Example RX', 'RX']);

  for (const [change, name] of [
    [{ model: 'RX-42-US' }, 'Example RX-42'],
    [{ name: 'Ceiling radio' }, 'Example Ceiling radio'],
    [{ vendor: 'Third' }, 'Third Ceiling radio'],
  ] as const) {
    await saveType(id, change);
    expect(await namesOf(following)).toEqual([name, name, name]);
    expect(names(await app.search(name)).slice(0, 3)).toEqual([name, name, name]);
  }
  expect(await namesOf(rest)).toEqual(kept);
});

it('renames an asset that gets another type, unless someone named it', async () => {
  const { code, product } = await app.add({ product: RX });
  const typed = await app.add({ name: 'Hallway', product: { id: product!.id } });
  const next = { vendor: 'Sample', name: 'Switch', model: 'SW-8' };
  await patch(code, { product: { id: product!.id, partNumbers: ['X-1'] } });
  expect(await nameOf(code)).toBe('Example RX-41');
  await patch(code, { product: next });
  await patch(typed.code, { product: next });
  expect([await nameOf(code), await nameOf(typed.code)]).toEqual(['Sample Switch', 'Hallway']);
  await patch(code, { name: 'Sample Switch', product: RX });
  expect(await nameOf(code)).toBe('Sample Switch');
  await patch(code, { product: null });
  expect(await nameOf(code)).toBe('Sample Switch');

  const unknown = await app.add({ serialNumber: 'A-1' });
  await patch(unknown.code, { product: RX });
  expect(await nameOf(unknown.code)).toBe('Example RX-41');
});

it('follows the type too where the name has the running number from before the IDs', async () => {
  const drill = await app.addOld('ITM-0007', 'Asset ITM-0007');
  await patch(drill.code, { product: RX });
  expect(await nameOf(drill.code)).toBe('Example RX-41');
  const typed = await app.addOld('ITM-0008', 'Asset ITM-0007');
  await patch(typed.code, { product: RX });
  expect(await nameOf(typed.code)).toBe('Asset ITM-0007');
});

it('has a tag behind it that is told apart from a # that someone typed', () => {
  const text = `${tagged({ name: 'Bin #2 #abc234', code: 'bin-k7f3qx' })} moved to ${tagged({ name: 'Hall', code: 'loc-m4xw9a' })}.`;
  expect(splitTags(text)).toEqual(['Bin #2 #abc234', '#k7f3qx', ' moved to Hall', '#m4xw9a', '.']);
  expect(plainText(text)).toBe('Bin #2 #abc234#k7f3qx moved to Hall#m4xw9a.');
});
