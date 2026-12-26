import { useEffect, useState } from 'preact/hooks';
import type { LabelLength } from '../../shared/printing.js';
import type { Thing } from '../../shared/types.js';
import { api, NoConnection } from '../api.js';
import { messageOf } from '../hooks.js';
import { sendLabel } from './label.js';

/** The label of a thing that was just added. It is sent while the person goes on, so it belongs to no page. */
export interface NewLabel {
  thing: Thing;
  length: LabelLength;
  request: string;
  isSending: boolean;
  /** Why it could not be sent. The thing itself is saved. */
  problem?: string | undefined;
  job?: number;
}

const CHANGED = 'binventory:new-labels';
let labels: readonly NewLabel[] = [];

/** Keeps the order in which the things were added. */
function replace(label: NewLabel, next: readonly NewLabel[]) {
  const isKnown = labels.some(({ request }) => request === label.request);
  labels = isKnown ? labels.flatMap((each) => (each.request === label.request ? next : [each])) : [...labels, ...next];
  dispatchEvent(new Event(CHANGED));
}

export async function sendNewLabel(label: NewLabel): Promise<void> {
  replace(label, [{ ...label, isSending: true }]);
  try {
    const { publicUrl } = await api.session();
    const job = await sendLabel(label.thing, { ...label, publicUrl });
    replace(label, [{ ...label, isSending: false, problem: undefined, job }]);
  } catch (failure) {
    const problem = failure instanceof NoConnection ? 'There is no connection.' : messageOf(failure);
    replace(label, [{ ...label, isSending: false, problem }]);
  }
}

export const printNewLabel = (thing: Thing, length: LabelLength) =>
  sendNewLabel({ thing, length, request: crypto.randomUUID(), isSending: true });

export const forgetNewLabel = (label: NewLabel) => replace(label, []);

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
