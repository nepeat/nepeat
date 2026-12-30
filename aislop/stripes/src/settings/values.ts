import { defaultOf, settingById, type Setting } from '../data/catalogue.js';
import type { AttributeType, AttributeValue } from '../protocol/types.js';

export interface Value {
  type: AttributeType;
  value: AttributeValue;
  /** For arrays: the letter of the elements. */
  element?: string;
}

export type Values = ReadonlyMap<number, Value>;

/** Model, serial number, dates and firmware: they say which scanner it is and are not settings. */
export const IDENTITY_IDS: ReadonlySet<number> = new Set([533, 534, 535, 614, 20004]);
export const MODEL = 533;
export const SERIAL = 534;
export const FIRMWARE = 20004;

export const MAX_TEXT = 1000;

/** The Bluetooth address and the configuration file name. */
const FIXED = new Set([541, 616]);

/** Whether an attribute may be written: a setting of the catalogue, or a number that could be one. Identity, actions, statistics and firmware are not. */
export const writable = (id: number) => settingById(id) !== undefined
  || (id >= 0 && id < 10000 && (id < 6000 || id >= 7000) && !IDENTITY_IDS.has(id) && !FIXED.has(id));

const hexByte = (value: number) => `${value.toString(16).toUpperCase().padStart(2, '0')}h`;

/** An attribute number as SSI writes it: F1h 2Eh is 558. */
export function ssiNumber(id: number): string {
  if (id < 256) return hexByte(id);
  if (id < 1024) return `${hexByte(0xef + (id >> 8))} ${hexByte(id & 0xff)}`;
  return `F8h ${hexByte(id >> 8)} ${hexByte(id & 0xff)}`;
}

export const settingFor = (id: number): Setting => settingById(id)
  ?? { id, ssi: ssiNumber(id), name: `Attribute ${id}`, group: 'Unknown', type: 'unknown', default: null, models: [], risk: 'none' };

export function same(a: AttributeValue | null | undefined, b: AttributeValue | null | undefined): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    const plain = (one: typeof a) => Array.isArray(one) ? one.join(' ') : String(one);
    return plain(a) === plain(b);
  }
  return a === b;
}

export function label(setting: Setting, value: AttributeValue, type?: AttributeType): string {
  if (Array.isArray(value)) return value.join(' ') || 'Empty';
  if (typeof value === 'string') return value || 'Empty';
  const option = setting.options?.find(one => one.value === value);
  if (option) return option.label;
  if ((type === 'F' || setting.type === 'flag') && (value === 0 || value === 1)) return value ? 'On' : 'Off';
  return setting.range?.unit ? `${value} ${setting.range.unit}` : String(value);
}

/** Changed from the model's default, where the catalogue knows one. */
export function changed(setting: Setting, value: AttributeValue, model?: string): boolean {
  const usual = defaultOf(setting, model);
  return usual !== null && !same(value, usual);
}

const LIMITS: Partial<Record<AttributeType, [number, number]>> = {
  F: [0, 1], B: [0, 0xff], W: [0, 0xffff], D: [0, 0xffffffff],
  C: [-0x80, 0x7f], I: [-0x8000, 0x7fff], L: [-0x80000000, 0x7fffffff],
};
const isByte = (one: unknown) => Number.isInteger(one) && (one as number) >= 0 && (one as number) <= 0xff;

/** Whether a value can be written with this type letter without being cut. */
export function fits(type: AttributeType, value: unknown): value is AttributeValue {
  const limits = LIMITS[type];
  if (limits) return Number.isInteger(value) && (value as number) >= limits[0] && (value as number) <= limits[1];
  if (type === 'S') return typeof value === 'string' && value.length <= MAX_TEXT && /^[\x01-\xff]*$/.test(value);
  return type === 'A' && Array.isArray(value) && value.length <= MAX_TEXT && value.every(isByte);
}

/** Name, number in both spellings, or value. */
export function matches(query: string, setting: Setting, value?: Value): boolean {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return true;
  if (/^\d+$/.test(wanted) && (String(setting.id) === wanted || (value && String(value.value) === wanted))) return true;
  const packed = (text: string) => text.toLowerCase().replace(/\s/g, '');
  if (/^([0-9a-f]{2}h\s*)+$/.test(wanted)) return packed(ssiNumber(setting.id)) === packed(wanted);
  if (/^\d+$/.test(wanted)) return String(setting.id).startsWith(wanted) || setting.name.toLowerCase().includes(wanted);
  return setting.name.toLowerCase().includes(wanted) || (value !== undefined && label(setting, value.value, value.type).toLowerCase().includes(wanted));
}
