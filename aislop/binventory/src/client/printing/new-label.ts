import { useEffect, useState } from 'preact/hooks';
import type { PrinterTarget } from '../../shared/printers.js';
import type { LabelLength } from '../../shared/printing.js';
import type { Thing } from '../../shared/types.js';
import { api, NoConnection } from '../api.js';
import { messageOf } from '../hooks.js';
import { reloadChanged } from '../reload.js';
import { sendLabel } from './label.js';

/** The labels of what was just added. They are sent while the person goes on, so they belong to no page. */
export interface NewLabel {
  /** What one save added: a thing, or shelves with their levels. */
  things: readonly Thing[];
  length: LabelLength;
  printer: PrinterTarget;
  /** One for each thing. */
  requests: readonly string[];
  /** How many of them are sent. */
  sent: number;
  isSending: boolean;
  /** Why the next one could not be sent. The things themselves are saved. */
  problem?: string | undefined;
  /** The job of the last one, once all of them are sent. */
  job?: number;
}

const CHANGED = 'binventory:new-labels';
let labels: readonly NewLabel[] = [];

/** Keeps the order in which the things were added. */
function replace(label: NewLabel, next: readonly NewLabel[]) {
  const isSame = ({ requests }: NewLabel) => requests[0] === label.requests[0];
  labels = labels.some(isSame) ? labels.flatMap((each) => (isSame(each) ? next : [each])) : [...labels, ...next];
  dispatchEvent(new Event(CHANGED));
  reloadChanged();
}

export async function sendNewLabel(label: NewLabel): Promise<void> {
  const { things, requests, length, printer } = label;
  let { sent } = label;
  replace(label, [{ ...label, isSending: true }]);
  try {
    const { publicUrl } = await api.session();
    let job = 0;
    for (; sent < things.length; sent++) {
      job = await sendLabel(things[sent]!, { printer, length, request: requests[sent]!, publicUrl });
    }
    replace(label, [{ ...label, sent, isSending: false, problem: undefined, job }]);
  } catch (failure) {
    const problem = failure instanceof NoConnection ? 'There is no connection.' : messageOf(failure);
    replace(label, [{ ...label, sent, isSending: false, problem }]);
  }
}

export const printNewLabels = (things: readonly Thing[], length: LabelLength, printer: PrinterTarget, requests: string[]) =>
  sendNewLabel({ things, length, printer, requests, sent: 0, isSending: true });

export const forgetNewLabel = (label: NewLabel) => replace(label, []);

export const unsentLabels = () => ({
  sending: labels.some(({ isSending }) => isSending),
  failed: labels.some(({ isSending, problem }) => !isSending && problem),
});

export function useNewLabels(): readonly NewLabel[] {
  const [current, setCurrent] = useState(labels);
  useEffect(() => {
    const update = () => setCurrent(labels);
    update();
    addEventListener(CHANGED, update);
    return () => removeEventListener(CHANGED, update);
  }, []);
  return current;
}
