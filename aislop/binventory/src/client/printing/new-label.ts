import { useEffect, useState } from 'preact/hooks';
import { api, NoConnection } from '../api.js';
import { messageOf } from '../hooks.js';
import { reloadChanged } from '../reload.js';
import type { batchOf } from './batch.js';

/** The labels of what was just added. They are sent while the person goes on, so they belong to no page. */
export type NewLabel = ReturnType<typeof batchOf> & { isSending?: boolean; problem?: string; job?: number | undefined };

const CHANGED = 'binventory:new-labels';
let labels: readonly NewLabel[] = [];

function update(next: readonly NewLabel[]) {
  labels = next;
  dispatchEvent(new Event(CHANGED));
  reloadChanged();
}

export async function sendNewLabel(label: NewLabel): Promise<void> {
  if (label.isSending || label.job !== undefined) return;
  label.isSending = true;
  update(labels.includes(label) ? [...labels] : [...labels, label]);
  try {
    const { publicUrl } = await api.session();
    label.job = await label.send(publicUrl);
    delete label.problem;
  } catch (failure) {
    label.problem = failure instanceof NoConnection ? 'There is no connection.' : messageOf(failure);
  }
  label.isSending = false;
  update([...labels]);
}

export const forgetNewLabel = (label: NewLabel) => update(labels.filter((other) => other !== label));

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
