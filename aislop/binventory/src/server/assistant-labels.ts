import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { labelOf, readPicture } from '../shared/picture.js';
import { BIG_LENGTH, BROWSER_PRINTER, SMALL_LENGTH } from '../shared/printers.js';
import { itemLabel, LABEL_LENGTHS, sendLabelInput } from '../shared/printing.js';
import { fail, fingerprint, type Actor } from './context.js';
import { recordEvent } from './history.js';
import { drawingFont, labelPicture } from './label-canvas.js';
import { defaultItemLabel, sendLabel, setItemLabel } from './printing.js';
import type { FileStore } from './storage.js';
import { getThing, namedId } from './things.js';

const SIZES = { small: SMALL_LENGTH, big: BIG_LENGTH } as const;
const code = z.string().trim().min(1).max(32);
export const labelArgs = z.strictObject({
  labels: z.array(z.strictObject({ code, consumable: code.optional(), pole: z.boolean().optional() })).min(1).max(20).optional(),
  length: z.union([z.enum(['small', 'big']), z.literal(LABEL_LENGTHS)], 'Give small or big').optional(),
  itemLabel: itemLabel.optional().describe('Override the household setting for this batch only.'),
  setDefault: itemLabel.optional().describe('Change the household default without printing. Omit labels and length.'),
  digest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

export async function labels(
  actor: Actor,
  files: FileStore,
  publicUrl: string,
  args: z.output<typeof labelArgs>,
  preview: boolean,
): Promise<{ data: Record<string, unknown>; images?: string[]; basis?: unknown }> {
  const current = await defaultItemLabel(actor.db);
  if (!args.labels && !args.length && !args.itemLabel) {
    if (!args.setDefault && !preview) throw fail(400, 'Give setDefault to change the household setting.');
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
