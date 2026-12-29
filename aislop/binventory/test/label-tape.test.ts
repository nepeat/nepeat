import { expect, it } from 'vitest';
import { readBarcodes } from 'zxing-wasm/reader';
import { labelPicture } from '../src/server/label-canvas.js';
import { labelAddress } from '../src/shared/label.js';
import { readPicture } from '../src/shared/picture.js';
import { labelCommands } from '../src/shared/tspl.js';
import { cutLabel } from './label-camera.js';

const site = 'https://gear.example.org';

it.each([
  [30, 'itm-t6rn3x', 'Telescope'],
  [30, 'loc-gjpqy2', 'Soggy Badger\nLevel 1'],
  [100, 'itm-t6rn3x', 'Pocket telescope'],
  [100, 'loc-gjpqy2', 'Soggy Badger\nLevel 1'],
] as const)('gives the code room in its bar on %i mm of tape, with black over the edges, wherever the tape lies: %s', async (length, code, name) => {
  const canvas = await labelPicture(null, { code, name, assetTag: '' }, site, length);
  const job = Buffer.from(labelCommands(length, Buffer.from(readPicture(canvas), 'base64')));
  for (const across of [-4, 0, 4]) for (const along of [-4, 0, 2]) {
    const label = cutLabel(job, { across, along });
    const { data, width, height } = label;
    const ink = (x: number, y: number) => data[(y * width + x) * 4] === 0;
    const end = length === 30 ? width : 340;
    const bar = Array.from({ length: height }, (_, y) => y).findIndex((y) => !ink(0, y));
    const row = (y: number) => Array.from({ length: end }, (_, x) => ink(x, y));
    const written = Array.from({ length: bar }, (_, y) => row(y).includes(false));
    const [above, below] = [written.indexOf(true), bar - 1 - written.lastIndexOf(true)];
    expect(Math.min(above, below)).toBeGreaterThanOrEqual(5);
    if (!across && !along) expect(Math.abs(above - below)).toBeLessThanOrEqual(2);
    expect(row(0)).not.toContain(false);
    expect(written.every((_, y) => ink(0, y) && ink(end - 1, y))).toBe(true);
    for (let y = bar; y < height; y++) for (let x = 0; x < 4; x++) expect(ink(x, y)).toBe(false);
    const codes = await readBarcodes(label as Parameters<typeof readBarcodes>[0], { formats: ['QRCode', 'Code128'] });
    expect(codes.map(({ text }) => text).sort()).toEqual([code.toUpperCase(), labelAddress(site, code)].sort());
  }
});
