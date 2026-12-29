import type { PrinterTarget } from '../../shared/printers.js';
import { savedLabelLength, type ItemLabel, type LabelLength } from '../../shared/printing.js';
import type { Thing } from '../../shared/types.js';
import { sendLabel } from './label.js';
import type { LabelDesign } from './picture.js';

export type Requests = Record<string, { request: string; job?: number }>;

export function restoreRequests(requests: Requests) {
  for (const [key, entry] of Object.entries(requests)) {
    const current = key.replace(/\/(42|75)$/, (_, length: string) => `/${savedLabelLength(Number(length))}`);
    if (current === key) continue;
    requests[current] ??= entry;
    delete requests[key];
  }
  return requests;
}

export function batchOf(
  labels: { thing: Thing; design: LabelDesign; request?: string }[], printer: PrinterTarget, length: LabelLength, requests: Requests = {},
  itemLabel: ItemLabel = 'serial',
) {
  const keys = labels.map(({ thing, design }) => {
    const content = !design || design === 'pole' ? `${thing.id}/${design ?? 'qr'}` : `${design.bin.id}/${design.consumable.id}`;
    const serial = !design && thing.serialNumber && itemLabel === 'serial' ? '/serial' : '';
    return `${printer.id}/${content}${serial}/${printer.kind === 'zebra' ? 25 : length}`;
  });
  const send = async (publicUrl: string, next?: (index: number) => boolean, sent?: (job: number) => void) => {
    for (const [index, { thing, design, request }] of labels.entries()) {
      if (next && !next(index)) break;
      const key = keys[index]!;
      const label = requests[key] ??= { request: request ?? crypto.randomUUID() };
      if (label.job !== undefined) continue;
      label.job = await sendLabel(thing, { printer, publicUrl, length, request: label.request, design, itemLabel });
      sent?.(label.job);
    }
    return requests[keys.at(-1)!]?.job;
  };
  return {
    printer, send, key: keys.join(','), things: labels.map(({ thing }) => thing),
    remaining: () => keys.filter((key) => requests[key]?.job === undefined).length,
    attempted: () => keys.flatMap((key) => requests[key]?.request ?? []),
    clear: () => keys.forEach((key) => { delete requests[key]; }),
  };
}
