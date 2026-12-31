import { createContext } from 'preact';
import { pairingName } from '../shared/pairing.js';
import { forAccount } from './account-storage.js';
import { takeDraft, watchDraft } from './draft-storage.js';
import { useContext, useState } from 'preact/hooks';
import { fillIn, useDraft } from './hooks.js';
import { reloadChanged } from './reload.js';

type Values = Map<string, unknown>;

const KEY = forAccount('unfinished');
/** What a reload can keep. A photo cannot be written down. */
const TYPED = ['thing', 'portable', 'where', 'addRequest', 'labels', 'paired-labels', 'label-kinds-inside', 'attributes', 'printRequests'] as const;

let left = readLeft();

export const unfinishedPhotoCount = () => (left?.values.get('photos') as unknown[] | undefined)?.length ?? 0;
export function unfinishedPairing() {
  const draft = left?.values.get('attributes') as { fields: { name: string; value: string }[] } | undefined;
  return draft?.fields.some((field) => field.value && pairingName(field.name));
}

function readLeft(): { search: string; values: Values } | undefined {
  const kept = takeDraft<{ search: string; values: [string, unknown][] }>(KEY);
  return kept && { search: kept.search, values: new Map(kept.values) };
}

function forReload<T>(name: string, value: T): T {
  if (name !== 'attributes') return value;
  const { fields } = value as { fields: { name: string }[] };
  return { ...value, fields: fields.filter((field) => !pairingName(field.name)), withoutPairing: true };
}

watchDraft(KEY, () => {
  if (!left) return;
  const { search, values } = left;
  const typed = TYPED.filter((name) => values.has(name)).map((name) => [name, forReload(name, values.get(name))]);
  return { search, values: typed };
});

/** The values of a form that is kept, or null in every other form. */
export const Kept = createContext<Values | null>(null);

/** Like useState. In a kept form, the value is still there when the form is opened again. */
export function useKept<T>(name: string, initial: T) {
  const values = useContext(Kept);
  const [value, setValue] = useState<T>(() => (values?.has(name) ? (values.get(name) as T) : initial));
  values?.set(name, value);
  return [value, setValue] as const;
}

/** Like useKept, and like useDraft in every form. */
export function useKeptDraft<T>(name: (typeof TYPED)[number], initial: T, read = (kept: T) => fillIn(initial, kept)) {
  const values = useContext(Kept);
  const [value, setValue] = useDraft<T>(values ? null : name, values?.has(name) ? read(values.get(name) as T) : initial, read, (value) => forReload(name, value));
  values?.set(name, value);
  return [value, setValue] as const;
}

/** Called when the thing is saved, or the person starts over. */
export function forgetUnfinished() {
  const photos = (left?.values.get('photos') ?? []) as { preview: string }[];
  for (const { preview } of photos) URL.revokeObjectURL(preview);
  left = undefined;
  reloadChanged();
}

/** The values from last time if something was filled in, unless the address asks for a certain new thing. */
export function openUnfinished(search: string, isFilledIn: (values: Values) => boolean): { values: Values; isContinued: boolean } {
  const wanted = new URLSearchParams(search);
  const isSame = left?.search === search || !(wanted.has('serial') || wanted.has('as'));
  const isContinued = left !== undefined && isSame && isFilledIn(left.values);
  if (!isContinued) forgetUnfinished();
  else if (left!.search !== search && wanted.has('in')) left!.values.delete('where');
  left = { search, values: left?.values ?? new Map() };
  return { values: left.values, isContinued };
}
