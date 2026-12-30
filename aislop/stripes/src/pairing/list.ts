/** The named pairing codes that the browser keeps. */
import { parseAddress } from './address.js';

export const KINDS = ['cradle', 'computer', 'phone'] as const;
export type Kind = typeof KINDS[number];

export interface Pairing {
  id: string;
  name: string;
  /** Twelve hex digits. */
  address: string;
  kind: Kind;
  note: string;
  /** When the code was last shown large; 0 for never. */
  used: number;
}

export type Order = 'name' | 'used' | 'kind';

export function sorted(list: readonly Pairing[], order: Order): Pairing[] {
  const byName = (a: Pairing, b: Pairing) => a.name.localeCompare(b.name, undefined, { numeric: true });
  return [...list].sort((a, b) =>
    (order === 'used' ? b.used - a.used : order === 'kind' ? KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) : 0) || byName(a, b));
}

export const exportList = (list: readonly Pairing[]) => JSON.stringify({ app: 'stripes', version: 1, pairings: list }, null, 2);

/** Throws when the text is not a list of pairing codes. */
export function readList(json: string): Pairing[] {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error('Not a JSON file');
  }
  const entries = (data as { pairings?: unknown } | null)?.pairings;
  if (!Array.isArray(entries)) throw new Error('No pairing codes in this file');
  return entries.map((entry: Partial<Record<keyof Pairing, unknown>>, index) => {
    const { id, name, address, kind, note, used } = entry ?? {};
    if (typeof address !== 'string' || !KINDS.includes(kind as Kind)) throw new Error(`Entry ${index + 1} is broken`);
    return {
      id: typeof id === 'string' && id ? id : crypto.randomUUID(),
      name: typeof name === 'string' ? name : '',
      address: parseAddress(address),
      kind: kind as Kind,
      note: typeof note === 'string' ? note : '',
      used: typeof used === 'number' ? used : 0,
    };
  });
}

/** An imported entry replaces the one with its ID, or the one with the same address and kind. */
export function merge(list: readonly Pairing[], imported: readonly Pairing[]): Pairing[] {
  const all = [...list];
  for (const entry of imported) {
    let at = all.findIndex(one => one.id === entry.id);
    if (at < 0) at = all.findIndex(one => one.address === entry.address && one.kind === entry.kind);
    if (at < 0) all.push(entry);
    else all[at] = entry;
  }
  return all;
}

const KEY = 'stripes.pairings';

export function load(): Pairing[] {
  try {
    const json = localStorage.getItem(KEY);
    return json ? readList(json) : [];
  } catch {
    return [];
  }
}

export const save = (list: readonly Pairing[]) => localStorage.setItem(KEY, exportList(list));
