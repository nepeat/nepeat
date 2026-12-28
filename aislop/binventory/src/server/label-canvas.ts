import { createRequire } from 'node:module';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { readLabelFont } from './label-font.js';
import type { FileStore } from './storage.js';

const resolve = createRequire(import.meta.url).resolve;
for (const weight of [600, 700]) {
  for (const set of ['vietnamese', 'latin-ext', 'latin']) {
    const font = resolve(`@fontsource/barlow-semi-condensed/files/barlow-semi-condensed-${set}-${weight}-normal.woff2`);
    if (!GlobalFonts.registerFromPath(font, 'Barlow Semi Condensed', { weight })) throw new Error('Cannot load the label font.');
  }
}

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
