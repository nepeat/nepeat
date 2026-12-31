import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { readCodes } from '../src/client/scanning/read.js';
import { labelArgs, labels } from '../src/server/assistant-labels.js';
import { inTransaction } from '../src/server/context.js';
import { openDirectory } from '../src/server/directory.js';
import { takeJob, welcome } from '../src/server/printing.js';
import { labelPicture } from '../src/server/label-canvas.js';
import { labelKey, parseScan } from '../src/shared/codes.js';
import { labelAddress } from '../src/shared/label.js';
import { drawLabel, drawZebra, labelHeading, labelOf, readPicture } from '../src/shared/picture.js';
import { DOTS_PER_MM, PICTURE_WIDTH } from '../src/shared/printing.js';
import type { Thing } from '../src/shared/types.js';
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
  expect([image.width, image.height]).toEqual(length === 30 ? [400, 240] : [length * DOTS_PER_MM, PICTURE_WIDTH]);
  const canvas = createCanvas(image.width, image.height);
  const pen = canvas.getContext('2d');
  pen.drawImage(image, 0, 0);
  const pixels = pen.getImageData(0, 0, image.width, image.height);
  const hits = await readBarcodes(pixels, { formats: ['QRCode', 'Code128'] });
  return { codes: hits.map(({ text }) => text), picture: readPicture(canvas), pixels };
}

it.each([30, 100] as const)('keeps custom %i mm text separate from any inventory code and reprints the same pixels', async (length) => {
  const custom = { heading: '工具', text: 'Tür · ねじ', qr: 'https://example.org/bin-k7f3qx' };
  const input = { custom, copies: 2, length };
  const preview = await run(input);
  expect(await readJobs(app)).toEqual([]);
  const { codes, picture } = await read(preview.images![0]!, length);
  expect(codes).toEqual([`${custom.qr}#custom`]);
  expect(parseScan(codes[0]!, 'example.org')).toEqual({ text: codes[0] });
  const digest = preview.data['digest'];
  await expect(run({ ...input, copies: 1, digest }, false)).rejects.toThrow('changed');
  await run({ ...input, digest }, false);
  expect(await app.db.all('SELECT id FROM things')).toEqual([]);
  expect(await readJobs(app)).toMatchObject([{ custom }, { custom }]);
  expect(await app.db.all('SELECT picture FROM print_jobs ORDER BY id')).toEqual([{ picture }, { picture }]);
  await app.db.run("UPDATE print_jobs SET state = 'printed', picture = ''");
  const recent = await run({ recent: true });
  expect(recent.data['recent']).toMatchObject([{ id: 2, custom, length }, { id: 1, custom, length }]);
  expect((await run({ reprint: [2] })).images).toEqual(preview.images);
  const plain = await run({ custom: { heading: 'bin-k7f3qx', text: 'itm-v3mh7d' }, length });
  expect((await read(plain.images![0]!, length)).codes).toEqual([]);
});

it('refuses to cut any heading, body, or QR code and rolls back a stale reprint', async () => {
  const custom = { heading: 'Parts', text: 'Brass' };
  for (const overflow of [{ heading: 'W'.repeat(75) }, { text: 'W'.repeat(400) }, { qr: 'a'.repeat(400) }]) {
    await expect(run({ length: 'small', custom: { ...custom, ...overflow } })).rejects.toThrow('too long');
  }
  const item = await app.add({ name: 'Old lamp' });
  const args = { length: 'big', labels: [{ code: item.code }] };
  const first = await run(args);
  const { data } = await run({ ...args, digest: first.data['digest'] }, false);
  await app.db.run("UPDATE print_jobs SET state = 'printed', picture = ''");
  await app.send('PATCH', `/api/things/${item.code}`, { name: 'New lamp' });
  const again = await run({ reprint: data['jobs'] });
  expect(again.images).not.toEqual(first.images);
  expect(again.images).toEqual((await run(args)).images);
  const { deleteVersion } = await app.detail(item.code);
  expect((await app.send('DELETE', `/api/things/${item.code}?version=${deleteVersion}`)).status).toBe(204);
  expect((await run({ recent: true })).data['recent']).toMatchObject([{ removed: true }]);
  await expect(run({ reprint: data['jobs'], digest: again.data['digest'] }, false)).rejects.toThrow('removed');
  expect(await readJobs(app)).toHaveLength(1);
});

