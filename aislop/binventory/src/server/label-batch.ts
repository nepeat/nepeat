import { randomUUID } from 'node:crypto';
import { labelOf, readPicture, readZebra } from '../shared/picture.js';
import { printerCode, SMALL_LENGTH } from '../shared/printers.js';
import { savedLabelLength, type CustomBatch, type PrintBatch, type PrintedLabel } from '../shared/printing.js';
import { fail, fingerprint, type Actor } from './context.js';
import { recordEvent } from './history.js';
import { requireWriter } from './households.js';
import { customPicture, drawPicture } from './label-canvas.js';
import { getPrinter } from './printers.js';
import { printedLabels, sendLabel } from './printing.js';
import { getThing } from './things.js';

export async function prepareBatch(actor: Actor, font: Buffer | null, publicUrl: string, batch: CustomBatch | PrintBatch) {
  const { db, now } = actor;
  if ('custom' in batch) requireWriter();
  const printer = await getPrinter(db, batch.printerId);
  const dpi = printer.kind === 'zebra' ? printer.dpi : undefined;
  const draw = async (row: PrintedLabel | CustomBatch) => {
    if ('removed' in row && row.removed) throw fail(409, 'This label was for something that has been removed.');
    if (Boolean(dpi) !== (row.length === 25) && 'id' in row) throw fail(400, 'Choose a printer that takes this size.');
    const length = dpi ? SMALL_LENGTH : savedLabelLength(row.length);
    const size = { length, ...(dpi && { dpi }) };
    if (!('id' in row) || row.custom) {
      const custom = row.custom!;
      const canvas = await customPicture(font, custom, publicUrl, length, dpi);
      return { canvas, length, subject: { custom } };
    }
    if (row.stickerId) {
      const target = await getPrinter(db, row.stickerId);
      const code = printerCode(target);
      const label = { code, printerCode: code, name: target.name, assetTag: '' };
      const { canvas } = await drawPicture(font, label, publicUrl, size);
      return { canvas, length, subject: { thing: `prn-${target.id}`, stickerCode: code } };
    }
    const thing = await getThing(db, row.thing!.id);
    const item = row.consumable && await getThing(db, row.consumable.id);
    const design = item ? { bin: thing, consumable: item } : row.pole ? 'pole' : undefined;
    const label = labelOf(thing, design, row.serial ? 'serial' : 'id');
    const { canvas } = await drawPicture(font, label, publicUrl, { ...size, pole: row.pole });
    const subject = { thing: thing.id, consumable: item?.id, pole: row.pole, labelSerial: label.labelSerial };
    return { canvas, length, subject };
  };
  const drawn: Awaited<ReturnType<typeof draw>>[] = [];
  if ('custom' in batch) drawn.push(await draw(batch));
  else {
    const rows = await printedLabels(db, now, batch.reprint);
    for (const id of batch.reprint) {
      const row = rows.find((row) => row.id === id);
      if (!row) throw fail(404, 'This label is no longer in recent prints.');
      drawn.push(await draw(row));
    }
  }
  const copies = 'copies' in batch ? batch.copies : 1;
  const drawings = drawn.map(({ canvas, subject, length }) => ({
    ...subject, printerId: printer.id, length: dpi ? 25 as const : length, picture: dpi ? readZebra(canvas) : readPicture(canvas),
  }));
  const digest = fingerprint([drawings, copies]);
  return {
    digest,
    images: () => drawn.map(({ canvas }) => canvas.toBuffer('image/png').toString('base64')),
    async queue(expected?: string) {
      if (expected && expected !== digest) throw fail(409, 'The labels changed. Preview them again before printing.');
      const jobs = [];
      for (const drawing of drawings) {
        for (let n = 0; n < copies; n++) jobs.push((await sendLabel(actor, { ...drawing, request: randomUUID() })).id);
        if (actor.assistant && drawing.thing && !('stickerCode' in drawing)) {
          await recordEvent(actor, { type: 'queued', thing: drawing.thing });
        }
      }
      return jobs;
    },
  };
}
