import { afterEach, beforeEach, expect, it } from 'vitest';
import { cleanScannerCode } from '../src/client/scanning/codes.js';
import { asin, containsPieceLabel, isFnsku, pieceLabel, retailKey } from '../src/shared/amazon.js';
import { builtInRules, guessCode, isProductCode } from '../src/shared/label-rules.js';
import { settle } from '../src/shared/match.js';
import { orderDescription } from '../src/shared/orders.js';
import { findByNumbers, findProducts } from '../src/shared/products.js';
import { privateSearch } from '../src/shared/pairing.js';
import { isSameUnitNumber } from '../src/shared/units.js';
import { startApp, type TestApp } from './helpers.js';

const AZ = 'AZ:TESTUNIT0123456789ABCDEFGH';
const ASIN = 'B0TEST1234';
const LINK = `https://www.amazon.co.uk/blue-lamp/dp/${ASIN.toLowerCase()}/ref=shop?tag=${'extra'.repeat(50)}`;
const UPC = '087654321095';
const GTIN = '00' + UPC;
const RAW = `01${GTIN}21Test-Unit:9`;
const GS1 = `(01)${GTIN}(21)Test-Unit:9`;

it('recognizes only checked book numbers, B0 ASINs and product links on Amazon hosts', () => {
  for (const input of [ASIN, LINK, `https://amazon.de/gp/product/${ASIN}`, `https://www.amazon.com/gp/aw/d/${ASIN}?ref=abc`]) {
    expect(asin(input)).toBe(ASIN);
    expect(isProductCode(input)).toBe(true);
  }
  expect(isFnsku('X00TEST789')).toBe(true);
  expect(asin('000000006x')).toBe('000000006X');
  expect(retailKey('000000006X')).toBe('09780000000064');
  for (const input of [
    'B0TEST123', 'B0TEST12345', 'B0TEST-123', 'ABCDEFGHIJ', 'X00TEST789', '0000000061', '0000000000',
    `https://amazon.com.example.org/dp/${ASIN}`, `https://notamazon.com/dp/${ASIN}`, `https://www.amazon.com/dp/${ASIN}9`,
    `https://example.org/?asin=${ASIN}`, 'https://amazon.com/dp/X00TEST789', AZ, GS1,
  ]) expect(asin(input), input).toBeNull();
});

it('keeps the GS1 serial scoped to its checked GTIN, without folding case or punctuation', () => {
  for (const input of [RAW, GS1, `]d2${RAW}`, `]Q3${RAW}`, `]C101${GTIN}\x1d21Test-Unit:9\x1d`]) {
    expect(pieceLabel(input)).toEqual({ identifier: GS1, gtin: GTIN });
    expect(isSameUnitNumber(input, GS1)).toBe(true);
    expect(privateSearch(input)).toBe(true);
  }
  for (const input of [RAW.toLowerCase(), RAW.replace('-', ''), RAW.replace(UPC, '087654321118')]) {
    expect(isSameUnitNumber(input, GS1)).toBe(false);
  }
  for (const input of [AZ, `]d1${AZ}`, AZ.toLowerCase()]) expect(pieceLabel(input)).toEqual({ identifier: AZ });
  const za = AZ.replace('AZ:', 'ZA:');
  expect(pieceLabel(za)).toEqual({ identifier: za });
  for (const input of [AZ.slice(1), AZ.slice(0, -1), AZ + '1', AZ.slice(3), `01${GTIN}21`, `01${GTIN}21${'1'.repeat(21)}`,
    `01${GTIN}21Code\x1d10LOT`, RAW.replace(UPC, '087654321096'), 'TESTUNIT89', ASIN, UPC]) {
    expect(pieceLabel(input), input).toBeNull();
  }
});

it('offers a piece, product and maker number in separate fields', async () => {
  const codes = [AZ, LINK, RAW, '1PTEST', 'SMAKER1', 'X00TEST789'].map((text) =>
    ({ text, format: 'DataMatrix', box: { x: 0, y: 0, width: 1, height: 1 } }));
  const found = await builtInRules.read(codes);
  expect(found.map(({ field, value }) => [field, value])).toEqual([
    ['identifier', AZ], ['partNumber', ASIN], ['identifier', GS1], ['partNumber', GTIN],
    ['partNumber', 'TEST'], ['serialNumber', 'MAKER1'],
  ]);
});

