import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { labelOf, readPicture } from '../shared/picture.js';
import { BIG_LENGTH, BROWSER_PRINTER, SMALL_LENGTH } from '../shared/printers.js';
import { customBatch, customLabel, itemLabel, LABEL_LENGTHS, reprintIds, sendLabelInput } from '../shared/printing.js';
import { fail, fingerprint, type Actor } from './context.js';
import { recordEvent } from './history.js';
import { drawingFont, labelPicture } from './label-canvas.js';
import { prepareBatch } from './label-batch.js';
import { defaultItemLabel, printedLabels, sendLabel, setItemLabel } from './printing.js';
import type { FileStore } from './storage.js';
import { getThing, namedId } from './things.js';

const SIZES = { small: SMALL_LENGTH, big: BIG_LENGTH } as const;
const code = z.string().trim().min(1).max(32);
export const labelArgs = z.strictObject({
  recent: z.literal(true).optional(),
  reprint: reprintIds.optional(),
  custom: customLabel.optional(),
  copies: customBatch.shape.copies.optional(),
  printerId: customBatch.shape.printerId.optional(),
  labels: z.array(z.strictObject({ code, consumable: code.optional(), pole: z.boolean().optional() })).min(1).max(20).optional(),
  length: z.union([z.enum(['small', 'big']), z.literal(LABEL_LENGTHS)], 'Give small or big').optional(),
  itemLabel: itemLabel.optional().describe('Override the setting of the space for this batch only.'),
  setDefault: itemLabel.optional().describe('Change the default of the space without printing. Omit labels and length.'),
  digest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

export async function labels(
  actor: Actor,
  files: FileStore,
  publicUrl: string,
  args: z.output<typeof labelArgs>,
  preview: boolean,
): Promise<{ data: Record<string, unknown>; images?: string[]; basis?: unknown }> {
  if (args.recent) {
    if (!preview || args.reprint || args.labels || args.custom || args.setDefault || args.length || args.itemLabel || args.copies || args.printerId) {
      throw fail(400, 'Give recent alone, without save.');
    }
    const rows = await printedLabels(actor.db, actor.now);
    return { data: { recent: rows.slice(0, 20).map((row) => ({ ...row, printedAt: new Date(row.printedAt).toISOString() })) } };
  }
  if (args.custom || args.reprint) {
    if (args.labels || args.itemLabel || args.setDefault || (args.reprint && (args.custom || args.length || args.copies)) || (args.custom && !args.length)) {
      throw fail(400, 'Give custom with length, or reprint with job IDs and no length.');
    }
    if (!preview && !args.digest) throw fail(400, 'Preview first and pass the digest to queue these labels.');
    const printerId = args.printerId ?? BROWSER_PRINTER;
    const input = args.custom
      ? { printerId, custom: args.custom, length: typeof args.length === 'string' ? SIZES[args.length] : args.length!, copies: args.copies ?? 1 }
      : { printerId, reprint: args.reprint! };
    const batch = await prepareBatch(actor, await drawingFont(files), publicUrl, input);
    const data = { ...input, digest: batch.digest };
    if (args.digest && args.digest !== batch.digest) throw fail(409, 'The labels changed. Preview them again before printing.');
    return preview ? { data, images: batch.images() } : { data: { ...data, jobs: await batch.queue(args.digest) } };
  }
  if (args.printerId || args.copies) throw fail(400, 'Give custom for copies, or custom or reprint for printerId.');
  const current = await defaultItemLabel(actor.db);
  if (!args.labels && !args.length && !args.itemLabel) {
    if (!args.setDefault && !preview) throw fail(400, 'Give setDefault to change the setting of the space.');
    if (!preview && !args.digest) throw fail(400, 'Preview the setting first and pass its digest.');
    if (args.setDefault) await setItemLabel(actor.db, args.setDefault);
    return { data: { defaultItemLabel: args.setDefault ?? current, previous: args.setDefault && current }, basis: current };
  }
  if (!args.labels || !args.length || args.setDefault) throw fail(400, 'Give labels and length together, without setDefault.');
  const choice = args.itemLabel ?? current;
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
    const label = labelOf(thing, item ? { bin: thing, consumable: item } : pole ? 'pole' : undefined, choice);
    const canvas = await labelPicture(font, label, publicUrl, length, pole);
    drawings.push({
      thing: thing.id, consumable: item?.id, pole, length, printerId, picture: readPicture(canvas), labelSerial: label.labelSerial,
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
  const data = { length: args.length, labels: args.labels, itemLabel: choice, defaultItemLabel: current, digest };
  return preview ? { data, images } : { data: { ...data, jobs } };
}
