import { afterEach, beforeEach, expect, it } from 'vitest';
import { settle } from '../src/shared/match.js';
import { filterTypes, findByNumbers, sortTypes, vendorsOf } from '../src/shared/products.js';
import type { CountedProduct, Thing } from '../src/shared/types.js';
import { png } from './crossing-data.js';
import { NOTHING, startApp, type TestApp } from './helpers.js';

let app: TestApp;
beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

const CARD = { vendor: 'Example', name: 'Network card', model: 'NC-2', partNumbers: ['0ABCDE', '900-9X999-0001-ST0'] };
const SERIAL = 'XX0ABCDE1234541P0A1B';
const products = () => app.get<CountedProduct[]>('/api/products');
const codes = (things: { code: string }[]) => things.map(({ code }) => code);

it('adds the vendor, the type and the asset in one go, and shares the type', async () => {
  const first = await app.add({ name: 'Card', product: CARD, serialNumber: SERIAL });
  expect(first.product).toMatchObject(CARD);
  const second = await app.add({ name: 'Card', product: { ...CARD, vendor: 'EXAMPLE', partNumbers: ['0abcde', 'X-1'] } });
  expect(second.product!.id).toBe(first.product!.id);
  await app.add({ name: 'Card', product: { id: first.product!.id, partNumbers: ['X-2'] } });
  expect(await app.get('/api/vendors')).toEqual(['Example']);
  expect(await products()).toMatchObject([{ things: 3, partNumbers: ['0ABCDE', '900-9X999-0001-ST0', 'X-1', 'X-2'] }]);
  expect(findByNumbers(['900 9x999 0001 st0'], await products()).map(({ product }) => product.id)).toEqual([first.product!.id]);
});

it('adds another type with the same name when it is asked to', async () => {
  const card = await app.add({ name: 'Card', product: CARD });
  const another = await app.add({ name: 'Card', product: { ...CARD, partNumbers: ['X-1'], another: true } });
  expect(another.product).toMatchObject({ name: CARD.name, model: CARD.model, partNumbers: ['X-1'] });
  expect(another.product!.id).not.toBe(card.product!.id);
  expect((await app.thing(card.code)).product).toEqual(card.product);
  await app.send('POST', '/api/products', { ...CARD, another: true });
  expect(await products()).toHaveLength(3);
});

it('adds nothing when the asset cannot be saved', async () => {
  const response = await app.send('POST', '/api/things', { name: 'Card', product: CARD, parent: NOTHING });
  expect(response.status).toBe(404);
  await app.add({ name: 'Drill', assetTag: 'A-1' });
  expect((await app.send('POST', '/api/things', { name: 'Card', product: CARD, assetTag: 'A-1' })).status).toBe(409);
  expect(await products()).toEqual([]);
  expect(await app.get('/api/vendors')).toEqual([]);
});

it('finds a unit by every form of its numbers, and never by a part number', async () => {
  const dashed = 'XX-0ABCDE-12345-41P-0A1B';
  const card = await app.add({
    name: 'Card',
    product: CARD,
    serialNumber: `${dashed}-A04`,
    identifiers: ['NV9901X00001', '02-AB-00-CD-00-EF', SERIAL, 'nv9901x00001'],
  });
  await app.add({ name: 'Other card', product: CARD });
  expect(card.serialNumber).toBe(SERIAL);
  expect(card.identifiers).toEqual(['02-AB-00-CD-00-EF', 'NV9901X00001']);
  for (const text of [SERIAL, dashed, `${dashed}-A04`, `${SERIAL}A04`, SERIAL.toLowerCase(), 'NV9901X00001', '02:ab:00:cd:00:ef', '02AB00CD00EF']) {
    expect([text, codes(await app.scan(text))]).toEqual([text, [card.code]]);
    const found = await app.search(text);
    expect([text, settle(text, found, { scanned: true })?.code]).toEqual([text, card.code]);
  }
  for (const text of ['0ABCDE', '900-9X999-0001-ST0', 'XX', '01', 'A04']) {
    expect([text, await app.scan(text)]).toEqual([text, []]);
    expect(settle(text, await app.search(text), { scanned: true })).toBeNull();
  }
  expect(await app.search('0ABCDE')).toHaveLength(2);
  expect(await app.search('example nc-2')).toHaveLength(2);
});

