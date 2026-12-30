/**
 * The text of a setting barcode (FNC3 goes ahead of it in the symbol), as the DS2278 and DS2208 guides print them.
 *
 * Numbers from 399 up are "N0", the number in three hex digits, the value in 1, 2 or 4. Lower ones often have
 * a code of their own that cannot be computed; only what is printed, or follows from a printed one, is used.
 */
import { settingById, type Setting } from '../data/catalogue.js';

const DIGITS = { flag: 1, byte: 2, word: 4 } as const;
const LAST = 0xfff;
const FIRST_ALWAYS_N = 399;

const hex = (value: number, digits: number) => value.toString(16).toUpperCase().padStart(digits, '0');

function numbered(id: number, value: number, digits: number): string {
  return `N0${hex(id, 3)}${hex(value, digits)}`;
}

export function settingCode(id: number, value: number, type: Setting['type']): string | undefined {
  const options = settingById(id)?.options ?? [];
  const printed = options.find(option => option.value === value)?.code;
  if (printed) return printed;
  if (type !== 'flag' && type !== 'byte' && type !== 'word') return undefined;
  const digits = DIGITS[type];
  if (!Number.isInteger(value) || value < 0 || value >= (type === 'flag' ? 2 : 16 ** digits) || id > LAST) return undefined;
  if (type === 'byte') {
    const sibling = options.find(option => option.code?.startsWith('2') && option.code.endsWith(hex(option.value, 2)));
    if (sibling?.code) return sibling.code.slice(0, -2) + hex(value, 2);
  }
  const known = id >= FIRST_ALWAYS_N || options.some(option => option.code?.startsWith(`N0${hex(id, 3)}`));
  return known ? numbered(id, value, digits) : undefined;
}

/** Longest text of one combined barcode. */
export const COMBINED = 20;

/**
 * Several settings in one barcode: further number and value groups after one "N0". The guides print this for
 * one pair only and no scanner has been tried. Undefined for a code that is not of the numbered form.
 */
export function group(id: number, code: string): string | undefined {
  return id <= LAST && code.startsWith(`N0${hex(id, 3)}`) ? code.slice(2) : undefined;
}
