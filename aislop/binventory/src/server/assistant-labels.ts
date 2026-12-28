import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { z } from 'zod';
import { prepareZXingModule } from 'zxing-wasm/writer';
import { barsOf } from '../shared/bars.js';
import { drawLabel, labelOf, readPicture } from '../shared/picture.js';
import { BROWSER_PRINTER } from '../shared/printers.js';
import { CODE_ONLY_LENGTH, LABEL_LENGTHS, sendLabelInput } from '../shared/printing.js';
import { fail, fingerprint, type Actor } from './context.js';
import { recordEvent } from './history.js';
import { readLabelFont } from './label-font.js';
import { sendLabel } from './printing.js';
import type { FileStore } from './storage.js';
import { getThing, namedId } from './things.js';

const resolve = createRequire(import.meta.url).resolve;
for (const weight of [600, 700]) {
  for (const set of ['vietnamese', 'latin-ext', 'latin']) {
    const font = resolve(`@fontsource/barlow-semi-condensed/files/barlow-semi-condensed-${set}-${weight}-normal.woff2`);
    if (!GlobalFonts.registerFromPath(font, 'Barlow Semi Condensed', { weight })) throw new Error('Cannot load the label font.');
  }
}
const writer = readFileSync(resolve('zxing-wasm/writer/zxing_writer.wasm'));
prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(writer).buffer } });

const code = z.string().trim().min(1).max(32);
export const labelArgs = z.strictObject({
  labels: z.array(z.strictObject({ code, consumable: code.optional(), pole: z.boolean().optional() })).min(1).max(20),
  length: z.literal(LABEL_LENGTHS),
  digest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

export async function labels(
  actor: Actor,
  files: FileStore,
  publicUrl: string,
  args: z.output<typeof labelArgs>,
  preview: boolean,
): Promise<{ data: Record<string, unknown>; images?: string[] }> {
  const { length } = args;
  const printerId = BROWSER_PRINTER;
  if (!preview && !args.digest) throw fail(400, 'Preview first and pass the digest to queue these labels.');
  const font = length === CODE_ONLY_LENGTH ? await readLabelFont(files) : null;
  const codeFont = font && Buffer.from(await font.arrayBuffer());
  const images: string[] = [];
  const drawings = [];
  for (const { code, consumable, pole = false } of args.labels) {
    const thing = await getThing(actor.db, await namedId(actor.db, code));
    const item = consumable ? await getThing(actor.db, await namedId(actor.db, consumable)) : undefined;
    const label = labelOf(thing, item ? { bin: thing, consumable: item } : undefined);
    const bars = pole ? await barsOf(thing.code) : undefined;
    const canvas = createCanvas(1, 1);
    const key = codeFont && GlobalFonts.register(codeFont, 'Label code', { weight: 700 });
    try {
      drawLabel(canvas, label, publicUrl, length, bars);
    } finally {
      if (key) GlobalFonts.remove(key);
    }
    drawings.push({
      thing: thing.id, consumable: item?.id, pole, length, printerId, picture: readPicture(canvas),
    });
    if (preview) images.push(canvas.toBuffer('image/png').toString('base64'));
  }

  const digest = fingerprint(drawings);
  if (args.digest && digest !== args.digest) throw fail(409, 'The labels changed. Preview them again before printing.');
  const jobs: number[] = [];
  for (const drawing of drawings) {
    const input = sendLabelInput.parse({ ...drawing, request: randomUUID() });
    jobs.push((await sendLabel(actor, input)).id);
    if (actor.assistant) await recordEvent(actor, { type: 'queued', thing: drawing.thing });
  }
  const data = { length, labels: args.labels, digest };
  return preview ? { data, images } : { data: { ...data, jobs } };
}
