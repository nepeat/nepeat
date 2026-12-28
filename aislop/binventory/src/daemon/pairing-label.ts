import { encode } from 'uqr';
import { QUIET_MODULES } from '../shared/label.js';
import { DOTS_PER_MM, PICTURE_WIDTH, SMALL_LENGTH } from '../shared/printers.js';
import { labelCommands } from '../shared/tspl.js';
import { zebraCommands, zebraWidth } from '../shared/zpl.js';

type Pairing = { url: string; code: string; fingerprint: string; expiresAt: number } | { error: string; address: string };

const letters: Record<string, number[]> = {
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [15, 16, 16, 16, 16, 16, 15],
  D: [30, 17, 17, 17, 17, 17, 30], E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16],
  G: [15, 16, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17], I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 2, 18, 12], K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17], N: [17, 25, 25, 21, 19, 19, 17], O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16], Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4], U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 27, 17], X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31],
  a: [0, 0, 14, 1, 15, 17, 15], b: [16, 16, 30, 17, 17, 17, 30], c: [0, 0, 15, 16, 16, 16, 15],
  d: [1, 1, 15, 17, 17, 17, 15], e: [0, 0, 14, 17, 31, 16, 15], f: [6, 9, 8, 28, 8, 8, 8],
  g: [0, 15, 17, 17, 15, 1, 14], h: [16, 16, 30, 17, 17, 17, 17], i: [4, 0, 12, 4, 4, 4, 14],
  j: [2, 0, 6, 2, 2, 18, 12], k: [16, 16, 18, 20, 24, 20, 18], l: [12, 4, 4, 4, 4, 4, 6],
  m: [0, 0, 26, 21, 21, 21, 21], n: [0, 0, 30, 17, 17, 17, 17], o: [0, 0, 14, 17, 17, 17, 14],
  p: [0, 30, 17, 17, 30, 16, 16], q: [0, 15, 17, 17, 15, 1, 1], r: [0, 0, 22, 25, 16, 16, 16],
  s: [0, 0, 15, 16, 14, 1, 30], t: [0, 8, 30, 8, 8, 8, 6], u: [0, 0, 17, 17, 17, 17, 15],
  v: [0, 0, 17, 17, 17, 10, 4], w: [0, 0, 17, 17, 21, 21, 10], x: [0, 0, 17, 10, 4, 10, 17],
  y: [0, 17, 17, 17, 15, 1, 14], z: [0, 0, 31, 2, 4, 8, 31],
  0: [14, 17, 19, 21, 25, 17, 14], 1: [4, 12, 20, 4, 4, 4, 31], 2: [14, 17, 1, 2, 4, 8, 31],
  3: [30, 1, 1, 14, 1, 1, 30], 4: [2, 6, 10, 18, 31, 2, 2], 5: [31, 16, 16, 30, 1, 1, 30],
  6: [14, 16, 16, 30, 17, 17, 14], 7: [31, 1, 2, 4, 8, 8, 8], 8: [14, 17, 17, 14, 17, 17, 14],
  9: [14, 17, 17, 15, 1, 1, 14], '-': [0, 0, 0, 31], _: [0, 0, 0, 0, 0, 0, 31], ' ': [],
  '.': [0, 0, 0, 0, 0, 6, 6], ':': [0, 6, 6, 0, 6, 6], '/': [1, 1, 2, 4, 8, 16, 16],
  ',': [0, 0, 0, 0, 0, 6, 4], "'": [4, 4, 8], '?': [14, 17, 1, 2, 4, 0, 4], '!': [4, 4, 4, 4, 4, 0, 4],
};

function wrap(message: string, columns: number): string[] {
  let rest = message.trim().replace(/\s+/g, ' ');
  const lines: string[] = [];
  while (rest.length > columns && lines.length < 2) {
    const end = rest.lastIndexOf(' ', columns);
    const take = end > 0 ? end : columns;
    lines.push(rest.slice(0, take));
    rest = rest.slice(take).trimStart();
  }
  lines.push(rest.length > columns ? `${rest.slice(0, columns - 3)}...` : rest);
  return lines;
}

export function pairingLabel(input: Pairing, kind: 'signmaker' | 'zebra', dpi: 203 | 300): Uint8Array {
  const tape = kind === 'signmaker';
  const width = tape ? PICTURE_WIDTH : zebraWidth(dpi);
  const height = tape ? SMALL_LENGTH * DOTS_PER_MM : dpi;
  const picture = new Uint8Array(width * height / 8).fill(255);
  const ink = (left: number, top: number, w: number, h: number) => {
    for (let y = top; y < top + h; y++) {
      for (let x = left; x < left + w; x++) {
        const dot = y * width + x;
        picture[dot >> 3]! &= ~(0x80 >> (dot & 7));
      }
    }
  };
  const text = (line: string, centre: number, size: number, across = width / 2) => {
    const left = Math.round(across - (6 * line.length - 1) * size / 2);
    const top = Math.round(centre - 7 * size / 2);
    for (const [i, character] of [...line].entries()) {
      (letters[character] ?? letters['?']!).forEach((row, y) => {
        for (let x = 0; x < 5; x++) if (row & (16 >> x)) ink(left + (6 * i + x) * size, top + y * size, size, size);
      });
    }
  };

  const main = Math.round(height * 0.8);
  const small = Math.floor(width / 180);
  const margin = 6 * small;
  if ('error' in input) {
    const room = width - margin * 2;
    const lines = wrap(input.error, Math.floor(room / (6 * small)));
    text('NO CONNECTION', main * 0.16, small * 2);
    lines.forEach((line, i) => text(line, main * 0.49 + (i - (lines.length - 1) / 2) * small * 10, small));
    const host = input.address.trim() || 'No local address';
    const columns = Math.floor(room / 6);
    const address = host.length > columns ? `${host.slice(0, columns - 3)}...` : host;
    text(address, main * 0.83, Math.min(small + 1, Math.floor(room / (6 * address.length))));
  } else {
    const { data, size } = encode(input.url, { ecc: tape ? 'M' : 'H', border: QUIET_MODULES });
    const square = Math.floor(Math.min(width / 2, main) / size);
    if (!square) throw new Error('The pairing address is too long for this label');
    const left = Math.round((width / 2 - size * square) / 2);
    const top = Math.round((main - size * square) / 2);
    data.forEach((row, y) => row.forEach((dark, x) => dark && ink(left + x * square, top + y * square, square, square)));

    const centre = width * 0.75;
    const half = Math.ceil(input.code.length / 2);
    const large = Math.min(Math.floor(main / 32), Math.floor((width / 2 - margin * 2) / (half * 6 - 1)));
    const time = new Date(input.expiresAt).toISOString().slice(11, 16);
    text('PAIR PRINTER', main * 0.12, small, centre);
    text(input.code.slice(0, half), main * 0.315, large, centre);
    text(input.code.slice(half), main * 0.56, large, centre);
    text(`FP ${input.fingerprint.slice(0, 8)}`, main * 0.76, small, centre);
    text(`Exp ${time} UTC`, main * 0.90, small, centre);
  }
  ink(margin, main, width - 2 * margin, small);
  text('Restart for new code', (main + height) / 2, Math.floor(width / 140));
  return tape ? labelCommands(SMALL_LENGTH, picture) : zebraCommands(dpi, picture);
}
