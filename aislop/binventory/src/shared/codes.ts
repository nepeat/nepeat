const CODE = /^(BIN|ITM)-?0*(\d{1,9})$/i;
const PART_OF_CODE = /^(BIN|ITM)?[\s-]*(\d{1,9})$/i;
const DIGITS = { BIN: 3, ITM: 4 } as const;

export function normalizeCode(text: string): string | null {
  const match = CODE.exec(text.trim());
  if (!match) return null;
  const prefix = match[1]!.toUpperCase() as keyof typeof DIGITS;
  return `${prefix}-${match[2]!.padStart(DIGITS[prefix], '0')}`;
}

const readLabel = (raw: string) => /^https?:\/\/[^/]+\/([^/?#]+)\/?$/i.exec(raw.trim())?.[1] ?? raw.trim();

export type Scan = { code: string } | { text: string };

export function parseScan(raw: string): Scan {
  const code = normalizeCode(readLabel(raw));
  return code ? { code } : { text: raw.trim() };
}

export function completeCode(raw: string): string | null {
  const label = readLabel(raw);
  const code = normalizeCode(label);
  return code?.replace('-', '') === label.toUpperCase().replace('-', '') ? code : null;
}

export interface PartialCode {
  prefix: string;
  digits: string;
}

export function parsePartialCode(raw: string): PartialCode | null {
  const match = PART_OF_CODE.exec(readLabel(raw));
  return match && { prefix: (match[1] ?? '').toUpperCase(), digits: match[2]! };
}

export function isPartOfCode({ prefix, digits }: PartialCode, code: string): boolean {
  const number = code.slice(4);
  return code.startsWith(prefix) && (number.includes(digits) || Number(number) === Number(digits));
}
