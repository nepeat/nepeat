import { describe, expect, test } from 'vitest';
import { addressFromAttribute, extendedText, formatAddress, pairingText, parseAddress } from '../src/pairing/address.js';
import { commandCode, MODES, valueCode } from '../src/pairing/codes.js';
import { exportList, merge, readList, sorted, type Pairing } from '../src/pairing/list.js';

const ADDRESS = '001122334455';
const entry = (over: Partial<Pairing>): Pairing => ({ id: 'a', name: 'Desk', address: ADDRESS, kind: 'computer', note: '', used: 0, ...over });

describe('addresses', () => {
  test.each([
    '001122334455', '00:11:22:33:44:55', '00-11-22-33-44-55', '0011.2233.4455', '00 11 22 33 44 55', ' 0:11:22:33:44:55 ',
    'B001122334455', 'P001122334455', 'LNKB001122334455', '<FNC3>B001122334455', 'PH11A001122334455', 'PDFH0CA001122334455',
  ])('reads %s', input => expect(parseAddress(input)).toBe(ADDRESS));

  test('keeps an address that starts with B', () => expect(parseAddress('b0:11:22:33:44:55')).toBe('B01122334455'));

  test.each(['', '00112233445', '0011223344556', '00:11:22:33:44:GG', '001:122:33:44:55', 'FF:FF:FF:FF:FF:FF', '000000000000'])(
    'rejects "%s"', input => expect(() => parseAddress(input)).toThrow());

  test('writes the barcodes', () => {
    expect(formatAddress(ADDRESS)).toBe('00:11:22:33:44:55');
    expect(pairingText(ADDRESS)).toBe('B001122334455');
    expect(extendedText(ADDRESS, 14)).toBe('PH0EA001122334455');
  });

  test('reads attribute 541', () => {
    expect(addressFromAttribute([0, 17, 34, 51, 68, 85])).toBe(ADDRESS);
    expect(addressFromAttribute('001122334455')).toBe(ADDRESS);
    expect(addressFromAttribute(undefined)).toBeUndefined();
    expect(addressFromAttribute([0, 0, 0, 0, 0, 0])).toBeUndefined();
  });
});

test('the catalogue has every code the page shows', () => {
  for (const host of [12, 21, ...MODES.map(mode => mode.host)]) expect(valueCode(383, host)).toBe(`N017F${host.toString(16).toUpperCase().padStart(2, '0')}`);
  expect([valueCode(545, 1), valueCode(542, 1), valueCode(1393, 0)]).toEqual(['N02211', 'N021E1', 'N057100']);
  expect(commandCode('unpair')).toBe('PFFFFFFFFFFFF');
  expect(commandCode('lock-override')).toBe('LockOverride');
});

describe('the list', () => {
  test('survives export and import', () => {
    const list = [entry({ note: 'n', used: 5 })];
    expect(readList(exportList(list))).toEqual(list);
  });

  test('rejects other files', () => {
    expect(() => readList('nope')).toThrow('JSON');
    expect(() => readList('{}')).toThrow('No pairing codes');
    expect(() => readList('{"pairings":[{"address":"12","kind":"phone"}]}')).toThrow();
    expect(() => readList('{"pairings":[null]}')).toThrow('Entry 1');
  });

  test('merges by ID, then by address and kind', () => {
    const list = [entry({})];
    expect(merge(list, [entry({ name: 'New' })])).toEqual([entry({ name: 'New' })]);
    expect(merge(list, [entry({ id: 'b', name: 'Same' })])).toEqual([entry({ id: 'b', name: 'Same' })]);
    expect(merge(list, [entry({ id: 'c', kind: 'phone' })])).toHaveLength(2);
  });

  test('sorts', () => {
    const list = [entry({ id: '1', name: 'b 10', used: 2 }), entry({ id: '2', name: 'b 2', kind: 'cradle' })];
    expect(sorted(list, 'name').map(one => one.id)).toEqual(['2', '1']);
    expect(sorted(list, 'used').map(one => one.id)).toEqual(['1', '2']);
    expect(sorted(list, 'kind').map(one => one.id)).toEqual(['2', '1']);
  });
});
