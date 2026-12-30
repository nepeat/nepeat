import { expect, test } from 'vitest';
import { group, link, marked, signature, toCsv, toJson } from '../src/client/pages/scanner.js';
import { usbMode } from '../src/client/guide.js';
import type { Scan } from '../src/protocol/types.js';

const scan = (text: string, codeType = 28, at = 0): Scan => ({ at, codeType, codeName: 'QR Code', data: new TextEncoder().encode(text), text });

test('control characters become marks, and the group separator of a GS1 code is FNC1', () => {
  expect(marked('a\x1db\r\n', 28)).toEqual(['a', { mark: 'GS' }, 'b', { mark: 'CR' }, { mark: 'LF' }]);
  expect(marked('\x1e\x04\x1d', 15)).toEqual([{ mark: 'RS' }, { mark: 'EOT' }, { mark: 'FNC1' }]);
});

test('the same code is counted once per type, newest first', () => {
  expect(group([scan('a', 28, 3), scan('b', 28, 2), scan('a', 28, 1), scan('a', 3)]).map(({ scan: { at }, count }) => [at, count]))
    .toEqual([[3, 2], [2, 1], [0, 1]]);
});

test('a signature holds a picture file behind six bytes', () => {
  expect(signature(Uint8Array.of(1, 0, 0, 0, 0, 2, 0xff, 0xd8))).toEqual({ format: 'jpeg', file: Uint8Array.of(0xff, 0xd8) });
  expect(signature(Uint8Array.of(1, 0, 0, 0, 0, 9, 0xff, 0xd8))).toBeUndefined();
  expect(signature(Uint8Array.of(2, 0, 0, 0, 0, 1, 0))).toBeUndefined();
});

test('only web links are offered', () => {
  expect(link('see https://example.com/a?b=1\r\n')).toBe('https://example.com/a?b=1');
  expect(link('javascript:alert(1)')).toBeUndefined();
});

test('exports quote CSV, defuse formulas and keep the bytes', () => {
  expect(toCsv([scan('=1+1,"x"')]).split('\r\n')[1]).toBe('1970-01-01T00:00:00.000Z,28,QR Code,8,"\'=1+1,""x""",3d312b312c227822');
  expect(JSON.parse(toJson([scan('hi')]))).toEqual([{ time: '1970-01-01T00:00:00.000Z', codeType: 28, codeName: 'QR Code', length: 2, text: 'hi', hex: '6869' }]);
});

test('the USB mode of a wrong device is named', () => {
  expect(usbMode({ productId: 0x1200, collections: [] })).toBe('USB keyboard');
  expect(usbMode({ productId: 0x4321, collections: [{ usagePage: 0x8c }] })).toBe('USB HID POS');
  expect(usbMode({ productId: 0x0012, collections: [] })).toBe('another USB (05e0:0012)');
});
