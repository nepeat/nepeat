import type { PathNode } from './types.js';

/** What an ID is made of. The characters that look like another one are left out: 0 and o, 1, i and l. */
export const ID_CHARACTERS = 'abcdefghjkmnpqrstuvwxyz23456789';
/** 26 of 31 characters are 128 bits, which nobody guesses and which never come up twice. */
export const ID_LENGTH = 26;
/** People see this much of an ID, and no two things share it. */
const SHORT_LENGTH = 6;

const CHARACTER = '[a-hjkmnp-z2-9]';
const WHOLE_ID = new RegExp(`^${CHARACTER}{${ID_LENGTH}}$`);
const ID = new RegExp(`^${CHARACTER}{${SHORT_LENGTH}}(${CHARACTER}{${ID_LENGTH - SHORT_LENGTH}})?$`);
const CODE = /^(loc|bin|itm)-(.+)$/i;
const PART_OF_ID = new RegExp(`^(#|(?:loc|bin|itm)[\\s-]*)?(${CHARACTER}{1,${SHORT_LENGTH}})$`, 'i');

/** Things that were here before the IDs have a running number too, which is on their labels and finds them for good. */
const OLD_CODE = /^(BIN|ITM)-?0*(\d{1,9})$/i;
const OLD_SHORT_CODE = /^([BI])0*(\d{1,9})$/i;
const PART_OF_OLD_CODE = /^(BIN|ITM|B|I)?[\s-]*(\d{1,9})$/i;
const OLD_PREFIXES = { B: 'BIN', I: 'ITM' } as const;
const DIGITS = { BIN: 3, ITM: 4 } as const;

