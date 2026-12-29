import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { beforeAll, expect, it } from 'vitest';
import { prepareZXingModule as prepareReader } from 'zxing-wasm/reader';
import { prepareZXingModule as prepareWriter } from 'zxing-wasm/writer';
import { CLEAR, render, type Placed } from '../bench/scene.js';
import { readTiles } from '../src/client/rack-scan/read.js';

beforeAll(async () => {
  const wasm = (path: string) => new Uint8Array(readFileSync(createRequire(import.meta.url).resolve(path))).buffer;
  prepareWriter({ overrides: { wasmBinary: wasm('zxing-wasm/writer/zxing_writer.wasm') } });
  await prepareReader({ overrides: { wasmBinary: wasm('zxing-wasm/reader/zxing_reader.wasm') }, fireImmediately: true });
});

const pose = { x: 0, y: 0, rotation: 0, tilt: 0, tiltAxis: 0, pixelsPerModule: 3 };
const bars: Placed = { label: { format: 'Code128', text: 'LOC-Q6R4PJ' }, pose };
const qr: Placed = { label: { format: 'QRCode', text: 'HTTPS://GEAR.EXAMPLE.ORG/LOC-Q6R4PJ' }, pose };

async function scan(placed: Placed[]) {
  const picture = await render({ width: 920, height: 640, seed: 7, placed, conditions: { ...CLEAR, blur: 1 } });
  const result = await readTiles(picture.width, picture.height, 'gear.example.org', () => picture, () => {});
  return result.codes;
}

it('reads slanted Code 128 bars when the QR is hidden but ignores a product barcode', async () => {
  const codes = await scan([
    { ...bars, pose: { ...pose, x: 210, rotation: -68 } },
    { label: { format: 'Code128', text: 'ITEM-234' }, pose: { ...pose, x: -200 } },
  ]);
  expect(codes.map(c => c.code)).toEqual(['loc-q6r4pj']);
  const x = codes[0]!.label.reduce((sum, p) => sum + p[0], 0) / 4;
  expect(x).toBeCloseTo(.73, 1);
});

it('uses the square as the landmark when bars and a QR identify the same thing', async () => {
  const codes = await scan([
    { ...bars, pose: { ...pose, x: -160 } },
    { ...qr, pose: { ...pose, x: 250, pixelsPerModule: 5 } },
  ]);
  expect(codes).toHaveLength(1);
  expect(codes[0]!.label.every(([x]) => x > .6)).toBe(true);
});

it('reads a curved QR on a pole', async () => {
  const codes = await scan([{
    ...qr, pose: { ...pose, rotation: -90, tilt: 20, pixelsPerModule: 5 },
    cylinder: { diameterMm: 25, turn: 0 },
  }]);
  expect(codes.map(c => c.code)).toEqual(['loc-q6r4pj']);
});
