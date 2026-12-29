import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { prepareZXingModule } from 'zxing-wasm/writer';
import { barsOf } from '../shared/bars.js';
import { customCode, drawCustom, drawLabel, drawZebra, textOf, type LabelContent } from '../shared/picture.js';
import type { CustomLabel, LabelLength } from '../shared/printing.js';
import { fail } from './context.js';
import { readLabelFont } from './label-font.js';
import { lettersFor, type Letters } from './label-letters.js';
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

function withLetters(parts: Letters['parts'], draw: () => void) {
  const keys: NonNullable<ReturnType<typeof GlobalFonts.register>>[] = [];
  try {
    for (const { data, family } of parts) {
      const key = GlobalFonts.register(data, family, { weight: 700 });
      if (!key) throw new Error('Cannot load the letters of a label.');
      keys.push(key);
    }
    draw();
  } finally {
    for (const key of keys) GlobalFonts.remove(key);
  }
}

/** A name from a Mac can have kana as two characters, the second one only its mark, and the files for them do not go together. */
const composed = (label: LabelContent): LabelContent =>
  JSON.parse(JSON.stringify(label).replace(/[ぁ-ヿ][\u3099\u309a]/g, (kana) => kana.normalize()));

/** For a Zebra with a resolution, and else for the tape. */
export async function drawPicture(
  font: Buffer | null, given: LabelContent, publicUrl: string,
  { length, pole, dpi }: { length: LabelLength; pole?: boolean; dpi?: 203 | 300 },
) {
  const label = composed(given);
  const bars = label.consumable ? undefined : await barsOf(label.code);
  const { parts, isIncomplete } = await lettersFor(textOf(label));
  const canvas = labelCanvas();
  withLabelFont(font, () => withLetters(parts, () => {
    if (dpi) drawZebra(canvas, label, publicUrl, dpi, bars);
    else drawLabel(canvas, label, publicUrl, length, bars, pole);
  }));
  return { canvas, isIncomplete };
}

export const labelPicture = async (font: Buffer | null, label: LabelContent, publicUrl: string, length: LabelLength, pole = false) =>
  (await drawPicture(font, label, publicUrl, { length, pole })).canvas;

export async function customPicture(font: Buffer | null, custom: CustomLabel, publicUrl: string, length: LabelLength, dpi?: 203 | 300) {
  const heading = custom.heading.normalize();
  const text = custom.text.normalize();
  const qr = custom.qr && customCode(custom.qr, new URL(publicUrl).host);
  const { parts } = await lettersFor(`${heading}\n${text}`);
  const canvas = labelCanvas();
  try {
    withLabelFont(font, () => withLetters(parts, () => drawCustom(canvas, { heading, text, qr }, length, dpi)));
  } catch (error) {
    if (error instanceof Error && error.message.includes('too long')) throw fail(400, error.message.replace('The address', 'QR code'));
    throw error;
  }
  return canvas;
}
