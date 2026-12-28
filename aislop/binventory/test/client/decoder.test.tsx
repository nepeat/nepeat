import { afterEach, expect, it, vi } from 'vitest';
import { decode, decodeAll } from '../../src/client/decoder.js';
import * as pictures from '../../src/client/scanning/pictures.js';
import * as reader from '../../src/client/scanning/reader.js';
import type { Sighting } from '../../src/client/scanning/types.js';

afterEach(() => vi.restoreAllMocks());

it('tries a smaller picture for a faint Data Matrix in both Scan and a photo of labels', async () => {
  const code = '5CG0000ABC,1A2B3UC#ABA,HP EliteBook 640 G9';
  const tag: Sighting = { code, raw: code, format: 'DataMatrix', outline: [[450, 450], [900, 450], [900, 900], [450, 900]] };
  vi.spyOn(pictures, 'openPhoto').mockImplementation(async (_, size = 3000) => ({
    width: size, height: size, data: new Uint8ClampedArray(),
  }));
  vi.spyOn(reader, 'readPicture').mockImplementation(async ({ width }) => width === 1800 ? [tag] : []);
  const photo = new Blob();
  expect(await decode(photo)).toBe(code);
  expect(await decodeAll([photo])).toEqual([
    { text: code, format: 'DataMatrix', box: { x: 0.25, y: 0.25, width: 0.25, height: 0.25 } },
  ]);
});

it('reports a label of the app once, whichever of its codes is read first', async () => {
  const at = (code: string, format: string): Sighting => ({ code, raw: code, format, outline: [[0, 0], [9, 0], [9, 9], [0, 9]] });
  const codes = [
    at('BIN-K7F3QX', 'DataMatrix'), at('HTTPS://GEAR.EXAMPLE.ORG/BIN-K7F3QX', 'QRCode'), at('BIN-K7F3QX', 'Code128'),
    at('ITM-V3MH7D', 'Code128'), at('5CG0000ABC', 'Code128'), at('5CG0000ABC', 'QRCode'),
  ];
  vi.spyOn(pictures, 'openPhoto').mockResolvedValue({ width: 800, height: 600, data: new Uint8ClampedArray() });
  vi.spyOn(reader, 'readPicture').mockResolvedValue(codes);
  expect((await decodeAll([new Blob()])).map(({ text, format }) => [text, format])).toEqual([
    ['BIN-K7F3QX', 'DataMatrix'], ['ITM-V3MH7D', 'Code128'], ['5CG0000ABC', 'Code128'], ['5CG0000ABC', 'QRCode'],
  ]);
});

it('does not scan an already small photo at its original size again', async () => {
  vi.spyOn(pictures, 'openPhoto').mockResolvedValue({ width: 800, height: 600, data: new Uint8ClampedArray() });
  const read = vi.spyOn(reader, 'readPicture').mockResolvedValue([]);
  expect(await decodeAll([new Blob()])).toEqual([]);
  expect(read).toHaveBeenCalledTimes(1);
});