it.each([30, 100] as const)('changes only the heading on a %i mm item label and keeps both scan codes', async (length) => {
  const serialNumber = 'Demo456789aBcD';
  const item = await app.add({ name: 'Test drive', serialNumber });
  const args = { length, labels: [{ code: item.code }] };
  const serial = await run(args);
  const id = await run({ ...args, itemLabel: 'id' });
  const original = await read(id.images![0]!, length);
  const changed = await read(serial.images![0]!, length);
  expect(changed.codes.sort()).toEqual([item.code.toUpperCase(), labelAddress(SETTINGS.publicUrl, item.code)].sort());
  expect(changed.picture === original.picture).toBe(false);
  const afterBar = (length === 30 ? 46 : 48) * changed.pixels.width * 4;
  expect(Buffer.from(changed.pixels.data.subarray(afterBar)).equals(Buffer.from(original.pixels.data.subarray(afterBar)))).toBe(true);
  expect(labelHeading(labelOf(item), length)).toBe(serialNumber);
  expect(labelHeading(labelOf({ ...item, serialNumber: '' }), length)).toBe(item.code.toUpperCase());
  expect(labelHeading(labelOf({ ...item, serialNumber: 'aBcd123456789012345eFgH' }), length)).toBe('aBcd…eFgH');
  expect(labelHeading(labelOf({ ...item, serialNumber: 'aBcd12345678eFgH' }), length)).toBe(length === 30 ? 'aBcd12345678eFgH' : 'aBcd…eFgH');
  await run({ ...args, digest: serial.data['digest'] }, false);
  expect((await app.send('PUT', '/api/print/item-label', { value: 'id' })).status).toBe(204);
  expect((await run(args)).images).toEqual(id.images);
  await expect(run({ ...args, digest: serial.data['digest'] }, false)).rejects.toThrow('labels changed');
  expect(await readJobs(app)).toMatchObject([{ labelSerial: serialNumber }]);
});