it('finds a device by its Ubiquiti tag, wherever its MAC address is', async () => {
  const [mac, other] = ['02AB34CD56EF', '245A4C00AB01'];
  const tag = `${mac}-aBcD12`;
  const link = `HTTPS://QR.UI.COM/A1B2/1/${mac}K2MDRX0M6`;
  const device = await app.add({ name: 'Switch', serialNumber: tag, identifiers: [link, `2152G${other}`] });
  expect(device).toMatchObject({ serialNumber: mac, identifiers: [other] });
  const finds = async (text: string) => {
    const scanned = await app.get<Thing[]>(`/api/search?q=${encodeURIComponent(text)}&scanned`);
    const all = [await app.scan(text), await app.search(text), scanned];
    return [...all.map(codes), settle(text, scanned, { scanned: true })?.code];
  };
  const isFound = [[device.code], [device.code], [device.code], device.code];
  for (const text of [tag, link, mac, `2152G${other}`]) expect([text, await finds(text)]).toEqual([text, isFound]);
  expect(await finds('02AB34CD56EE-aBcD12')).toEqual([[], [], [], undefined]);

  await app.send('PATCH', `/api/things/${device.code}`, { serialNumber: 'SN-1', identifiers: ['02:ab:34:cd:56:ef'] });
  for (const text of [tag, link]) expect([text, await finds(text)]).toEqual([text, isFound]);

  // Before the tags were understood, the whole text was stored as another number.
  await app.send('PATCH', `/api/things/${device.code}`, { serialNumber: mac, identifiers: [] });
  await app.db.run('INSERT INTO identifiers (thing_id, value, plain) VALUES (?, ?, ?)', device.id, tag, '02ab34cd56efabcd12');
  expect(await finds(tag)).toEqual(isFound);
});

it('stores and finds only the HP unit with the scanned serial, not others of its type', async () => {
  const tag = '5CG0000ABC,1A2B3UC#ABA,HP EliteBook 640 G9';
  const product = { vendor: 'HP', name: 'EliteBook 640 G9', partNumbers: ['1A2B3UC#ABA'] };
  const device = await app.add({ product, serialNumber: tag });
  await app.add({ product: { id: device.product!.id }, serialNumber: '5CG0000XYZ' });
  expect(device.serialNumber).toBe('5CG0000ABC');
  for (const text of [tag, `${tag},1y1y0y`, '5CG0000ABC']) {
    expect(codes(await app.scan(text))).toEqual([device.code]);
    expect(codes(await app.search(text))).toEqual([device.code]);
    expect(settle(text, await app.search(text), { scanned: true })?.code).toBe(device.code);
  }
  expect(await app.scan('1A2B3UC#ABA')).toEqual([]);
});

it('finds a server by its tag, and by the express service code of Dell', async () => {
  const forms: Record<string, [serialNumber: string, others: string[]]> = {
    '7BC1D23': ['https://qrl.dell.com/7BC1D23', ['15922823259', '159-228-232-59', '7bc1d23']],
    J0AB12C: ['[)> 06 31P1234AC1 SJ0AB12C 3V0889488 1P1234XYZ', ['[)>\u001e06\u001d31P1234AC1\u001dSJ0AB12C\u001e\u0004', '1S1234AC1J0AB12C', 'J0AB12C']],
  };
  for (const [serialNumber, [tag, others]] of Object.entries(forms)) {
    const server = await app.add({ name: 'Server', serialNumber: tag });
    expect(server.serialNumber).toBe(serialNumber);
    for (const text of [tag, ...others]) {
      const scanned = await app.get<Thing[]>(`/api/search?q=${encodeURIComponent(text)}&scanned`);
      expect([text, codes(await app.scan(text)), settle(text, scanned, { scanned: true })?.code]).toEqual([text, [server.code], server.code]);
    }
  }
  for (const text of ['15922823258', '99999999999', '1592282325']) expect([text, await app.scan(text)]).toEqual([text, []]);
  // A number of another maker with the form of an express service code stays as it is.
  const other = await app.add({ name: 'Drive', serialNumber: '23965387094' });
  expect(other.serialNumber).toBe('23965387094');
  expect(codes(await app.scan('23965387094'))).toEqual([other.code]);
});

it('keeps the type and the numbers unless an edit changes them', async () => {
  const { code } = await app.add({ name: 'Card', product: CARD, serialNumber: 'S-1', identifiers: ['M-1'] });
  await app.send('PATCH', `/api/things/${code}`, { name: 'Renamed' });
  expect(await app.thing(code)).toMatchObject({ name: 'Renamed', product: CARD, identifiers: ['M-1'], serialNumber: 'S-1' });
  await app.send('PATCH', `/api/things/${code}`, { product: null, identifiers: [] });
  expect(await app.thing(code)).toMatchObject({ product: null, identifiers: [] });
});

it('accepts a lost type edit reply without accepting a different name on the same key', async () => {
  const { product } = await app.add({ product: CARD });
  const path = `/api/products/${product!.id}`;
  const before = await app.get<CountedProduct>(path);
  const headers = { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() };
  const save = (name: string) => app.request(path, { method: 'PUT', headers, body: JSON.stringify({ ...before, name }) });
  expect((await save('Adapter')).status).toBe(200);
  expect((await save('Adapter')).status).toBe(200);
  expect((await save('Modem')).status).toBe(409);
});

it('does not replace part numbers added through a different form', async () => {
  const first = await app.add({ name: 'Card', product: CARD });
  const path = `/api/products/${first.product!.id}`;
  const before = await app.get<CountedProduct>(path);
  await app.add({ name: 'Card', product: { id: before.id, partNumbers: ['Extra'] } });
  expect((await app.send('PUT', path, { ...before, name: 'Draft' })).status).toBe(409);
  expect((await app.get<CountedProduct>(path)).partNumbers).toContain('Extra');
});

