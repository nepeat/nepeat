export const hex = (bytes: Uint8Array, gap = '') => [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join(gap);

export function unhex(text: string): Uint8Array {
  const clean = text.replace(/[^0-9a-f]/gi, '');
  if (clean.length % 2) throw new Error('Odd number of hex digits');
  return Uint8Array.from({ length: clean.length / 2 }, (_, i) => parseInt(clean.slice(i * 2, i * 2 + 2), 16));
}

export function join(parts: Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}

export const be16 = (value: number) => [value >> 8 & 0xff, value & 0xff];
export const readBe16 = (bytes: Uint8Array, at: number) => bytes[at]! << 8 | bytes[at + 1]!;

/** The bytes of a barcode as UTF-8, or else as Latin-1. */
export function text(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return String.fromCharCode(...bytes);
  }
}