it('centres one matching name below two readable codes on a Big label', async () => {
  const length = 100;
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

it.each([[30, 'small'], [100, 'big']] as const)('queues exactly the dots in the %i mm preview, also when asked for by its name', async (length, size) => {
  const { code } = await app.add({ name: 'Test lamp', type: 'asset', factoryLogin: { username: 'not-on-label' } });
  const args = { labels: [{ code: code.slice(4) }], length };
  const preview = await run(args);
  expect(await readJobs(app)).toEqual([]);
  expect(JSON.stringify(preview.data)).not.toContain('not-on-label');
  const { codes, picture, pixels } = await read(preview.images![0]!, length);
  expect(codes.sort()).toEqual([code.toUpperCase(), labelAddress(SETTINGS.publicUrl, code)].sort());
  expect((await app.send('PATCH', `/api/things/${code}`, { factoryLogin: null })).ok).toBe(true);
  expect(await run({ ...args, length: size })).toEqual({ ...preview, data: { ...preview.data, length: size } });
  const saved = await run({ ...args, length: size, digest: preview.data['digest'] }, false);
  expect(saved.images).toBeUndefined();
  const station = await welcome(app.db, crypto.randomUUID(), {
    type: 'hello', computer: crypto.randomUUID(), page: crypto.randomUUID(), name: 'Desk', problem: null, holding: [],
  });
  const job = await takeJob(app.db, station);
  expect(job).toMatchObject({ code, picture, length });
  if (length === 30) {
    const view = await app.send('POST', '/api/print/fold', { code, name: 'Test lamp' });
    expect(await view.json()).toEqual({ png: preview.images![0] });
    const bitmap = Buffer.from(job!.picture, 'base64');
    expect(bitmap).toHaveLength(12000);
    expect(bitmap.every((byte, i) => {
      for (let bit = 0; bit < 8; bit++) {
        if (pixels.data[4 * (i * 8 + bit)] !== (byte & (128 >> bit) ? 255 : 0)) return false;
      }
      return true;
    })).toBe(true);
  }
  expect(saved.data['jobs']).toEqual([job!.job]);
});

it.each(['Sponges', 'Stainless Steel Mounting Brackets', 'Bin', 'W'.repeat(200)])(
  'reads both codes of a Small label, with the bar to its edges and the whole border around the QR: %s', async (name) => {
    const code = 'bin-k7f3qx';
    const site = 'https://inventory.owo.me';
    const canvas = await labelPicture(null, { code, name, assetTag: '' }, site, 30);
    const dots = canvas.getContext('2d').getImageData(0, 0, 400, 240).data;
    const picture = { width: 400, height: 240, data: new Uint8ClampedArray(dots) } as Parameters<typeof readBarcodes>[0];
    const codes = await readBarcodes(picture, { formats: ['QRCode', 'Code128'] });
    expect(codes.map(({ text }) => text).sort()).toEqual([code.toUpperCase(), labelAddress(site, code)]);
    const found = await readCodes({ width: 400, height: 240, data: new Uint8ClampedArray(dots) });
    expect(new Set(found.map(({ raw }) => labelKey(raw)))).toEqual(new Set([code]));
    const ink = (x: number, y: number) => dots[(y * 400 + x) * 4] === 0;
    expect([253, 254, 288, 289, 343, 344, 378, 379].map((x) => ink(x, 95))).toEqual([false, true, true, false, false, true, true, false]);
    expect([0, 45, 46].flatMap((y) => [ink(0, y), ink(399, y)])).toEqual([true, true, true, true, false, false]);
    const white = Array.from({ length: 46 }, (_, y) => Array.from({ length: 400 }, (_, x) => ink(x, y)).includes(false));
    expect(Math.abs(white.indexOf(true) - (45 - white.lastIndexOf(true)))).toBeLessThanOrEqual(1);
    expect([57, 58].map((y) => ink(55, y))).toEqual([true, false]);
    if (name === 'Bin') expect(ink(100, 194)).toBe(true);
    let outside = 0;
    for (let y = 46; y < 240; y++) for (let x = 0; x < 400; x++) {
      if (!ink(x, y)) continue;
      if (y < 58 && (x < 55 || x > 344)) outside++;
      if (y >= 58 && (x < 7 || x > 378 || y >= 229)) outside++;
      if (x >= 234 && y >= 58 && (x < 254 || y < 95 || y > 219)) outside++;
    }
    expect(outside).toBe(0);
  },
);

it.each(['Soggy Badger\nLevel 1', 'Long jigsaws\nLevel 12', 'High voltage plugs and extension sockets\nLevel 3'])(
  'draws a line on a Small label as far from the name above as from the one below: %s', async (name) => {
    const canvas = createCanvas(1, 1);
    const pen = canvas.getContext('2d');
    const baselines: number[] = [];
    const write = pen.fillText.bind(pen);
    pen.fillText = (text, x, y) => {
      baselines.push(y);
      write(text, x, y);
    };
    drawLabel(canvas, { code: 'loc-k7f3qx', name, assetTag: '' }, SETTINGS.publicUrl, 30);
    const { data } = pen.getImageData(0, 0, 230, 240);
    const dark = (y: number) => Array.from({ length: 230 }, (_, x) => data[4 * (y * 230 + x)]).filter((dot) => dot === 0).length;
    const rule = Array.from({ length: 180 }, (_, i) => i + 55).find((y) => dark(y) === 207)!;
    const below = Array.from({ length: 240 - rule - 3 }, (_, i) => i + rule + 3).find(dark)!;
    const gap = rule - baselines.at(-2)!;
    expect(gap).toBeGreaterThanOrEqual(6);
    expect(Math.abs(below - rule - 3 - gap)).toBeLessThanOrEqual(1);
    const steps = baselines.slice(2, -1).map((y, i) => y - baselines[i + 1]!);
    expect(new Set(steps).size).toBeLessThanOrEqual(1);
  },
);

it.each([30, 100] as const)('draws the same shelf from the bottom up in previews, batches and reprints at %i mm', async (length) => {
  const doors = [{ from: 1, to: 2 }];
  const response = await app.send('POST', '/api/shelves', { name: '工房の棚・工具柜', tiers: 3, look: 'built-in', doors });
  const parts = await response.json() as Thing[];
  const args = { length, labels: parts.map(({ code }) => ({ code })) };
  const preview = await run(args);
  for (const [i, part] of parts.entries()) {
    const { name, code, shelfMap } = labelOf(part);
    expect(shelfMap).toEqual({ level: part.tier, levels: 3, look: 'built-in', doors });
    const view = await app.send('POST', '/api/print/fold', { name, code, length, shelfMap });
    const png = preview.images![i]!;
    expect(await view.json()).toEqual({ png });
    const { pixels, codes } = await read(png, length);
    expect(codes.sort()).toEqual([code.toUpperCase(), labelAddress(SETTINGS.publicUrl, code)].sort());
    const ink = (x: number, y: number) => pixels.data[4 * (y * pixels.width + x)] === 0;
    const y = length === 30 ? 7 : 8;
    const x = Array.from({ length: 100 }, (_, i) => i).find((i) => !ink(i, y))!;
    const rows = [y + 7, y + 16, y + 25];
    expect(rows.map((row) => ink(x + 22, row))).toEqual([3, 2, 1].map((n) => n === part.tier));
    expect(rows.map((row) => ink(x + 3, row))).toEqual([false, true, true]);
    const plain = await labelPicture(null, { name, code, assetTag: '' }, SETTINGS.publicUrl, length);
    const before = plain.getContext('2d').getImageData(0, 0, plain.width, plain.height).data;
    const changes = pixels.data.some((v, at) => {
      const dot = Math.floor(at / 4);
      const col = dot % pixels.width;
      const row = Math.floor(dot / pixels.width);
      return v !== before[at] && (col < x || col >= x + 40 || row < y || row >= y + 32);
    });
    expect(changes).toBe(false);
  }
  const saved = await run({ ...args, digest: preview.data['digest'] }, false);
  await app.db.run("UPDATE print_jobs SET state = 'printed', picture = ''");
  expect((await run({ reprint: saved.data['jobs'] })).images).toEqual(preview.images);
});

it('keeps shelf styles and tall level numbers distinct, without marking anything stored on a level', async () => {
  const response = await app.send('POST', '/api/shelves', { name: 'Studio', tiers: 5, look: 'wire' });
  const [shelf, top] = await response.json() as Thing[];
  const label = labelOf(top!);
  expect(label.shelfMap).toEqual({ level: 5, levels: 5, look: 'wire', doors: [] });
  const draw = async (shelfMap: NonNullable<typeof label.shelfMap>) =>
    readPicture(await labelPicture(null, { ...label, shelfMap }, SETTINGS.publicUrl, 30));
  const map = label.shelfMap!;
  const designs = [map, { ...map, look: 'steel' as const }, ...[0, 1, 29, 30].map(level => ({ ...map, level, levels: 30 }))];
  expect(new Set(await Promise.all(designs.map(draw))).size).toBe(designs.length);
  expect(labelOf(shelf!, 'pole').shelfMap).toBeUndefined();
  const bin = await app.add({ type: 'bin', name: 'Level 2', parent: top!.id });
  const item = await app.add({ name: 'Camera', parent: bin.id, serialNumber: 'SN12345678' });
  for (const thing of [bin, item]) {
    const { code, name, assetTag, serialNumber } = thing;
    for (const length of [30, 100] as const) {
      const plain = await labelPicture(null, { code, name, assetTag, labelSerial: serialNumber || undefined }, SETTINGS.publicUrl, length);
      expect(readPicture(await labelPicture(null, labelOf(thing), SETTINGS.publicUrl, length)) === readPicture(plain)).toBe(true);
    }
  }
});

it('keeps a case’s owner above its name and draws equal drawers at the same proportions', async () => {
  const organizer = Array.from({ length: 3 }, () => ({ columns: 1, height: 1 }));
  const box = await app.add({ type: 'bin', name: 'Crafts', organizer });
  const part = await app.add({ type: 'bin', name: 'Case', parent: box.id, drawer: 'B1' });
  const label = labelOf(part);
  expect(label).toMatchObject({ name: 'Crafts\nCase', drawerMap: { rows: organizer, position: 'B1' } });
  const pictures = await Promise.all([1, 2, 3].map(async height => {
    const drawerMap = { rows: organizer.map(row => ({ ...row, height })), position: 'B1' };
    return readPicture(await labelPicture(null, { ...label, drawerMap }, SETTINGS.publicUrl, 30));
  }));
  expect(new Set(pictures).size).toBe(1);
});

it.each([30, 100] as const)('marks a tower and a dense organizer from the top left on %i mm tape', async (length) => {
  for (const [count, columns, positions] of [[3, 1, ['A1', 'B1', 'C1']], [6, 8, ['A1', 'C5', 'F8']]] as const) {
    const rows = Array.from({ length: count }, () => ({ height: 1, columns }));
    const box = await app.add({ type: 'bin', name: 'Supplies', organizer: rows });
    const labels = [];
    for (const drawer of positions) {
      const bin = await app.add({ type: 'bin', name: 'Card stock', parent: box.id, drawer });
      labels.push({ code: bin.code });
    }
    const args = { labels, length };
    const preview = await run(args);
    for (const [index, position] of positions.entries()) {
      const { code } = labels[index]!;
      const view = await app.send('POST', '/api/print/fold', { code, name: 'Card stock', length, drawerMap: { rows, position } });
      const png = preview.images![index]!;
      expect(await view.json()).toEqual({ png });
      const { pixels, codes } = await read(png, length);
      expect(codes.sort()).toEqual([code.toUpperCase(), labelAddress(SETTINGS.publicUrl, code)].sort());
      const ink = (x: number, y: number) => pixels.data[4 * (y * pixels.width + x)] === 0;
      const y = length === 30 ? 7 : 8;
      const x = Array.from({ length: 100 }, (_, i) => i).find((i) => !ink(i, y))!;
      const points = columns === 1 ? [[12, 7], [12, 16], [12, 24]] : [[8, 8], [22, 14], [32, 24]];
      expect(points.map(([dx, dy]) => ink(x + dx!, y + dy!))).toEqual(positions.map(p => p === position));
    }
    const saved = await run({ ...args, digest: preview.data['digest'] }, false);
    await app.db.run("UPDATE print_jobs SET state = 'printed', picture = ''");
    expect((await run({ reprint: saved.data['jobs'] })).images).toEqual(preview.images);
  }
});

it('keeps the slot map and both names beside the slot’s own QR on a 30 mm label', async () => {
  const bin = await app.add({ type: 'bin', name: 'Small parts', split: { axis: 'across', cuts: [2] } });
  const [left] = (await app.detail(bin.id)).contents;
  const preview = await run({ length: 30, labels: [{ code: left!.code }] });
  const { pixels, codes } = await read(preview.images![0]!, 30);
  expect(codes.sort()).toEqual([left!.code.toUpperCase(), labelAddress(SETTINGS.publicUrl, left!.code)].sort());
  const dark = (x: number, y: number) => pixels.data[4 * (y * 400 + x)] === 0;
  const hasInk = (x: number, y: number, w: number, h: number) =>
    Array.from({ length: w * h }, (_, i) => dark(x + i % w, y + Math.floor(i / w))).some(Boolean);
  const rule = Array.from({ length: 180 }, (_, i) => i + 55).find((y) => Array.from({ length: 207 }, (_, i) => dark(15 + i, y)).every(Boolean))!;
  expect(hasInk(7, 60, 220, rule - 60)).toBe(true);
  const row = rule + 40;
  const start = Array.from({ length: 200 }, (_, i) => i + 7).find((x) => dark(x, row))!;
  expect([4, 30, 44].map((dx) => dark(start + dx, row))).toEqual([true, false, false]);
  expect(hasInk(start + 60, rule + 6, 228 - start - 60, 220 - rule)).toBe(true);
});

it('draws every line at its natural proportions on every tape length and Zebra size', () => {
  const canvas = createCanvas(1, 1);
  const pen = canvas.getContext('2d');
  const write = pen.fillText.bind(pen);
  const drawn: { text: string; font: string; y: number }[] = [];
  pen.fillText = (text, x, y, maxWidth) => {
    const transform = pen.getTransform();
    expect(transform.a).toBe(transform.d);
    expect(maxWidth).toBeUndefined();
    drawn.push({ text, font: pen.font, y });
    write(text, x, y);
  };
  const site = 'https://gear.example.org';
  const bin = { code: 'bin-example', name: 'Cloudy Otter\nLevel 1', assetTag: '' };
  const slotMap = { split: { axis: 'across' as const, cuts: [2] }, position: 'Left', bin: 'Spare parts', name: 'Left' };
  const consumable = { id: 'sample', code: 'itm-v3mh7d', name: 'Red repair clips and fasteners' };
  for (const length of [30, 100] as const) {
    drawn.length = 0;
    drawLabel(canvas, bin, site, length);
    expect(drawn.some(({ text }) => text === 'BIN-EXAMPLE')).toBe(true);
    if (length === 30) {
      expect(drawn.some(({ text }) => text === 'Level 1')).toBe(true);
      expect(new Set(drawn.slice(1).map(({ font }) => font)).size).toBe(1);
      const checkBaselines = (after = 0) => {
        const lines = drawn.slice(1, drawn.length - after);
        expect(lines.length).toBeGreaterThanOrEqual(3 - after);
        expect(new Set(lines.slice(1).map(({ y }, i) => y - lines[i]!.y)).size).toBe(1);
      };
      checkBaselines(1);
      drawn.length = 0;
      drawLabel(canvas, { ...bin, name: 'High voltage plugs and extension sockets' }, site, length);
      checkBaselines();
      drawn.length = 0;
      drawLabel(canvas, { ...bin, name: 'Electroencephalographymachines' }, site, length);
      const lines = drawn.slice(1).map(({ text }) => text);
      expect(lines.length).toBeGreaterThan(1);
      expect(lines.slice(0, -1).every((text) => text.endsWith('-'))).toBe(true);
      expect(lines.join('').replaceAll('-', '')).toBe('Electroencephalographymachines');
    }
    drawLabel(canvas, { ...bin, slotMap }, site, length);
    if (length === 30) continue;
    drawLabel(canvas, { ...bin, consumable }, site, length);
    drawLabel(canvas, { ...bin, slotMap, consumable }, site, length);
    drawLabel(canvas, bin, site, length, new Uint8ClampedArray(100), true);
  }
  for (const dpi of [203, 300] as const) drawZebra(canvas, bin, site, dpi);
});

it.each([
  { code: 'bin-k7f3qx', name: 'Cable tote', assetTag: '' },
  { code: 'loc-gjpqy2', name: 'Soggy Badger\nLevel 1', assetTag: '' },
  { code: 'itm-t8bnc3', name: 'Cold weather camping equipment, stoves and spare tent pegs', assetTag: 'HOME-0003' },
  { code: 'bin-m4h8we', name: 'Bin', assetTag: '' },
])('reads both codes of a Big label, with a column for them and the name beside it: $code', async (label) => {
  const site = 'https://inventory.owo.me';
  const canvas = await labelPicture(null, label, site, 100);
  const { data } = canvas.getContext('2d').getImageData(0, 0, 800, 400);
  const picture = { width: 800, height: 400, data: new Uint8ClampedArray(data) } as Parameters<typeof readBarcodes>[0];
  const codes = await readBarcodes(picture, { formats: ['QRCode', 'Code128'] });
  expect(codes.map(({ text }) => text).sort()).toEqual([label.code.toUpperCase(), labelAddress(site, label.code)].sort());
  const box = (x0: number, y0: number, x1: number, y1: number) => {
    const found: [number, number][] = [];
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (data[4 * (y * 800 + x)] === 0) found.push([x, y]);
    const [xs, ys] = [found.map(([x]) => x).sort((a, b) => a - b), found.map(([, y]) => y)];
    return [xs[0], ys[0], xs.at(-1), ys.at(-1)];
  };
  expect(box(0, 0, 800, 1)).toEqual([0, 0, 349, 0]);
  expect(box(0, 0, 371, 48)).toEqual([0, 0, 349, 47]);
  expect(box(0, 48, 371, 345)).toEqual([63, 84, 287, 308]);
  expect(box(0, 345, 371, 400)).toEqual([30, 345, 319, 392]);
  const [left, top, right, bottom] = box(371, 0, 800, 400) as [number, number, number, number];
  expect(right).toBeLessThan(780);
  if (label.name === 'Bin') return expect([left, top, right, bottom]).toEqual([371, 262, 778, 264]);
  expect(top).toBeGreaterThanOrEqual(14);
  expect(bottom).toBeLessThan(386);
});

it('writes the whole name of a split bin on a 100 mm label, with the map beside the name of the slot', () => {
  const canvas = createCanvas(1, 1);
  const pen = canvas.getContext('2d');
  const write = pen.fillText.bind(pen);
  let drawn: { text: string; font: string; x: number; y: number }[] = [];
  pen.fillText = (text, x, y) => {
    drawn.push({ text, font: pen.font, x, y });
    write(text, x, y);
  };
  const label = { code: 'bin-example', name: '', assetTag: '' };
  const split = { axis: 'across' as const, cuts: [2] };
  for (const bin of ['Hardware tote', 'Smart home dongles and adapters', 'Box of assorted adapters, chargers and spare parts for everything that is no longer in the house']) {
    drawn = [];
    drawLabel(canvas, { ...label, slotMap: { split, position: 'Left', name: 'Left', bin } }, 'https://gear.example.org', 100);
    const [code, ...names] = drawn;
    const slot = names.pop()!;
    expect(code!.text).toBe('BIN-EXAMPLE');
    expect(names.map(({ text }) => text).join(' ')).toBe(bin);
    expect(slot.text).toBe('Left');
    expect(new Set([...names, slot].map(({ font }) => font)).size).toBe(1);
    expect(new Set(names.map(({ x }) => x))).toEqual(new Set([371]));
    const dots = pen.getImageData(0, 0, 800, 400).data;
    const ink = (x: number, y: number) => dots[4 * (Math.round(y) * 800 + Math.round(x))] === 0;
    const side = slot.x - 12 - 371;
    expect([0.17, 0.5, 0.83].map((part) => ink(371 + side * part, slot.y - 12))).toEqual([true, false, false]);
    const rows = Array.from({ length: 400 }, (_, y) => y).filter((y) => Array.from({ length: 429 }, (_, x) => ink(371 + x, y)).some(Boolean));
    expect(rows[0]).toBeGreaterThanOrEqual(14);
    expect(rows.at(-1)).toBeLessThan(386);
    expect(Math.abs(rows[0]! - (399 - rows.at(-1)!))).toBeLessThanOrEqual(2);
  }
});

it.each([30, 100, 203, 300] as const)('keeps the level and separates long lines of both names at %i', (size) => {
  const canvas = createCanvas(1, 1);
  const pen = canvas.getContext('2d');
  const lines: { text: string; top: number; bottom: number }[] = [];
  pen.fillText = (text, _x, y) => {
    const metrics = pen.measureText(text);
    lines.push({ text, top: y - metrics.actualBoundingBoxAscent, bottom: y + metrics.actualBoundingBoxDescent });
  };
  const draw = (name: string) => {
    lines.length = 0;
    const label = { code: 'loc-k7f3qx', name, assetTag: '' };
    if (size === 30 || size === 100) drawLabel(canvas, label, SETTINGS.publicUrl, size);
    else drawZebra(canvas, label, SETTINGS.publicUrl, size);
    return lines.slice(1);
  };
  const long = draw(`${'Ág'.repeat(90)}\n${'Ág'.repeat(40)}`);
  expect(long.some(({ text }) => text.endsWith('…'))).toBe(true);
  for (const [i, line] of long.slice(1).entries()) expect(line.top).toBeGreaterThan(long[i]!.bottom);
  const level = draw('North\nBench\nLevel 2');
  expect(level.map(({ text }) => text).join(' ')).toBe('North Bench Level 2');
  expect(level.at(-1)!.text).toBe('Level 2');
});

it('goes on after a hyphen with a word that is wider than its line, wherever there is room for another', () => {
  const canvas = createCanvas(1, 1);
  const pen = canvas.getContext('2d');
  const write = pen.fillText.bind(pen);
  let drawn: string[] = [];
  pen.fillText = (text, x, y) => {
    drawn.push(text);
    write(text, x, y);
  };
  const site = 'https://gear.example.org';
  const label = { code: 'bin-example', assetTag: '' };
  const linesOf = (draw: () => void) => {
    drawn = [];
    draw();
    return drawn.filter((text) => ![label.code, 'BIN-EXAMPLE', 'BIN', 'ITEM', 'itm-v3mh7d', 'Clips'].includes(text));
  };
  const long = 'Electroencephalographymachines';
  for (const name of [`${long} and spares`, `Two ${long}`]) {
    for (const draw of [
      () => drawLabel(canvas, { ...label, name }, site, 30),
      () => drawLabel(canvas, { ...label, name }, site, 100),
      () => drawZebra(canvas, { ...label, name }, site, 203),
      () => drawZebra(canvas, { ...label, name }, site, 300),
    ]) {
      const lines = linesOf(draw);
      expect(lines.join(' ')).not.toContain('…');
      expect(lines.join(' ').replaceAll('- ', '')).toBe(name);
    }
  }
  const consumable = { id: 'sample', code: 'itm-v3mh7d', name: 'Clips' };
  const paired = linesOf(() => drawLabel(canvas, { ...label, name: long, consumable }, site, 100));
  expect(paired[0]).toMatch(/-$/);
});

it('reads the pole barcode and both combined codes, and binds the whole batch to the digest', async () => {
  const bin = await app.add({ type: 'bin', name: 'Drawer' });
  const item = await app.add({ type: 'consumable', name: 'Clips', parent: bin.id });
  const args = { length: 100, labels: [{ code: bin.code, pole: true }, { code: bin.code, consumable: item.code }] };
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
  for (const length of [42, 75, 'medium']) expect(labelArgs.safeParse({ length, labels: [{ code }] }).success).toBe(false);
  await expect(run({ length: 30, labels: [{ code, pole: true }] })).rejects.toThrow('big only');
  await expect(run({ length: 'small', labels: [{ code, consumable: item.code }] })).rejects.toThrow('big only');
  await expect(run({ length: 100, labels: [{ code }, { code, consumable: item.code }] })).rejects.toThrow('not in this bin');
  expect(await readJobs(app)).toEqual([]);
});
