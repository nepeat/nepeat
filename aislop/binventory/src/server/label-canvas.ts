import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { prepareZXingModule } from 'zxing-wasm/writer';
import { barsOf } from '../shared/bars.js';
import { drawLabel, type LabelContent } from '../shared/picture.js';
import { SMALL_LENGTH } from '../shared/printers.js';
import type { LabelLength } from '../shared/printing.js';
import { readLabelFont } from './label-font.js';
import type { FileStore } from './storage.js';

const resolve = createRequire(import.meta.url).resolve;
for (const weight of [600, 700]) {
  for (const set of ['vietnamese', 'latin-ext', 'latin']) {
    const font = resolve(`@fontsource/barlow-semi-condensed/files/barlow-semi-condensed-${set}-${weight}-normal.woff2`);
    if (!GlobalFonts.registerFromPath(font, 'Barlow Semi Condensed', { weight })) throw new Error('Cannot load the label font.');
  }
}

const writer = readFileSync(resolve('zxing-wasm/writer/zxing_writer.wasm'));
prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(writer).buffer } });

export const labelCanvas = () => createCanvas(1, 1);

const FONT_WITHIN = 3000;

/** Null when there is none or it does not arrive, because a label never waits for its font. */
export async function drawingFont(files: FileStore) {
  const read = async () => {
    const font = await readLabelFont(files);
    return font && Buffer.from(await font.arrayBuffer());
  };
  const late = new Promise<null>((resolve) => { setTimeout(resolve, FONT_WITHIN, null).unref(); });
  return Promise.race([read(), late]).catch(() => null);
}

export function withLabelFont(font: Buffer | null, draw: () => void) {
  let key;
  try {
    key = font && GlobalFonts.register(font, 'Label code', { weight: 700 });
  } catch {
    return draw();
  }
  try {
    draw();
  } finally {
    if (key) GlobalFonts.remove(key);
  }
}

export async function labelPicture(font: Buffer | null, label: LabelContent, publicUrl: string, length: LabelLength, pole = false) {
  const bars = pole || length === SMALL_LENGTH ? await barsOf(label.code) : undefined;
  const canvas = labelCanvas();
  withLabelFont(font, () => drawLabel(canvas, label, publicUrl, length, bars));
  return canvas;
}
