const CODE = /^(BIN|ITM)-?0*(\d{1,9})$/i;
const DIGITS = { BIN: 3, ITM: 4 } as const;

export function normalizeCode(text: string): string | null {
  const match = CODE.exec(text.trim());
  if (!match) return null;
  const prefix = match[1]!.toUpperCase() as keyof typeof DIGITS;
  return `${prefix}-${match[2]!.padStart(DIGITS[prefix], '0')}`;
}

export type Scan = { code: string } | { text: string };

export function parseScan(raw: string): Scan {
  const text = raw.trim();
  const label = /^https?:\/\/[^/]+\/([^/?#]+)\/?$/i.exec(text)?.[1] ?? text;
  const code = normalizeCode(label);
  return code ? { code } : { text };
}
