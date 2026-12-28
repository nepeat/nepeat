import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { z } from 'zod';
import { prepareZXingModule } from 'zxing-wasm/writer';
import { barsOf } from '../shared/bars.js';
import { drawLabel, labelOf, readPicture } from '../shared/picture.js';
import { BIG_LENGTH, BROWSER_PRINTER, SMALL_LENGTH } from '../shared/printers.js';
import { LABEL_LENGTHS, sendLabelInput } from '../shared/printing.js';
import { fail, fingerprint, type Actor } from './context.js';
import { recordEvent } from './history.js';
import { drawingFont, labelCanvas, withLabelFont } from './label-canvas.js';
import { sendLabel } from './printing.js';
import type { FileStore } from './storage.js';
import { getThing, namedId } from './things.js';

const resolve = createRequire(import.meta.url).resolve;
const writer = readFileSync(resolve('zxing-wasm/writer/zxing_writer.wasm'));
prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(writer).buffer } });

const SIZES = { small: SMALL_LENGTH, big: BIG_LENGTH } as const;
const code = z.string().trim().min(1).max(32);
export const labelArgs = z.strictObject({
  labels: z.array(z.strictObject({ code, consumable: code.optional(), pole: z.boolean().optional() })).min(1).max(20),
  length: z.union([z.enum(['small', 'big']), z.literal(LABEL_LENGTHS)], 'Give small or big'),
  digest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

export async function labels(
  actor: Actor,
  files: FileStore,
  publicUrl: string,
  args: z.output<typeof labelArgs>,
  preview: boolean,
): Promise<{ data: Record<string, unknown>; images?: string[] }> {
  const length = typeof args.length === 'string' ? SIZES[args.length] : args.length;
  const printerId = BROWSER_PRINTER;
  if (!preview && !args.digest) throw fail(400, 'Preview first and pass the digest to queue these labels.');
  const font = await drawingFont(files);
  const images: string[] = [];
  const drawings = [];
  for (const { code, consumable, pole = false } of args.labels) {
    if (length !== BIG_LENGTH && (consumable || pole)) throw fail(400, 'Pole and paired labels are big only.');
    const thing = await getThing(actor.db, await namedId(actor.db, code));
    const item = consumable ? await getThing(actor.db, await namedId(actor.db, consumable)) : undefined;
    const label = labelOf(thing, item ? { bin: thing, consumable: item } : undefined);
    const bars = pole ? await barsOf(thing.code) : undefined;
    const canvas = labelCanvas();
    withLabelFont(font, () => drawLabel(canvas, label, publicUrl, length, bars));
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
  const data = { length: args.length, labels: args.labels, digest };
  return preview ? { data, images } : { data: { ...data, jobs } };
}
