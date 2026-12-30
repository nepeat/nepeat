/** QR codes in byte mode, versions 1 to 15, error correction L or M (ISO/IEC 18004). */

export type Level = 'L' | 'M';

const CHECKS = { L: [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22], M: [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24] };
const BLOCKS = { L: [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6], M: [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10] };
const FORMAT_LEVEL = { L: 1, M: 0 };
const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_, y) => y % 2 === 0,
  x => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
  (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0,
  (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0,
];

const EXP: number[] = [];
const LOG: number[] = [];
for (let i = 0, value = 1; i < 255; i++) {
  EXP[i] = value;
  LOG[value] = i;
  value = value << 1 ^ (value & 0x80 ? 0x11d : 0);
}
const times = (a: number, b: number) => a && b ? EXP[(LOG[a]! + LOG[b]!) % 255]! : 0;

/** Reed-Solomon check bytes. */
function checks(data: number[], count: number): number[] {
  let divisor = [1];
  for (let i = 0; i < count; i++) divisor = [...divisor, 0].map((one, at) => one ^ (at ? times(divisor[at - 1]!, EXP[i]!) : 0));
  const rest = new Array<number>(count).fill(0);
  for (const byte of data) {
    const factor = byte ^ rest.shift()!;
    rest.push(0);
    for (let i = 0; i < count; i++) rest[i]! ^= times(divisor[i + 1]!, factor);
  }
  return rest;
}

function codewords(version: number): number {
  let modules = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const marks = Math.floor(version / 7) + 2;
    modules -= (25 * marks - 10) * marks - 55;
  }
  if (version >= 7) modules -= 36;
  return Math.floor(modules / 8);
}

const capacity = (version: number, level: Level) => codewords(version) - CHECKS[level][version - 1]! * BLOCKS[level][version - 1]!;

/** The data and check bytes of all blocks, interleaved. */
function message(bytes: Uint8Array, version: number, level: Level): number[] {
  const bits: number[] = [];
  const put = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push(value >>> i & 1);
  };
  const size = capacity(version, level);
  put(4, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) put(byte, 8);
  put(0, Math.min(4, size * 8 - bits.length));
  put(0, (8 - bits.length % 8) % 8);
  const data = Array.from({ length: bits.length / 8 }, (_, i) => bits.slice(8 * i, 8 * i + 8).reduce((sum, bit) => sum * 2 + bit, 0));
  for (let pad = 0xec; data.length < size; pad ^= 0xec ^ 0x11) data.push(pad);

  const count = BLOCKS[level][version - 1]!;
  const short = Math.floor(size / count);
  let at = 0;
  const blocks = Array.from({ length: count }, (_, i) => data.slice(at, at += short + (i >= count - size % count ? 1 : 0)));
  const interleave = (lists: number[][]) =>
    Array.from({ length: Math.max(...lists.map(list => list.length)) }, (_, i) => lists.flatMap(list => list.slice(i, i + 1))).flat();
  return [...interleave(blocks), ...interleave(blocks.map(block => checks(block, CHECKS[level][version - 1]!)))];
}

/** A value with its BCH check bits appended. */
function protect(value: number, generator: number, degree: number): number {
  let rest = value;
  for (let i = 0; i < degree; i++) rest = rest << 1 ^ (rest >>> degree - 1) * generator;
  return value << degree | rest;
}

function penalty(dark: boolean[][]): number {
  const size = dark.length;
  const columns = dark.map((_, x) => dark.map(row => row[x]!));
  let score = 0;
  for (const line of [...dark, ...columns]) {
    const text = line.map(Number).join('');
    for (const [run] of text.matchAll(/0{5,}|1{5,}/g)) score += run.length - 2;
    score += 40 * [...`0000${text}0000`.matchAll(/(?=00001011101|10111010000)/g)].length;
  }
  for (let y = 1; y < size; y++) {
    for (let x = 1; x < size; x++) {
      const one = dark[y]![x];
      if (one === dark[y]![x - 1] && one === dark[y - 1]![x] && one === dark[y - 1]![x - 1]) score += 3;
    }
  }
  const share = dark.flat().filter(Boolean).length / (size * size);
  return score + 10 * Math.floor(Math.abs(share * 20 - 10));
}

/** Rows of modules, true for dark, without the quiet zone. */
export function qr(text: string, level: Level = 'M'): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= 15 && 4 + (version < 10 ? 8 : 16) + 8 * bytes.length > 8 * capacity(version, level)) version++;
  if (version > 15) throw new Error('Too long for a QR code');

  const size = 17 + 4 * version;
  const dark = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (x: number, y: number, on: boolean) => {
    dark[y]![x] = on;
    fixed[y]![x] = true;
  };

  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]] as const) {
    for (let y = -4; y <= 4; y++) {
      for (let x = -4; x <= 4; x++) {
        const ring = Math.max(Math.abs(x), Math.abs(y));
        if (cx + x >= 0 && cx + x < size && cy + y >= 0 && cy + y < size) set(cx + x, cy + y, ring !== 2 && ring !== 4);
      }
    }
  }
  if (version > 1) {
    const marks = Math.floor(version / 7) + 2;
    const step = Math.ceil((4 * version + 4) / (2 * marks - 2)) * 2;
    const places = [6, ...Array.from({ length: marks - 1 }, (_, i) => size - 7 - step * (marks - 2 - i))];
    for (const cx of places) {
      for (const cy of places) {
        if (fixed[cy]![cx] && !(cx === 6 && cy > 8 && cy < size - 9) && !(cy === 6 && cx > 8 && cx < size - 9)) continue;
        for (let y = -2; y <= 2; y++) {
          for (let x = -2; x <= 2; x++) set(cx + x, cy + y, Math.max(Math.abs(x), Math.abs(y)) !== 1);
        }
      }
    }
  }
  if (version >= 7) {
    const bits = protect(version, 0x1f25, 12);
    for (let i = 0; i < 18; i++) {
      const on = (bits >>> i & 1) === 1;
      set(size - 11 + i % 3, Math.floor(i / 3), on);
      set(Math.floor(i / 3), size - 11 + i % 3, on);
    }
  }
  const format = (mask: number) => {
    const bits = protect(FORMAT_LEVEL[level] << 3 | mask, 0x537, 10) ^ 0x5412;
    for (let i = 0; i < 15; i++) {
      const on = (bits >>> i & 1) === 1;
      if (i < 8) set(8, i < 6 ? i : i + 1, on);
      else set(i === 8 ? 7 : 14 - i, 8, on);
      if (i < 8) set(size - 1 - i, 8, on);
      else set(8, size - 15 + i, on);
    }
    set(8, size - 8, true);
  };
  format(0);

  const data = message(bytes, version, level);
  let bit = 0;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    const up = (right + 1 & 2) === 0;
    for (let i = 0; i < size; i++) {
      const y = up ? size - 1 - i : i;
      for (const x of [right, right - 1]) {
        if (fixed[y]![x]) continue;
        dark[y]![x] = bit < data.length * 8 && (data[bit >>> 3]! >>> 7 - (bit & 7) & 1) === 1;
        bit++;
      }
    }
  }

  const flip = (mask: number) => {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) if (!fixed[y]![x] && MASKS[mask]!(x, y)) dark[y]![x] = !dark[y]![x];
    }
  };
  let best = { mask: 0, score: Infinity };
  for (let mask = 0; mask < 8; mask++) {
    format(mask);
    flip(mask);
    const score = penalty(dark);
    if (score < best.score) best = { mask, score };
    flip(mask);
  }
  format(best.mask);
  flip(best.mask);
  return dark;
}
