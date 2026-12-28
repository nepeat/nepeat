import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { labelArgs, labels } from '../src/server/assistant-labels.js';
import { inTransaction } from '../src/server/context.js';
import { openDirectory } from '../src/server/directory.js';
import { takeJob, welcome } from '../src/server/printing.js';
import { labelAddress } from '../src/shared/label.js';
import { readPicture } from '../src/shared/picture.js';
import { DOTS_PER_MM, PICTURE_WIDTH } from '../src/shared/printing.js';
import { SETTINGS, startApp, type TestApp } from './helpers.js';
import { readJobs } from './printing.js';

let app: TestApp;
beforeAll(() => {
  const wasm = readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm'));
  prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(wasm).buffer } });
});
beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

async function run(input: unknown, preview = true) {
  const args = labelArgs.parse(input);
  const rollback = new Error('Preview');
  let result: Awaited<ReturnType<typeof labels>>;
  try {
    await app.db.transaction(async (queries) => {
      const actor = {
        userId: 1, now: Date.now(),
        db: inTransaction(app.db, queries),
      };
      result = await labels(actor, openDirectory(app.directory), SETTINGS.publicUrl, args, preview);
      if (preview) throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
  return result!;
}

async function read(png: string, length: number) {
  const image = await loadImage(Buffer.from(png, 'base64'));
  expect([image.width, image.height]).toEqual([length * DOTS_PER_MM, PICTURE_WIDTH]);
  const canvas = createCanvas(image.width, image.height);
  const pen = canvas.getContext('2d');
  pen.drawImage(image, 0, 0);
  const pixels = pen.getImageData(0, 0, image.width, image.height);
  const hits = await readBarcodes(pixels, { formats: ['QRCode', 'Code128'] });
  return { codes: hits.map(({ text }) => text), picture: readPicture(canvas), pixels };
}

it.each([75, 100])('centres one matching name below two readable codes at %i mm', async (length) => {
  const bin = await app.add({ type: 'bin', name: 'Dye Bags' });
  const item = await app.add({ type: 'consumable', name: 'dyebags', parent: bin.id });
  const args = { length, labels: [{ code: bin.code, consumable: item.code }] };
  const preview = async () => read((await run(args)).images![0]!, length);
  const { codes, pixels, picture } = await preview();
  expect(codes.sort()).toEqual([bin, item].map(({ code }) => labelAddress(SETTINGS.publicUrl, code)));
  const { width, data } = pixels;
  const divider = (y: number) => 4 * (y * width + width / 2);
  expect(data[divider(280)]).toBe(0);
  expect(data[divider(296)]).toBe(255);
  const columns = new Set<number>();
  for (let dot = 300 * width; dot < 360 * width; dot++) {
    if (data[4 * dot] === 0) columns.add(dot % width);
  }
  expect(Math.min(...columns)).toBeGreaterThan(width / 4);
  expect(Math.max(...columns)).toBeLessThan(3 * width / 4);
  expect(Math.abs(Math.min(...columns) + Math.max(...columns) - width)).toBeLessThan(8);
  expect(data.lastIndexOf(0)).toBeLessThan(360 * width * 4);

  const rename = (name: string) => app.send('PATCH', `/api/things/${item.code}`, { name });
  expect((await rename(bin.name)).ok).toBe(true);
  expect((await preview()).picture === picture).toBe(true);
  expect((await rename('Dye-Bags')).ok).toBe(true);
  expect((await preview()).pixels.data[divider(296)]).toBe(0);
});

it.each([42, 75, 100])('queues exactly the dots in the %i mm preview', async (length) => {
  const { code } = await app.add({ name: 'Test lamp', type: 'asset', factoryLogin: { username: 'not-on-label' } });
  const args = { labels: [{ code: code.slice(4) }], length };
  const preview = await run(args);
  expect(await readJobs(app)).toEqual([]);
  expect(JSON.stringify(preview.data)).not.toContain('not-on-label');
  const { codes, picture } = await read(preview.images![0]!, length);
  expect(codes).toEqual([labelAddress(SETTINGS.publicUrl, code)]);
  expect((await app.send('PATCH', `/api/things/${code}`, { factoryLogin: null })).ok).toBe(true);
  const saved = await run({ ...args, digest: preview.data['digest'] }, false);
  expect(saved.images).toBeUndefined();
  const station = await welcome(app.db, crypto.randomUUID(), {
    type: 'hello', computer: crypto.randomUUID(), page: crypto.randomUUID(), name: 'Desk', problem: null, holding: [],
  });
  const job = await takeJob(app.db, station);
  expect(job).toMatchObject({ code, picture, length });
  expect(saved.data['jobs']).toEqual([job!.job]);
});

it('reads the pole barcode and both combined codes, and binds the whole batch to the digest', async () => {
  const bin = await app.add({ type: 'bin', name: 'Drawer' });
  const item = await app.add({ type: 'consumable', name: 'Clips', parent: bin.id });
  const args = { length: 75, labels: [{ code: bin.code, pole: true }, { code: bin.code, consumable: item.code }] };
  const preview = await run(args);
  const pole = await read(preview.images![0]!, args.length);
  const pair = await read(preview.images![1]!, args.length);
  const address = labelAddress(SETTINGS.publicUrl, bin.code);
  expect(pole.codes).toEqual(expect.arrayContaining([address, bin.code.toUpperCase()]));
  expect(pair.codes).toEqual(expect.arrayContaining([address, labelAddress(SETTINGS.publicUrl, item.code)]));
  const approved = { ...args, digest: preview.data['digest'] };
  expect((await app.send('PATCH', `/api/things/${item.code}`, { name: 'Paper clips' })).ok).toBe(true);
  await expect(run(approved, false)).rejects.toThrow('labels changed');
  expect(await readJobs(app)).toEqual([]);
  const updated = await run(args);
  await run({ ...args, digest: updated.data['digest'] }, false);
  expect(await readJobs(app)).toMatchObject([{ consumable: { code: item.code } }, { pole: true }]);
});

it('validates designs and actual bin membership even during preview', async () => {
  const { code } = await app.add({ type: 'bin', name: 'Small box' });
  const item = await app.add({ type: 'consumable', name: 'Pins' });
  await expect(run({ length: 42, labels: [{ code, pole: true }] })).rejects.toThrow('75 or 100');
  await expect(run({ length: 100, labels: [{ code }, { code, consumable: item.code }] })).rejects.toThrow('not in this bin');
  expect(await readJobs(app)).toEqual([]);
});
