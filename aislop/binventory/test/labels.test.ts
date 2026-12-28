import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { beforeAll, describe, expect, it } from 'vitest';
import { encodeLabel, labelAddress } from '../src/shared/label.js';

const ADDRESS = 'HTTPS://INVENTORY.EXAMPLE.COM';
const PIXELS = 6;

type Code = ReturnType<typeof encodeLabel>;
interface Cover {
  left: number;
  top: number;
  width: number;
  height: number;
}

beforeAll(async () => {
  const path = createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm');
  const wasmBinary = new Uint8Array(readFileSync(path)).buffer;
  await prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
});

async function read({ data, size }: Code, cover?: Cover): Promise<string | undefined> {
  const side = size * PIXELS;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const [column, row] = [Math.floor(x / PIXELS), Math.floor(y / PIXELS)];
      const covered =
        cover &&
        column >= cover.left &&
        column < cover.left + cover.width &&
        row >= cover.top &&
        row < cover.top + cover.height;
      if (!covered && data[row]![column]) pixels.fill(0, (y * side + x) * 4, (y * side + x) * 4 + 3);
    }
  }
  const image = { data: pixels, width: side, height: side } as Parameters<typeof readBarcodes>[0];
  const [result] = await readBarcodes(image, { tryHarder: true, maxNumberOfSymbols: 1 });
  return result?.isValid ? result.text : undefined;
}

describe('labels', () => {
  it('are readable, and small for a short address, with the strongest correction', async () => {
    for (const code of ['BIN-K7F3QX', 'ITM-T8BNC3', 'LOC-H2GE7R']) {
      expect(await read(encodeLabel(`${ADDRESS}/${code}`))).toBe(`${ADDRESS}/${code}`);
      expect(encodeLabel(`HTTPS://BINVENTORY.TEST/${code}`).size).toBe(29 + 8);
    }
  });

  it('keeps unsaved examples off the inventory site and in the same QR size', async () => {
    for (const prefix of ['loc', 'bin', 'itm']) {
      const url = 'https://inventory.test';
      const preview = encodeLabel(labelAddress(url, `${prefix}-example`));
      expect(await read(preview)).toBe(`HTTPS://PREVIEW.INVALID/${prefix.toUpperCase()}-EXAMPLE`);
      expect(preview.size).toBe(encodeLabel(labelAddress(url, `${prefix}-k7f3qx`)).size);
    }
  });

  it('keep four blank modules around the code', () => {
    const { data, size } = encodeLabel(`${ADDRESS}/BIN-K7F3QX`);
    const isEdge = (index: number) => index < 4 || index >= size - 4;
    expect(data.every((row, y) => row.every((dark, x) => !dark || !(isEdge(x) || isEdge(y))))).toBe(true);
    expect(data[4]![4]).toBe(true);
  });

  it('still read a bin label with 15% of the code covered', async () => {
    const label = encodeLabel(`${ADDRESS}/BIN-K7F3QX`);
    const modules = label.size - 8;
    const side = Math.round(Math.sqrt(modules * modules * 0.15));
    const middle = 4 + Math.floor((modules - side) / 2);
    expect(await read(label, { left: middle, top: middle, width: side, height: side })).toBe(`${ADDRESS}/BIN-K7F3QX`);
  });
});
