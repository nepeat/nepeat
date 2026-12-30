import { defaultOf, settingById, SETTINGS } from '../data/catalogue.js';
import type { AttributeType } from '../protocol/types.js';
import { FIRMWARE, fits, MODEL, same, SERIAL, writable, type Value, type Values } from './values.js';

export interface Profile {
  key: string;
  name: string;
  /** ISO 8601. */
  date: string;
  model: string;
  firmware: string;
  note: string;
  /** Only when the person asked for it. */
  serial?: string;
  values: Record<number, Value>;
}

export const STORE = 'stripes.profiles';
export const MAX_FILE = 1_000_000;
const VERSION = 1;
const MAX_VALUES = 5000;

const identity = (values: Values, id: number) => String(values.get(id)?.value ?? '').trim();

/** Unknown text and lists stay out: they may hold addresses or numbers that name one scanner. */
export function profileFrom(values: Values, about: Values, { name, note = '', serial = false, date = new Date() }: { name: string; note?: string; serial?: boolean; date?: Date }): Profile {
  const all = new Map([...about, ...values]);
  const number = identity(all, SERIAL);
  const kept: Profile['values'] = {};
  for (const [id, { type, value, element }] of values) {
    if (!writable(id) || type === 'X' || (!settingById(id) && (type === 'S' || type === 'A'))) continue;
    if (number && typeof value === 'string' && value.includes(number)) continue;
    if (fits(type, value)) kept[id] = { type, value, ...(element && { element }) };
  }
  return {
    key: crypto.randomUUID(), name, date: date.toISOString(), note,
    model: identity(all, MODEL), firmware: identity(all, FIRMWARE),
    ...(serial && number && { serial: number }),
    values: kept,
  };
}

export const valuesOf = (profile: Profile): Values => new Map(Object.entries(profile.values).map(([id, value]) => [Number(id), value]));

export function defaults(model?: string): Values {
  const letters = { flag: 'F', byte: 'B', word: 'W', string: 'S', array: 'A', unknown: 'B' } as const;
  return new Map(SETTINGS.flatMap((setting): [number, Value][] => {
    const value = defaultOf(setting, model);
    return value === null ? [] : [[setting.id, { type: letters[setting.type], value }]];
  }));
}

export interface Difference {
  id: number;
  a?: Value;
  b?: Value;
}

export function compare(a: Values, b: Values): Difference[] {
  return [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => x - y)
    .map(id => ({ id, a: a.get(id), b: b.get(id) }))
    .filter(({ a: one, b: other }) => !one || !other || !same(one.value, other.value));
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function words(source: Record<string, unknown>, key: string, most: number): string {
  const value = source[key] ?? '';
  if (typeof value !== 'string' || value.length > most) throw new Error(`Bad ${key}`);
  return value;
}

/** Throws unless every field has the right type and size. */
function check(source: unknown): Profile {
  if (!record(source) || !record(source.values)) throw new Error('Not a profile');
  const name = words(source, 'name', 100).trim();
  const date = words(source, 'date', 40);
  if (!name || Number.isNaN(Date.parse(date))) throw new Error('Name or date is missing');
  const entries = Object.entries(source.values);
  if (entries.length > MAX_VALUES) throw new Error('Too many values');
  const values: Profile['values'] = {};
  for (const [key, entry] of entries) {
    const id = Number(key);
    if (!/^\d{1,5}$/.test(key) || id >= 0xffff) throw new Error(`Bad attribute number ${key.slice(0, 20)}`);
    if (!record(entry) || typeof entry.type !== 'string' || !/^[FBWDSA]$/.test(entry.type)) throw new Error(`Bad type of attribute ${id}`);
    const type = entry.type as AttributeType;
    const { value, element } = entry;
    if (!fits(type, value)) throw new Error(`Bad value of attribute ${id}`);
    if (element !== undefined && (typeof element !== 'string' || element.length !== 1)) throw new Error(`Bad type of attribute ${id}`);
    if (writable(id)) values[id] = { type, value, ...(element !== undefined && { element }) };
  }
  const serial = words(source, 'serial', 100);
  return {
    key: words(source, 'key', 100) || crypto.randomUUID(), name, date,
    model: words(source, 'model', 100), firmware: words(source, 'firmware', 100), note: words(source, 'note', 2000),
    ...(serial && { serial }),
    values,
  };
}

export const exportProfile = (profile: Profile) => JSON.stringify({ format: 'stripes-profile', version: VERSION, profile }, null, 2);

/** A serial number in the file is not taken over. */
export function importProfile(text: string): Profile {
  if (text.length > MAX_FILE) throw new Error('The file is too large');
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error('Not a JSON file');
  }
  if (!record(file) || file.format !== 'stripes-profile') throw new Error('Not a stripes profile');
  if (file.version !== VERSION) throw new Error('Made by another version of stripes');
  const { serial: _, ...profile } = check(file.profile);
  return { ...profile, key: crypto.randomUUID() };
}

/** Newest first. What cannot be read is set aside under another name before anything overwrites it. */
export function loadProfiles(storage: Storage): Profile[] {
  const text = storage.getItem(STORE);
  if (text === null) return [];
  const found: Profile[] = [];
  let broken = false;
  try {
    const stored: unknown = JSON.parse(text);
    if (!record(stored) || stored.version !== VERSION || !Array.isArray(stored.profiles)) throw new Error('Unknown format');
    for (const one of stored.profiles) {
      try {
        found.push(check(one));
      } catch {
        broken = true;
      }
    }
  } catch {
    broken = true;
  }
  if (broken) storage.setItem(`${STORE}.broken`, text);
  return found;
}

export const saveProfiles = (storage: Storage, profiles: Profile[]) => storage.setItem(STORE, JSON.stringify({ version: VERSION, profiles }));
