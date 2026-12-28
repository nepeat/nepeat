import { connect } from 'node:net';
import { build } from 'vite';
import { beforeAll, expect, it } from 'vitest';
import { readBarcodes } from 'zxing-wasm/reader';
import '../src/server/label-canvas.js';
import { barsOf } from '../src/shared/bars.js';
import { labelCommands } from '../src/shared/tspl.js';
import { zebraCommands } from '../src/shared/zpl.js';
import { openChromium } from './browser-app.js';
import { flatLabel } from './label-camera.js';
import { startZebra } from './zebra-printer.js';

let script: string;
beforeAll(async () => {
  const output = await build({
    configFile: false,
    logLevel: 'error',
    build: { lib: { entry: 'src/client/printing/picture.ts', name: 'label', formats: ['iife'] }, write: false },
  });
  if (!Array.isArray(output)) throw new Error('Missing label renderer');
  script = output[0]!.output[0].code;
});

it.for([203, 300] as const)('reads an address and a printer sticker from the %i dpi print head', async (dpi, { onTestFinished }) => {
  const printer = await startZebra({ port: 0, dpi });
  onTestFinished(printer.stop);
  const page = await (await openChromium()).newPage();
  onTestFinished(() => page.context().close());
  await page.addScriptTag({ content: script });
  const socket = connect(printer.port, '127.0.0.1');
  onTestFinished(() => { socket.destroy(); });
  const item = { code: 'itm-t6rn3x', name: 'Pocket telescope', assetTag: '' };
  const printerCode = dpi === 203 ? 'prn-1' : '192.0.2.4';
  const sticker = { code: 'prn-1', name: 'Studio printer', assetTag: '', printerCode };
  for (const thing of [item, sticker]) {
    const bars = [...await barsOf(thing.code)];
    const picture = await page.evaluate<string>(`(() => {
      const canvas = document.createElement('canvas');
      label.drawZebra(canvas, ${JSON.stringify(thing)}, 'https://gear.example.org', ${dpi}, new Uint8ClampedArray(${JSON.stringify(bars)}));
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      if (!pixels.every(dot => dot === 0 || dot === 255)) throw new Error('Gray dots in the preview');
      return label.readZebra(canvas);
    })()`);
    socket.write(zebraCommands(dpi, Buffer.from(picture, 'base64')));
  }
  await expect.poll(() => printer.labels.length).toBe(2);
  expect(printer.errors).toEqual([]);
  expect(printer.labels.map(({ text, ecLevel }) => [text, ecLevel])).toEqual([
    ['HTTPS://GEAR.EXAMPLE.ORG/ITM-T6RN3X', 'M'],
    [printerCode, 'M'],
  ]);
  const bar = dpi === 203 ? 34 : 50;
  const module = dpi === 203 ? 2 : 3;
  for (const [at, { width, height, data }] of printer.labels.entries()) {
    const ink = (x: number, y: number) => data[(y * width + x) * 4] === 0;
    const rows = Array.from({ length: height }, (_, y) => y);
    const columns = Array.from({ length: width }, (_, x) => x);
    expect(columns.every((x) => ink(x, 0) && ink(x, bar - 1))).toBe(true);
    expect(rows.every((y) => ink(0, y) === y < bar && ink(width - 1, y) === y < bar)).toBe(true);
    expect(columns.some((x) => ink(x, height - 1))).toBe(false);
    const bars = columns.filter((x) => ink(x, bar));
    expect(bars[0]).toBeGreaterThanOrEqual(10 * module);
    expect(bars.at(-1)).toBeLessThan(width - 10 * module);
    const [barcode] = await readBarcodes({ data, width, height } as Parameters<typeof readBarcodes>[0], { formats: ['Code128'] });
    expect(barcode?.text).toBe([item, sticker][at]!.code.toUpperCase());
  }

  for (const length of [30, 100]) {
    const picture = await page.evaluate<string>(`(() => {
      const canvas = document.createElement('canvas');
      label.drawLabel(canvas, ${JSON.stringify(sticker)}, 'https://gear.example.org', ${length});
      return label.readPicture(canvas);
    })()`);
    const tape = flatLabel(Buffer.from(labelCommands(length, Buffer.from(picture, 'base64'))));
    const [qr] = await readBarcodes(tape as Parameters<typeof readBarcodes>[0], { formats: ['QRCode'] });
    expect(qr?.text).toBe(printerCode);
  }
});
