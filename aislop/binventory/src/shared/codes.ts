const CODE = /^(BIN|ITM)-?0*(\d{1,9})$/i;
const SHORT_CODE = /^([BI])0*(\d{1,9})$/i;
const PART_OF_CODE = /^(BIN|ITM|B|I)?[\s-]*(\d{1,9})$/i;
const ADDRESS = /^https?:\/\/([^/]+)\/([^/?#]+)\/?$/i;
const PREFIXES = { B: 'BIN', I: 'ITM' } as const;
const DIGITS = { BIN: 3, ITM: 4 } as const;

export function normalizeCode(text: string): string | null {
  const match = CODE.exec(text.trim());
  if (!match) return null;
  const prefix = match[1]!.toUpperCase() as keyof typeof DIGITS;
  return `${prefix}-${match[2]!.padStart(DIGITS[prefix], '0')}`;
}

/** How the smallest label writes a code: i1 for ITM-0001 and b12 for BIN-012. */
export const shortCode = (code: string) => code[0]!.toLowerCase() + Number(code.slice(4));

/** Only for text that is known to be ours. Serial and part numbers of other makers can look the same. */
export function readShortCode(text: string): string | null {
  const [, letter, digits] = SHORT_CODE.exec(text) ?? [];
  return letter ? normalizeCode(PREFIXES[letter.toUpperCase() as keyof typeof PREFIXES] + digits) : null;
}

const readLabel = (raw: string) => ADDRESS.exec(raw.trim())?.[2] ?? raw.trim();

/** A short code counts in an address of the app itself, which is at `host`. */
function readShortAddress(raw: string, host: string | undefined): string | null {
  const [, from, path] = ADDRESS.exec(raw.trim()) ?? [];
  return path && from!.toLowerCase() === host ? readShortCode(path) : null;
}

export type Scan = { code: string } | { text: string };

export function parseScan(raw: string, host?: string): Scan {
  const code = normalizeCode(readLabel(raw)) ?? readShortAddress(raw, host);
  return code ? { code } : { text: raw.trim() };
}

export function completeCode(raw: string, host?: string): string | null {
  const short = readShortAddress(raw, host);
  if (short) return short;
  const label = readLabel(raw);
  const code = normalizeCode(label);
  return code?.replace('-', '') === label.toUpperCase().replace('-', '') ? code : null;
}

export interface PartialCode {
  prefix: string;
  digits: string;
}

/** A person who types b12 means BIN-012. A barcode with the same text is some other number. */
export function parsePartialCode(raw: string, { scanned = false } = {}): PartialCode | null {
  const [, letters = '', digits] = PART_OF_CODE.exec(readLabel(raw)) ?? [];
  if (!digits || (scanned && letters.length === 1)) return null;
  const prefix = letters.toUpperCase();
  return { prefix: PREFIXES[prefix as keyof typeof PREFIXES] ?? prefix, digits };
}

export function isPartOfCode({ prefix, digits }: PartialCode, code: string): boolean {
  const number = code.slice(4);
  return code.startsWith(prefix) && (number.includes(digits) || Number(number) === Number(digits));
}
