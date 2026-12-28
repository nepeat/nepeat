import type { Picture, Point } from './types.js';

const BLOCK = 24;
const SAMPLE_EVERY = 2;
const MIN_CONTRAST = 60;
const MIN_AGREEMENT = 0.55;
const MIN_BLOCKS = 4;
const MAX_TURN = 0.35;

const QUIET_ZONE = 40;
const ZOOM = 1.5;
const MIN_ROWS = 12;
const ROW_HEIGHT = 3;
const LINES_PER_ROW = 8;
const SHARPEN = 4;
const SHARPEN_RADIUS = 2;

/** An area where every edge runs the same way, as the bars of a linear code do. */
export interface Stripes {
  middle: Point;
  /** Direction across the bars, in radians. */
  angle: number;
  length: number;
  depth: number;
}

/**
 * Measures the direction of the edges in each block of the picture, then joins
 * neighbouring blocks that agree. A QR code has edges in two directions, so its
 * blocks do not count.
 */
export function analyseEdges({ data, width, height }: Picture) {
  const columns = Math.floor(width / BLOCK);
  const rows = Math.floor(height / BLOCK);
  const count = columns * rows;
  const xx = new Float32Array(count);
  const yy = new Float32Array(count);
  const xy = new Float32Array(count);
  const line = width * 4;
  for (let y = 1; y < Math.min(rows * BLOCK, height - 1); y += SAMPLE_EVERY) {
    const row = Math.floor(y / BLOCK) * columns;
    for (let x = 1; x < Math.min(columns * BLOCK, width - 1); x += SAMPLE_EVERY) {
      const at = y * line + x * 4 + 1;
      const gx = data[at + 4]! - data[at - 4]!;
      const gy = data[at + line]! - data[at - line]!;
      const block = row + Math.floor(x / BLOCK);
      xx[block]! += gx * gx;
      yy[block]! += gy * gy;
      xy[block]! += gx * gy;
    }
  }

  const minimum = MIN_CONTRAST * (BLOCK / SAMPLE_EVERY) ** 2;
  const matrixCentre = (): Point | undefined => {
    const strength = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const power = xx[i]! + yy[i]!;
      if (power < minimum || Math.hypot(xx[i]! - yy[i]!, 2 * xy[i]!) > power * 0.65) continue;
      strength[i] = Math.sqrt(power / minimum);
    }
    let best = 11;
    let peak = -1;
    for (let y = 1; y < rows - 1; y++) for (let x = 1; x < columns - 1; x++) {
      const at = y * columns + x;
      if (!strength[at]) continue;
      let sum = 0;
      let blocks = 0;
      for (let i = at - columns; i <= at + columns; i += columns) {
        for (let j = i - 1; j <= i + 1; j++) {
          sum += strength[j]!;
          if (strength[j]) blocks++;
        }
      }
      const score = sum / (1 + 5 * ((x / columns - 0.5) ** 2 + (y / rows - 0.5) ** 2));
      if (blocks < 5 || score < best) continue;
      best = score;
      peak = at;
    }
    if (peak < 0) return;
    const x = (peak % columns + 0.5) * BLOCK;
    const y = (Math.floor(peak / columns) + 0.5) * BLOCK;
    if (best < 42) {
      const levels = [-columns, 0, columns].flatMap((row) => [-1, 0, 1].map((i) => strength[peak + row + i]!));
      levels.sort((a, b) => a - b);
      if (levels[1]! < levels[7]! * 0.8) return;
      let near = 0;
      let far = 0;
      for (let j = y - BLOCK; j < y + BLOCK; j += 2) for (let i = x - BLOCK; i < x + BLOCK; i += 2) {
        const at = (j * width + i) * 4 + 1;
        const value = data[at]!;
        near += Math.abs(value - data[at + 4]!) + Math.abs(value - data[at + line]!);
        far += Math.abs(value - data[at + 16]!) + Math.abs(value - data[at + 4 * line]!);
      }
      if (far < near * 1.2) return;
    }
    return [x, y];
  };
  const isOpen = new Uint8Array(count);
  const angles = new Float32Array(count);
  for (let block = 0; block < count; block++) {
    const total = xx[block]! + yy[block]!;
    const difference = xx[block]! - yy[block]!;
    if (total < minimum || Math.hypot(difference, 2 * xy[block]!) < total * MIN_AGREEMENT) continue;
    isOpen[block] = 1;
    angles[block] = Math.atan2(2 * xy[block]!, difference) / 2;
  }

  const collect = (start: number): number[] => {
    isOpen[start] = 0;
    const members = [start];
    for (const block of members) {
      const column = block % columns;
      const row = Math.floor(block / columns);
      for (let y = Math.max(0, row - 1); y <= Math.min(rows - 1, row + 1); y++) {
        for (let x = Math.max(0, column - 1); x <= Math.min(columns - 1, column + 1); x++) {
          const next = y * columns + x;
          const turn = Math.abs(angles[next]! - angles[block]!);
          if (!isOpen[next] || Math.min(turn, Math.PI - turn) > MAX_TURN) continue;
          isOpen[next] = 0;
          members.push(next);
        }
      }
    }
    return members;
  };

  const found: Stripes[] = [];
  for (let start = 0; start < count; start++) {
    if (!isOpen[start]) continue;
    const members = collect(start);
    if (members.length < MIN_BLOCKS) continue;
    const sum = (values: Float32Array) => members.reduce((total, block) => total + values[block]!, 0);
    const angle = Math.atan2(2 * sum(xy), sum(xx) - sum(yy)) / 2;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const places = members.map((block) => [(block % columns) + 0.5, Math.floor(block / columns) + 0.5] as const);
    const across = places.map(([x, y]) => (x * cos + y * sin) * BLOCK);
    const along = places.map(([x, y]) => (y * cos - x * sin) * BLOCK);
    const [left, right] = [Math.min(...across), Math.max(...across)];
    const [top, bottom] = [Math.min(...along), Math.max(...along)];
    const u = (left + right) / 2;
    const v = (top + bottom) / 2;
    found.push({
      middle: [u * cos - v * sin, u * sin + v * cos],
      angle,
      length: right - left + BLOCK,
      depth: bottom - top + BLOCK,
    });
  }
  return { stripes: found, matrixCentre };
}