it('rechecks how many items a type edit would rename', async () => {
  const made = await app.send('POST', '/api/products', { name: 'Lamp' });
  const { id } = await made.json() as CountedProduct;
  const path = `/api/products/${id}`;
  const before = await app.get<CountedProduct>(path);
  const lamp = await app.add({ product: { id } });
  expect((await app.send('PUT', path, { ...before, name: 'Light' })).status).toBe(409);
  expect((await app.thing(lamp.code)).name).toBe('Lamp');
  const current = await app.get<CountedProduct>(path);
  expect((await app.send('PUT', path, { ...current, name: 'Light' })).status).toBe(200);
  expect((await app.thing(lamp.code)).name).toBe('Light');
});

it('keeps a type editable after more numbers were added with another asset', async () => {
  const partNumbers = Array.from({ length: 30 }, (_, i) => `PN-${i + 1}`);
  const first = await app.add({ product: { name: 'Lamp', partNumbers } });
  const id = first.product!.id;
  const path = `/api/products/${id}`;
  await app.add({ product: { id, partNumbers: ['PN-31'] } });
  const before = await app.get<CountedProduct>(path);
  expect(before.partNumbers).toHaveLength(31);
  expect((await app.send('PUT', path, { ...before, partNumbers: [...before.partNumbers, 'PN-32'] })).status).toBe(400);
  expect((await app.send('PUT', path, { ...before, model: 'L1' })).status).toBe(200);
  expect(await app.get(path)).toMatchObject({ partNumbers: before.partNumbers, model: 'L1' });
});

it('lists what has a type with its places, what is gone last, and shows a photo of one', async () => {
  const shelf = await app.add({ type: 'bin', name: 'Shelf' });
  const { code, product } = await app.add({ name: 'A card', product: CARD, parent: shelf.id });
  const path = `/api/products/${product!.id}`;
  await app.add({ name: 'C card', product: { id: product!.id } });
  const second = await app.add({ name: 'B card', product: { id: product!.id }, parent: shelf.id });
  await app.add({ name: 'Drill', product: { ...CARD, name: 'Drill' } });
  await app.act(code, 'liquidate', { state: 'sold', priceCents: 100 });
  const things = await app.get<Thing[]>(`${path}/things`);
  expect(things.map(({ name, path }) => [name, path.map((place) => place.name)])).toEqual([['B card', ['Shelf']], ['C card', []], ['A card', expect.anything()]]);
  expect((await app.request('/api/products/999/things')).status).toBe(404);
  expect((await app.request('/api/products/none/things')).status).toBe(404);

  expect(await app.get(path)).not.toHaveProperty('photo');
  await app.upload(second.code, 'application/pdf', '%PDF-1.4', 'receipt');
  const { id } = (await (await app.upload(second.code, 'image/png', png)).json()) as { id: string };
  expect(await app.get(path)).toMatchObject({ things: 3, photo: { id, contentType: 'image/png' } });
});

it('sorts the vendors by name with none at the end, and finds a type by any of its texts', () => {
  const type = (id: number, vendor: string, name: string, things: number, more = {}) => ({ id, vendor, name, model: '', partNumbers: [], things, ...more });
  const types = [
    type(1, '', 'Table', 2), type(2, 'öko 10', 'Lamp', 1), type(3, 'Oko 9', 'Lamp', 0), type(4, 'Birch', 'Drill', 3, { model: 'BD-18' }),
    type(5, 'Birch', 'Saw', 4, { partNumbers: ['B0TEST0001'] }),
  ];
  expect(vendorsOf(types)).toEqual([{ vendor: 'Birch', count: 2 }, { vendor: 'Oko 9', count: 1 }, { vendor: 'öko 10', count: 1 }, { vendor: '', count: 1 }]);
  expect(sortTypes([...types, type(6, 'Birch', 'Birch Radio', 0)]).map(({ id }) => id)).toEqual([4, 6, 5, 3, 2, 1]);
  const found = (text: string) => filterTypes(types, text).map(({ id }) => id);
  expect([found('birch bd18'), found('oko lamp'), found('https://www.amazon.com/dp/B0TEST0001?tag=x'), found('table'), found('nothing')]).toEqual([[4], [2, 3], [5], [1], []]);
});

it('edits a type, and deletes it only when nothing uses it', async () => {
  const { code, product } = await app.add({ name: 'Card', product: CARD });
  const path = `/api/products/${product!.id}`;
  expect((await app.send('DELETE', path)).status).toBe(409);
  await app.send('PUT', path, { vendor: 'New name', name: 'Card', partNumbers: ['X-9'] });
  expect((await app.thing(code)).product).toMatchObject({ vendor: 'New name', model: '', partNumbers: ['X-9'] });
  await app.send('DELETE', `/api/things/${code}`);
  expect((await app.send('DELETE', path)).status).toBe(204);
  expect(await products()).toEqual([]);
  expect((await app.request(path)).status).toBe(404);
});
