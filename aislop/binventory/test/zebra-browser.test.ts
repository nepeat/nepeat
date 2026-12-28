import { connect } from 'node:net';
import { build } from 'vite';
import { beforeAll, expect, it } from 'vitest';
import { readBarcodes } from 'zxing-wasm/reader';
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
    const picture = await page.evaluate<string>(`(() => {
      const canvas = document.createElement('canvas');
      label.drawZebra(canvas, ${JSON.stringify(thing)}, 'https://gear.example.org', ${dpi});
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      if (!pixels.every(dot => dot === 0 || dot === 255)) throw new Error('Gray dots in the preview');
      return label.readZebra(canvas);
    })()`);
    socket.write(zebraCommands(dpi, Buffer.from(picture, 'base64')));
  }
  await expect.poll(() => printer.labels.length).toBe(2);
  expect(printer.errors).toEqual([]);
  expect(printer.labels.map(({ text, ecLevel }) => [text, ecLevel])).toEqual([
    ['HTTPS://GEAR.EXAMPLE.ORG/ITM-T6RN3X', 'H'],
    [printerCode, 'H'],
  ]);
  for (const { width, height, data } of printer.labels) {
    const ink = (x: number, y: number) => data[(y * width + x) * 4] === 0;
    const rows = Array.from({ length: height }, (_, y) => y);
    const columns = Array.from({ length: width }, (_, x) => x);
    expect(rows.some((y) => ink(0, y) || ink(width - 1, y))).toBe(false);
    expect(columns.some((x) => ink(x, 0) || ink(x, height - 1))).toBe(false);
    const text = rows.filter((y) => columns.some((x) => x > height && ink(x, y)));
    expect(text[0]).toBeLessThan(height / 2);
    expect(text.at(-1)).toBeGreaterThan(height / 2);
  }

  for (const length of [30, 75, 100]) {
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
