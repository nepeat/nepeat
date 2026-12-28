import type { Picture, Point } from './types.js';

const SIZE = 224;
const RADIUS = 48;
const RANGE = 8;
const CLIPPED = 248;

interface Patch {
  left: number;
  top: number;
  pixels: Uint8Array;
}

function sample({ width, height, data }: Picture, [x, y]: Point): Patch {
  const left = Math.min(width - SIZE, Math.max(0, Math.round(x - SIZE / 2)));
  const top = Math.min(height - SIZE, Math.max(0, Math.round(y - SIZE / 2)));
  const pixels = new Uint8Array(SIZE * SIZE);
  for (let j = 0; j < SIZE; j++) {
    const start = (j + top) * width + left;
    for (let i = 0; i < SIZE; i++) pixels[j * SIZE + i] = data[(start + i) * 4 + 1]!;
  }
  return { pixels, left, top };
}

function match(current: Patch, prior: Patch) {
  const x = current.left - prior.left;
  const y = current.top - prior.top;
  if (Math.max(Math.abs(x), Math.abs(y)) + RADIUS + RANGE + 2 >= SIZE / 2) return;
  const a = current.pixels;
  const b = prior.pixels;
  let best = 0.84;
  let shift;
  for (let j = y - RANGE; j <= y + RANGE; j++) for (let i = x - RANGE; i <= x + RANGE; i++) {
    let cross = 0;
    let aa = 0;
    let bb = 0;
    for (let v = SIZE / 2 - RADIUS; v < SIZE / 2 + RADIUS; v += 4) {
      for (let u = SIZE / 2 - RADIUS; u < SIZE / 2 + RADIUS; u += 4) {
        const p = v * SIZE + u;
        const q = p + j * SIZE + i;
        if (a[p]! >= CLIPPED || b[q]! >= CLIPPED) continue;
        const ax = a[p + 1]! - a[p - 1]!;
        const ay = a[p + SIZE]! - a[p - SIZE]!;
        const bx = b[q + 1]! - b[q - 1]!;
        const by = b[q + SIZE]! - b[q - SIZE]!;
        aa += ax * ax + ay * ay;
        bb += bx * bx + by * by;
        cross += ax * bx + ay * by;
      }
    }
    const score = cross / Math.sqrt(aa * bb);
    if (aa > 100_000 && bb > 100_000 && score > best) {
      shift = { x: i, y: j };
      best = score;
    }
  }
  return shift;
}

export type FrameHistory = Patch[];

export function combine(picture: Picture, centre: Point, history: FrameHistory) {
  if (Math.min(picture.width, picture.height) < SIZE) {
    history.length = 0;
    return;
  }
  const current = sample(picture, centre);
  const [recent, older] = history;
  history.unshift(current);
  history.length = Math.min(history.length, 2);
  if (!recent || !older) return;
  const first = match(current, recent);
  if (!first) return;
  const second = match(current, older);
  if (!second) return;
  const pixels = new Uint32Array(SIZE * SIZE);
  let restored = 0;
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const at = y * SIZE + x;
    const a = current.pixels[at]!;
    let value = a;
    if (x + Math.min(first.x, second.x) >= 0 && x + Math.max(first.x, second.x) < SIZE) {
      const b = recent.pixels[at + first.y * SIZE + first.x] ?? a;
      const c = older.pixels[at + second.y * SIZE + second.x] ?? a;
      const count = Number(a < CLIPPED) + Number(b < CLIPPED) + Number(c < CLIPPED);
      if (count) value = Math.round(((a < CLIPPED ? a : 0) + (b < CLIPPED ? b : 0) + (c < CLIPPED ? c : 0)) / count);
      if (a >= CLIPPED && value < CLIPPED - 32) restored++;
    }
    pixels[at] = 0xff000000 | (value * 0x010101);
  }
  if (restored < 32) return;
  return {
    picture: { width: SIZE, height: SIZE, data: new Uint8ClampedArray(pixels.buffer) },
    locate: ([x, y]: Point): Point => [x + current.left, y + current.top],
  };
}
