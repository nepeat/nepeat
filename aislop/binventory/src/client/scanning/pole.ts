import type { Strip } from './stripes.js';
import type { Picture, Point } from './types.js';

const SIDE = 120;
const ROW_STEP = 3;
const BLOCK = 48;
const MAX_MARKS = 12;
const MODULES = 25;
const BETWEEN_MARKS = MODULES - 7;

interface Mark {
  x: number;
  y: number;
  size: number;
  hits: number;
}

function verticalMark({ data, width }: Picture, at: number, threshold: number, dot: number) {
  const stride = width * 4;
  let top = at;
  let bottom = at;
  while (top > at - stride * dot * 3 && data[top]! < threshold) top -= stride;
  while (bottom < at + stride * dot * 3 && data[bottom]! < threshold) bottom += stride;
  const size = ((bottom - top) / stride - 1) / 3;
  if (size < dot * 0.48 || size > dot * 1.6) return;
  for (const edge of [top, bottom]) {
    const step = edge === top ? -stride : stride;
    let white = 0;
    while (white < size * 2 && data[edge + white * step]! >= threshold) white++;
    if (Math.abs(white / size - 1) > 0.8) return;
    let black = 0;
    while (black < size * 2 && data[edge + (white + black) * step]! < threshold) black++;
    if (Math.abs(black / size - 1) > 0.8) return;
  }
  return { y: (Math.floor(top / stride) + Math.floor(bottom / stride) + 1) / 2, size: (size + dot) / 2 };
}

function findMarks(picture: Picture) {
  const { data, width, height } = picture;
  const marks: Mark[] = [];
  const edges = new Int32Array(6);
  for (let y = 2; y < height - 2; y += ROW_STEP) {
    let white = true;
    let count = 0;
    let threshold = 128;
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4 + 1;
      if (x % BLOCK === 0) {
        let low = 255;
        let high = 0;
        const end = at + 4 * Math.min(BLOCK, width - x);
        for (let i = at; i < end; i += 8) {
          low = Math.min(low, data[i]!);
          high = Math.max(high, data[i]!);
        }
        if (high - low >= 32) threshold = (low + high) / 2;
      }
      if ((data[at]! >= threshold) === white) continue;
      white = !white;
      edges[count++ % 6] = x;
      if (!white || count < 6) continue;
      const start = edges[count % 6]!;
      const dot = (x - start) / 7;
      if (dot < 1.8) continue;
      const a = edges[(count + 1) % 6]!;
      const b = edges[(count + 2) % 6]!;
      const c = edges[(count + 3) % 6]!;
      const d = edges[(count + 4) % 6]!;
      if (Math.abs((c - b) / dot - 3) > 1.2 || Math.abs((a - start) / dot - 1) > 0.7 ||
          Math.abs((b - a) / dot - 1) > 0.7 || Math.abs((d - c) / dot - 1) > 0.7 || Math.abs((x - d) / dot - 1) > 0.7) continue;
      const cx = Math.floor((b + c) / 2);
      const vertical = verticalMark(picture, (y * width + cx) * 4 + 1, threshold, dot);
      if (!vertical) continue;
      const { y: cy, size } = vertical;
      const mark = marks.find((m) => Math.abs(m.x - cx) < size * 1.6 && Math.abs(m.y - cy) < size * 1.6);
      if (mark) {
        mark.hits++;
        mark.x += (cx - mark.x) / mark.hits;
        mark.y += (cy - mark.y) / mark.hits;
        mark.size += (size - mark.size) / mark.hits;
      } else if (marks.length < 64) marks.push({ x: cx, y: cy, size, hits: 1 });
    }
  }
  return marks.sort((a, b) => b.hits - a.hits).slice(0, MAX_MARKS);
}

function poleSquare(picture: Picture) {
  const marks = findMarks(picture);
  let best;
  let score = Infinity;
  for (const a of marks) for (const b of marks) for (const c of marks) {
    const ux = b.x - a.x;
    const uy = b.y - a.y;
    const vx = c.x - a.x;
    const vy = c.y - a.y;
    const cross = ux * vy - uy * vx;
    if (cross <= 0) continue;
    const length = Math.hypot(ux, uy);
    const width = Math.hypot(vx, vy);
    const ratio = length / width;
    const skew = (ux * vx + uy * vy) / cross;
    const modules = (length + width) * 1.5 / (a.size + b.size + c.size);
    if (ratio < 0.62 || ratio > 1.45 || Math.abs(skew) > 0.4 || modules < 11 || modules > 24) continue;
    const x = (b.x + c.x) / 2;
    const y = (b.y + c.y) / 2;
    const distance = Math.hypot(x - picture.width / 2, y - picture.height / 2) / picture.width;
    const cost = Math.abs(ratio - 1) + Math.abs(skew) + 0.025 * Math.abs(modules - BETWEEN_MARKS)
      - 0.05 * (a.hits + b.hits + c.hits) + 0.3 * distance;
    if (cost >= score) continue;
    score = cost;
    best = { x, y, width: width * MODULES / BETWEEN_MARKS, cos: ux / length, sin: uy / length, skew, ratio };
  }
  return best;
}

export function* straightenPole(picture: Picture): Generator<Strip> {
  const square = poleSquare(picture);
  if (!square) return;
  const { x, y, width, skew, ratio } = square;
  const scale = width * 1.36 / SIDE;
  const cos = square.cos * scale;
  const sin = square.sin * scale;
  const pixels = new Uint32Array(SIDE * SIDE);
  const { data } = picture;
  const stride = picture.width * 4;
  const curve = ratio < 0.865 ? 0.32 : 0.18;
  for (const bend of [curve, -curve]) {
    const turn = Math.abs(skew) < 0.1 ? 0 : Math.max(-0.27, Math.min(0.27, skew / (4 * bend)));
    const locate = ([i, j]: Point): Point => {
      const row = j - SIDE / 2;
      const arc = row * row * scale / width - (BETWEEN_MARKS / (2 * MODULES)) ** 2 * width / scale;
      const u = i - SIDE / 2 + bend * arc;
      const v = row - turn * arc;
      return [x + cos * u - sin * v, y + sin * u + cos * v];
    };
    for (let j = 0; j < SIDE; j++) {
      let [sx, sy] = locate([0, j]);
      for (let i = 0; i < SIDE; i++, sx += cos, sy += sin) {
        const left = Math.floor(sx);
        const top = Math.floor(sy);
        if (left < 0 || left >= picture.width - 1 || top < 0 || top >= picture.height - 1) {
          pixels[j * SIDE + i] = 0xffffffff;
          continue;
        }
        const at = top * stride + left * 4 + 1;
        const fx = sx - left;
        const fy = sy - top;
        const upper = data[at]! + fx * (data[at + 4]! - data[at]!);
        const lower = data[at + stride]! + fx * (data[at + stride + 4]! - data[at + stride]!);
        pixels[j * SIDE + i] = 0xff000000 | (0x010101 * Math.round(upper + fy * (lower - upper)));
      }
    }
    yield { picture: { width: SIDE, height: SIDE, data: new Uint8ClampedArray(pixels.buffer) }, locate };
  }
}