function sharpen(row: Float32Array) {
  const radius = Math.round(SHARPEN_RADIUS * ZOOM);
  const source = row.slice();
  const last = row.length - 1;
  let sum = 0;
  for (let x = -radius; x <= radius; x++) sum += source[Math.max(0, x)]!;
  for (let x = 0; x <= last; x++) {
    const mean = sum / (2 * radius + 1);
    row[x] = Math.min(255, Math.max(0, source[x]! + SHARPEN * (source[x]! - mean)));
    sum += source[Math.min(last, x + radius + 1)]! - source[Math.max(0, x - radius)]!;
  }
}

export interface Strip {
  picture: Picture;
  /** Finds where a point of the strip is in the picture it came from. */
  locate: (point: Point) => Point;
}

/**
 * Redraws an area so that its bars stand upright. Each row is an average along
 * the bars, which removes noise without softening the bars. Every second row is
 * sharpened, because that reads blurred codes but can spoil clean ones.
 */
export function straighten({ data, width, height }: Picture, { middle, angle, length, depth }: Stripes): Strip {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const span = length + QUIET_ZONE * 2;
  const usable = depth * 0.8;
  const rows = Math.max(MIN_ROWS, Math.round(usable / LINES_PER_ROW));
  const spacing = usable / rows;
  const lines = Math.min(LINES_PER_ROW, Math.max(1, Math.round(spacing)));
  const columns = Math.round(span * ZOOM);
  const locate = ([x, y]: Point): Point => {
    const u = x / ZOOM - span / 2;
    const v = (y / (rows * ROW_HEIGHT) - 0.5) * usable;
    return [middle[0] + u * cos - v * sin, middle[1] + u * sin + v * cos];
  };

  const pixels = new Uint32Array(columns * rows * ROW_HEIGHT);
  const stride = width * 4;
  for (let row = 0; row < rows; row++) {
    const light = new Float32Array(columns);
    for (let line = 0; line < lines; line++) {
      const start = locate([0, (row + (line + 0.5) / lines) * ROW_HEIGHT]);
      for (let x = 0; x < columns; x++) {
        const sourceX = Math.min(width - 2, Math.max(0, start[0] + (x / ZOOM) * cos));
        const sourceY = Math.min(height - 2, Math.max(0, start[1] + (x / ZOOM) * sin));
        const left = Math.floor(sourceX);
        const top = Math.floor(sourceY);
        const fx = sourceX - left;
        const fy = sourceY - top;
        const at = top * stride + left * 4 + 1;
        const upper = data[at]! * (1 - fx) + data[at + 4]! * fx;
        const lower = data[at + stride]! * (1 - fx) + data[at + stride + 4]! * fx;
        light[x]! += (upper * (1 - fy) + lower * fy) / lines;
      }
    }
    if (row % 2 === 1) sharpen(light);
    const start = row * ROW_HEIGHT * columns;
    for (let x = 0; x < columns; x++) pixels[start + x] = 0xff000000 | (Math.round(light[x]!) * 0x010101);
    for (let copy = 1; copy < ROW_HEIGHT; copy++) pixels.copyWithin(start + copy * columns, start, start + columns);
  }
  return {
    picture: { data: new Uint8ClampedArray(pixels.buffer), width: columns, height: rows * ROW_HEIGHT },
    locate,
  };
}
