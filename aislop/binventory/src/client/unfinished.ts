import { createContext } from 'preact';
import { forAccount } from './account-storage.js';
import { useContext, useState } from 'preact/hooks';
import { fillIn, useDraft } from './hooks.js';
import { reloadChanged, RELOADING } from './reload.js';

type Values = Map<string, unknown>;

const KEY = forAccount('unfinished');
/** What a reload can keep. A photo cannot be written down. */
const TYPED = ['thing', 'portable', 'where', 'addRequest', 'labels', 'paired-labels', 'label-kinds-inside', 'attributes', 'printRequests'] as const;

/**
 * The form for a new thing that was left without saving. It is kept until it is saved or the page is loaded again,
 * and what is typed in it also when the app asks for the reload.
 */
let left = readLeft();

export const unfinishedPhotoCount = () => (left?.values.get('photos') as unknown[] | undefined)?.length ?? 0;

function readLeft(): { search: string; values: Values } | undefined {
  const kept = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  if (kept === null) return undefined;
  const { search, values } = JSON.parse(kept) as { search: string; values: [string, unknown][] };
  return { search, values: new Map(values) };
}

addEventListener(RELOADING, () => {
  if (!left) return;
  const { search, values } = left;
  const typed = TYPED.filter((name) => values.has(name)).map((name) => [name, values.get(name)]);
  sessionStorage.setItem(KEY, JSON.stringify({ search, values: typed }));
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
  const [value, setValue] = useDraft<T>(name, values?.has(name) ? read(values.get(name) as T) : initial, read);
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
