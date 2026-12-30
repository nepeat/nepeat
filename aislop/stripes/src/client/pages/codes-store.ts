/** The sheet at work and the saved ones, in this browser. */
import { useEffect, useState } from 'preact/hooks';
import { arrange, emptySheet, readSheet, type Entry, type Sheet } from './codes-model.js';

const DRAFT = 'stripes.sheet';
const SAVED = 'stripes.sheets';
const changed = new EventTarget();

function read<T>(key: string, parse: (json: unknown) => T, none: () => T): T {
  try {
    const text = localStorage.getItem(key);
    return text ? parse(JSON.parse(text)) : none();
  } catch {
    return none();
  }
}

export const draft = () => read(DRAFT, readSheet, emptySheet);
export const saved = () => read(SAVED, json => (json as unknown[]).map(readSheet), () => [] as Sheet[]);

export function keep(sheet: Sheet): void {
  localStorage.setItem(DRAFT, JSON.stringify(sheet));
  changed.dispatchEvent(new Event('change'));
}

export function keepSaved(sheets: Sheet[]): void {
  localStorage.setItem(SAVED, JSON.stringify(sheets));
  changed.dispatchEvent(new Event('change'));
}

export const add = (entry: Exclude<Entry, null>) => {
  const sheet = draft();
  keep({ ...sheet, items: arrange([...sheet.items, entry]) });
};

export function useStored<T>(get: () => T): T {
  const [value, show] = useState(get);
  useEffect(() => {
    const update = () => show(get());
    changed.addEventListener('change', update);
    return () => changed.removeEventListener('change', update);
  }, [get]);
  return value;
}