const ADDRESS = /^https?:\/\/([^/]+)\/([^/?#]+)\/?$/i;

type Kind = Pick<PathNode, 'type'> & { tier?: number | null };

/** What the code of a thing begins with. It only helps people, so it is not stored and may be wrong on an older label. */
export function prefixOf({ type, tier = null }: Kind): 'loc' | 'bin' | 'itm' {
  if (type === 'location' || tier !== null) return 'loc';
  return type === 'bin' ? 'bin' : 'itm';
}

/** What people see, scan and type: bin-k7f3qx. */
export const codeOf = (thing: Kind & { id: string }) => `${prefixOf(thing)}-${thing.id.slice(0, SHORT_LENGTH)}`;

/** An ID never begins with a word, a number or an old short code, so none of those is taken for one. */
export const isShortId = (text: string) =>
  text.length === SHORT_LENGTH && ID.test(text) && /[a-z]/.test(text) && /\d/.test(text) && !/^b\d+$/.test(text);

export const isWholeId = (text: string) => WHOLE_ID.test(text) && isShortId(text.slice(0, SHORT_LENGTH));

export function readTagId(text: string): string | null {
  const id = text.startsWith('#') ? text.slice(1).toLowerCase() : '';
  return isShortId(id) ? id : null;
}

export const isPrintedCode = (raw: string) => isShortId(CODE.exec(raw.trim().toLowerCase())?.[2] ?? '');

/** Reads an ID or the start of one that stands alone. Numbers of other makers can look the same. */
export function readId(text: string): string | null {
  const id = text.trim().toLowerCase();
  return isShortId(id) || isWholeId(id) ? id : null;
}

export function readOldCode(text: string): string | null {
  const [, letters, digits] = OLD_CODE.exec(text.trim()) ?? [];
  if (!letters) return null;
  const prefix = letters.toUpperCase() as keyof typeof DIGITS;
  return `${prefix}-${digits!.padStart(DIGITS[prefix], '0')}`;
}

/** The smallest labels from before the IDs have b12 for BIN-012. */
function readOldShortCode(text: string): string | null {
  const [, letter, digits] = OLD_SHORT_CODE.exec(text.trim()) ?? [];
  return letter ? readOldCode(OLD_PREFIXES[letter.toUpperCase() as keyof typeof OLD_PREFIXES] + digits) : null;
}

/** Reads a code with its prefix, in the form that the app writes. */
export function readCode(text: string): string | null {
  const [, prefix, rest] = CODE.exec(text.trim()) ?? [];
  const id = rest && readId(rest);
  return id ? `${prefix!.toLowerCase()}-${id}` : readOldCode(text);
}

/** Reads what stands for a thing in an address of the app, where the prefix may be missing. */
export const readAddressed = (text: string) => readCode(text) ?? readOldShortCode(text) ?? readId(text);

const idIn = (code: string) => readId(CODE.exec(code)?.[2] ?? code);

/** What stands after a name, without the prefix. An old code stays as it is. */
export const shortIdOf = (code: string) => idIn(code)?.slice(0, SHORT_LENGTH) ?? code;

/** Compares codes and IDs. The prefix may have changed since a page was opened or a label was printed. */
export const isSame = (one: string | null | undefined, other: string | null | undefined) =>
  one != null && other != null && shortIdOf(one) === shortIdOf(other);

export interface Coded {
  id: string;
  oldCode: string | null;
}

export function isNamedBy(code: string, { id, oldCode }: Coded): boolean {
  const named = idIn(code);
  return named === null ? code === oldCode : named === id || named === id.slice(0, SHORT_LENGTH);
}

/** What to look for in the database: a whole ID, the start of one, or an old code. */
export function lookupOf(code: string): { id: string } | { shortId: string } | { oldCode: string } {
  const id = idIn(code);
  if (id === null) return { oldCode: code };
  return id.length === ID_LENGTH ? { id } : { shortId: id };
}

const readLabel = (raw: string) => ADDRESS.exec(raw.trim())?.[2] ?? raw.trim();

/** At `host` is the app itself, so anything that can be ours is. */
function readOwnAddress(raw: string, host: string | undefined): string | null {
  const [, from, path] = ADDRESS.exec(raw.trim()) ?? [];
  return path && from!.toLowerCase() === host ? readAddressed(path) : null;
}

export type Scan = { code: string } | { text: string };

export function parseScan(raw: string, host?: string): Scan {
  const code = readCode(readLabel(raw)) ?? readOwnAddress(raw, host);
  return code ? { code } : { text: raw.trim() };
}

/** Only what is certain to be one of our codes in full. */
export function completeCode(raw: string, host?: string): string | null {
  const own = readOwnAddress(raw, host);
  if (own) return own;
  const label = readLabel(raw);
  const code = readCode(label);
  if (code === null || code !== readOldCode(label)) return code;
  return code.replace('-', '') === label.toUpperCase().replace('-', '') ? code : null;
}

/** The same for every code on one label: its address, and its code alone. */
export const labelKey = (raw: string) => completeCode(raw) ?? raw;

export interface PartialCode {
  /** Of an old code. */
  prefix: string;
  digits: string;
  /** Of an ID. */
  id: string;
  /** Nothing else is written like this. Without it, the text may as well be a word. */
  isCertain: boolean;
}

/** A person who types b12 may mean BIN-012, and one who types k7f an ID. A barcode with the same text is some other number. */
export function parsePartialCode(raw: string, { scanned = false } = {}): PartialCode | null {
  const label = readLabel(raw);
  const [, letters = '', number = ''] = PART_OF_OLD_CODE.exec(label) ?? [];
  const [, mark = '', characters = ''] = PART_OF_ID.exec(label) ?? [];
  const digits = scanned && letters.length === 1 ? '' : number;
  // One character is in the ID of nearly every sixth thing.
  const id = !scanned && (mark || characters.length > 1) ? characters.toLowerCase() : '';
  if (!digits && !id) return null;
  const prefix = letters.toUpperCase();
  return {
    prefix: digits ? (OLD_PREFIXES[prefix as keyof typeof OLD_PREFIXES] ?? prefix) : '',
    digits,
    id,
    isCertain: digits !== '' || mark !== '',
  };
}

export function isPartOfCode({ prefix, digits, id }: PartialCode, thing: Coded): boolean {
  if (id && thing.id.slice(0, SHORT_LENGTH).includes(id)) return true;
  if (!digits || !thing.oldCode?.startsWith(prefix)) return false;
  const number = thing.oldCode.slice(4);
  return number.includes(digits) || Number(number) === Number(digits);
}