it('takes no ordinary number or word for an Amazon code', async () => {
  for (const text of ['Pizza: frozen, 4 pack', 'Topaz: ring 12', 'Phoenix, AZ: 24 cups', '8901000000000000002155', '010000000000000021']) {
    expect(containsPieceLabel(text), text).toBe(false);
  }
  for (const text of [`Lamp ${AZ}`, `(${AZ.slice(0, 14)}`, 'ZA: ' + 'TESTUNIT'.repeat(3), `Lamp ${RAW}`, `1 ${GS1}`]) {
    expect(containsPieceLabel(text), text).toBe(true);
  }
  for (const text of ['0123456045', '012-345-6045']) {
    expect(isProductCode(text)).toBe(false);
    expect(cleanScannerCode(text)).toBe(text);
    expect(orderDescription(`Meter ${text}`)).toBe(`Meter ${text}`);
    expect(guessCode({ text }).map(({ field }) => field)).toContain('serialNumber');
    expect(await builtInRules.read([{ text, format: 'Code128', box: { x: 0, y: 0, width: 1, height: 1 } }])).toEqual([]);
  }
});

let app: TestApp;
beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

it('finds every piece by any product code and exactly one by a label, even after editing', async () => {
  const first = await app.add({
    product: { name: 'Task light', partNumbers: [LINK, 'B0TEST1235', ASIN, UPC] },
    serialNumber: 'MAKER1', identifiers: [AZ],
  });
  const product = first.product!;
  expect(product.partNumbers).toEqual([UPC, ASIN, 'B0TEST1235']);
  const second = await app.add({ product: { id: product.id }, identifiers: [RAW] });
  expect(second).toMatchObject({ identifiers: [GS1], serialNumber: '', barcode: '' });
  for (const query of [ASIN, 'b0test1235', LINK, UPC, GTIN]) {
    const things = await app.search(query);
    expect(things).toHaveLength(2);
    expect(await app.scan(query)).toHaveLength(2);
    expect(settle(query, things)).toBeNull();
    expect(findByNumbers([query], [product])).toMatchObject([{ product }]);
    expect(findProducts({ partNumbers: [query] }, [product])).toMatchObject([{ by: 'partNumber', product }]);
  }
  expect(findByNumbers([AZ], [{ ...product, model: 'TESTUNIT0123456789ABCDEFGH' }])).toEqual([]);
  expect((await app.send('PATCH', `/api/things/${second.code}`, { name: 'Reading light' })).ok).toBe(true);
  for (const query of [RAW, GS1, `]d2${RAW}`]) {
    expect(settle(query, await app.search(query))?.id).toBe(second.id);
    expect(await app.scan(query)).toMatchObject([{ id: second.id }]);
  }
  expect(await app.scan(`]d1${AZ}`)).toMatchObject([{ id: first.id }]);
  expect(await app.scan(RAW.toLowerCase())).toEqual([]);
});

it('keeps a part number of ten digits as it was written, and a serial number like it on its unit', async () => {
  const meter = await app.add({ product: { name: 'Meter', partNumbers: ['012-345-6045'] }, serialNumber: '0123456142' });
  expect(meter).toMatchObject({ product: { partNumbers: ['012-345-6045'] }, serialNumber: '0123456142' });
  for (const query of ['012-345-6045', '0123456045', '9780123456045']) {
    expect(await app.search(query), query).toMatchObject([{ id: meter.id }]);
  }
  expect(await app.scan('0123456142')).toMatchObject([{ id: meter.id }]);
});

it('prevents duplicate pieces on add and edit, including concurrent submissions', async () => {
  const replies = await Promise.all([AZ, AZ.toLowerCase()].map((value) => app.send('POST', '/api/things', { identifiers: [value] })));
  expect(replies.map(({ status }) => status).sort()).toEqual([201, 409]);
  expect(await replies.find(({ status }) => status === 409)!.text()).toContain('same piece');
  const other = await app.add({ identifiers: ['OTHER'] });
  expect((await app.send('PATCH', `/api/things/${other.code}`, { identifiers: [AZ] })).status).toBe(409);
  expect((await app.thing(other.code)).identifiers).toEqual(['OTHER']);
  for (const value of [AZ, RAW, 'X00TEST789']) {
    expect((await app.send('POST', '/api/products', { name: 'Lamp', partNumbers: [value] })).status).toBe(409);
    expect((await app.send('POST', '/api/things', { type: 'consumable', barcode: value })).status).toBe(409);
    expect((await app.send('POST', '/api/things', { serialNumber: value })).status).toBe(409);
  }
});

it('matches book and consumable barcodes in their equivalent forms', async () => {
  const book = await app.add({ product: { name: 'Birds', partNumbers: ['000000006X'] } });
  const soap = await app.add({ type: 'consumable', name: 'Soap', barcode: LINK });
  expect(soap.barcode).toBe(ASIN);
  expect(await app.scan(LINK)).toMatchObject([{ id: soap.id }]);
  expect(await app.search('9780000000064')).toMatchObject([{ id: book.id }]);
  expect(await app.scan('9780000000064')).toMatchObject([{ id: book.id }]);
});
