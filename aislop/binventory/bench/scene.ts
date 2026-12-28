import { encode } from 'uqr';
import { writeBarcode, type WriterOptions } from 'zxing-wasm/writer';
import type { Picture } from '../src/client/scanning/types.js';

export type LabelFormat = 'QRCode' | 'DataMatrix' | 'Aztec' | 'Code128' | 'Code39' | 'UPCA' | 'UPCE' | 'EAN13' | 'EAN8';

export interface Label {
  text: string;
  format: LabelFormat;
}

/** Where a label is and how it faces the camera. Angles are in degrees, positions in pixels from the centre. */
export interface Pose {
  x: number;
  y: number;
  /** Turn in the plane of the picture. */
  rotation: number;
  /** Lean away from the camera, about an axis at `tiltAxis` in the plane of the label. */
  tilt: number;
  tiltAxis: number;
  /** Width of the narrowest bar or dot, seen from the front. */
  pixelsPerModule: number;
}

export interface Conditions {
  /** Standard deviation of the blur in pixels. */
  blur: number;
  /** Length of a horizontal smear in pixels. */
  motion: number;
  /** Brightness of white paper, from 0 to 255. */
  white: number;
  black: number;
  /** Standard deviation of the sensor noise. */
  noise: number;
}

export interface Placed {
  label: Label;
  pose: Pose;
  cylinder?: {
    diameterMm: number;
    moduleMm?: number;
    turn: number;
    copies?: number;
    ecc?: 'L' | 'M' | 'Q' | 'H';
  };
}

export const CLEAR: Conditions = { blur: 0.6, motion: 0, white: 215, black: 35, noise: 3 };

/** A phone's main camera at 1920 x 1080 sees about 69 degrees along its long side. */
export const FOCAL_LENGTH = 1400;
const QUIET = 10;
const BAR_HEIGHT = 0.42;

export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

interface Artwork {
  dark: Uint8Array;
  columns: number;
  rows: number;
  /** Size in modules. A linear code has one row that is stretched to this height. */
  width: number;
  height: number;
}

const artworks = new Map<string, Promise<Artwork>>();

async function drawArtwork({ text, format }: Label): Promise<Artwork> {
  const options: WriterOptions = { format, scale: 1, addQuietZones: false, addHRT: false };
  if (format === 'DataMatrix') options.options = 'forceSquare';
  const { symbol, error } = await writeBarcode(text, options);
  if (error) throw new Error(`${format} "${text}": ${error}`);
  const { data, width: columns, height } = symbol;
  const isMatrix = ['QRCode', 'DataMatrix', 'Aztec'].includes(format);
  const rows = isMatrix ? height : 1;
  const row = isMatrix ? 0 : Math.floor(height / 2) * columns;
  const dark = Uint8Array.from({ length: columns * rows }, (_, at) => (data[row + at] === 0 ? 1 : 0));
  return { dark, columns, rows, width: columns, height: isMatrix ? rows : Math.round(columns * BAR_HEIGHT) };
}

const artworkOf = (label: Label) => {
  const key = `${label.format}:${label.text}`;
  let artwork = artworks.get(key);
  if (!artwork) artworks.set(key, (artwork = drawArtwork(label)));
  return artwork;
};

type Vector = readonly [number, number, number];
const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const RADIANS = Math.PI / 180;

function axesOf({ rotation, tilt, tiltAxis }: Pose): { across: Vector; down: Vector; normal: Vector } {
  const [ct, st] = [Math.cos(tilt * RADIANS), Math.sin(tilt * RADIANS)];
  const [ca, sa] = [Math.cos(tiltAxis * RADIANS), Math.sin(tiltAxis * RADIANS)];
  const [cr, sr] = [Math.cos(rotation * RADIANS), Math.sin(rotation * RADIANS)];
  const lean = ([x, y]: readonly [number, number]): Vector => {
    const along = x * ca + y * sa;
    const beside = -x * sa + y * ca;
    return [along * ca - beside * ct * sa, along * sa + beside * ct * ca, beside * st];
  };
  const turn = ([x, y, z]: Vector): Vector => [x * cr - y * sr, x * sr + y * cr, z];
  const across = turn(lean([1, 0]));
  const down = turn(lean([0, 1]));
  const normal: Vector = [
    across[1] * down[2] - across[2] * down[1],
    across[2] * down[0] - across[0] * down[2],
    across[0] * down[1] - across[1] * down[0],
  ];
  return { across, down, normal };
}

/** The corners of the printed code in the picture, in reading order from its top left. */
export async function outlineOf({ label, pose }: Placed, width: number, height: number): Promise<[number, number][]> {
  const artwork = await artworkOf(label);
  const { across, down } = axesOf(pose);
  const size = pose.pixelsPerModule / FOCAL_LENGTH;
  const middle: Vector = [pose.x / FOCAL_LENGTH, pose.y / FOCAL_LENGTH, 1];
  return (
    [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const
  ).map(([u, v]) => {
    const a = (u * artwork.width * size) / 2;
    const b = (v * artwork.height * size) / 2;
    const point = [0, 1, 2].map((at) => middle[at]! + across[at]! * a + down[at]! * b);
    return [width / 2 + (FOCAL_LENGTH * point[0]!) / point[2]!, height / 2 + (FOCAL_LENGTH * point[1]!) / point[2]!];
  });
}

function paintBackground(light: Float32Array, width: number, height: number, next: () => number) {
  const grid = 48;
  const columns = Math.ceil(width / grid) + 2;
  const knots = Float32Array.from({ length: columns * (Math.ceil(height / grid) + 2) }, next);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / grid);
    const fy = y / grid - row;
    for (let x = 0; x < width; x++) {
      const column = Math.floor(x / grid);
      const fx = x / grid - column;
      const at = row * columns + column;
      const top = knots[at]! * (1 - fx) + knots[at + 1]! * fx;
      const bottom = knots[at + columns]! * (1 - fx) + knots[at + columns + 1]! * fx;
      light[y * width + x] = 0.35 + 0.35 * (top * (1 - fy) + bottom * fy);
    }
  }
  for (let line = 0; line < 14; line++) {
    const left = next() * width;
    const top = Math.floor(next() * height);
    const size = 8 + Math.floor(next() * 22);
    const shade = next() < 0.5 ? 0.1 : 0.85;
    let x = left;
    for (let letter = 0; letter < 6 + next() * 18; letter++) {
      for (let stroke = 0; stroke < 3; stroke++) {
        const isTall = next() < 0.5;
        const x0 = Math.floor(x + next() * size * 0.5);
        const y0 = Math.floor(top + (isTall ? 0 : next() * size * 0.8));
        const x1 = x0 + (isTall ? Math.max(2, size * 0.14) : size * 0.55);
        const y1 = y0 + (isTall ? size : Math.max(2, size * 0.14));
        for (let py = Math.max(0, y0); py < Math.min(height, y1); py++) {
          for (let px = Math.max(0, x0); px < Math.min(width, x1); px++) light[py * width + px] = shade;
        }
      }
      x += size * 0.8;
    }
  }
}

function paintLabel(light: Float32Array, width: number, height: number, artwork: Artwork, pose: Pose) {
  const { across, down, normal } = axesOf(pose);
  const size = pose.pixelsPerModule / FOCAL_LENGTH;
  const middle: Vector = [pose.x / FOCAL_LENGTH, pose.y / FOCAL_LENGTH, 1];
  const distance = dot(middle, normal);
  const paperX = artwork.width / 2 + QUIET;
  const paperY = artwork.height / 2 + QUIET;
  const corners = (
    [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const
  ).map(([u, v]) => {
    const point = [0, 1, 2].map((at) => middle[at]! + across[at]! * u * paperX * size + down[at]! * v * paperY * size);
    return [
      width / 2 + (FOCAL_LENGTH * point[0]!) / point[2]!,
      height / 2 + (FOCAL_LENGTH * point[1]!) / point[2]!,
    ] as const;
  });
  const left = Math.max(0, Math.floor(Math.min(...corners.map(([x]) => x))) - 1);
  const right = Math.min(width - 1, Math.ceil(Math.max(...corners.map(([x]) => x))) + 1);
  const top = Math.max(0, Math.floor(Math.min(...corners.map(([, y]) => y))) - 1);
  const bottom = Math.min(height - 1, Math.ceil(Math.max(...corners.map(([, y]) => y))) + 1);
  const samples = 4;
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      let covered = 0;
      let bright = 0;
      for (let sample = 0; sample < samples * samples; sample++) {
        const px = x + ((sample % samples) + 0.5) / samples - width / 2;
        const py = y + (Math.floor(sample / samples) + 0.5) / samples - height / 2;
        const ray: Vector = [px / FOCAL_LENGTH, py / FOCAL_LENGTH, 1];
        const reach = distance / dot(ray, normal);
        const hit: Vector = [ray[0] * reach - middle[0], ray[1] * reach - middle[1], reach - middle[2]];
        const u = dot(hit, across) / size;
        const v = dot(hit, down) / size;
        if (Math.abs(u) > paperX || Math.abs(v) > paperY) continue;
        covered++;
        const column = Math.floor(((u + artwork.width / 2) / artwork.width) * artwork.columns);
        const row = Math.floor(((v + artwork.height / 2) / artwork.height) * artwork.rows);
        const isInside = column >= 0 && row >= 0 && column < artwork.columns && row < artwork.rows;
        if (!isInside || artwork.dark[row * artwork.columns + column] === 0) bright++;
      }
      if (covered === 0) continue;
      const at = y * width + x;
      const share = covered / (samples * samples);
      light[at] = light[at]! * (1 - share) + bright / (samples * samples);
    }
  }
}

async function paintCylinder(light: Float32Array, width: number, height: number, { label, pose, cylinder }: Placed) {
  const { diameterMm, moduleMm = 0.5, turn, copies = 3, ecc = 'M' } = cylinder!;
  const radius = diameterMm / (2 * moduleMm);
  const { across: axis, down, normal } = axesOf(pose);
  const scale = pose.pixelsPerModule;
  const qr = label.format === 'QRCode' ? encode(label.text, { ecc, border: 0 }) : undefined;
  const bars = qr ? undefined : await artworkOf(label);
  const columns = qr?.size ?? bars!.columns;
  const step = columns + 4;
  const band = qr ? step * copies : 16.25 / moduleMm;
  const half = columns / 2 + QUIET;
  const extent = Math.ceil((half + 2 * radius) * scale * 1.2);
  const cx = width / 2 + pose.x;
  const cy = height / 2 + pose.y;
  const centre: Vector = [pose.x, pose.y, FOCAL_LENGTH];
  const along = dot(centre, axis);
  const side = dot(centre, down);
  const depth = dot(centre, normal) + radius * scale;
  const constant = side ** 2 + depth ** 2 - (radius * scale) ** 2;
  for (let y = Math.max(0, Math.floor(cy - extent)); y <= Math.min(height - 1, cy + extent); y++) {
    for (let x = Math.max(0, Math.floor(cx - extent)); x <= Math.min(width - 1, cx + extent); x++) {
      const at = y * width + x;
      let value = 0;
      for (let sample = 0; sample < 4; sample++) {
        const ray: Vector = [x + 0.25 + (sample % 2) / 2 - width / 2, y + 0.25 + (sample >> 1) / 2 - height / 2, FOCAL_LENGTH];
        const a = dot(ray, down);
        const b = dot(ray, normal);
        const projection = a * side + b * depth;
        const discriminant = projection ** 2 - (a * a + b * b) * constant;
        if (discriminant < 0) {
          value += light[at]!;
          continue;
        }
        const reach = constant / (projection + Math.sqrt(discriminant));
        const u = (reach * dot(ray, axis) - along) / scale;
        if (Math.abs(u) > half) {
          value += light[at]!;
          continue;
        }
        const v = radius * (Math.atan2(reach * a - side, depth - reach * b) - turn * RADIANS);
        if (Math.abs(v) > band / 2) {
          value += 0.2;
          continue;
        }
        const col = Math.floor(u + columns / 2);
        const row = Math.floor(((v + band / 2) % step) - 2);
        const dark = qr ? qr.data[row]?.[col] : bars!.dark[col];
        if (!dark) value++;
      }
      light[at] = value / 4;
    }
  }
}

function smooth(light: Float32Array, width: number, height: number, kernel: Float32Array, isAcross: boolean) {
  const radius = (kernel.length - 1) / 2;
  const source = light.slice();
  const step = isAcross ? 1 : width;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      const place = isAcross ? x : y;
      const last = (isAcross ? width : height) - 1;
      let sum = 0;
      for (let k = -radius; k <= radius; k++) {
        const clamped = Math.min(last, Math.max(0, place + k)) - place;
        sum += kernel[k + radius]! * source[at + clamped * step]!;
      }
      light[at] = sum;
    }
  }
}

function gaussian(deviation: number): Float32Array {
  const radius = Math.max(1, Math.ceil(deviation * 3));
  const kernel = Float32Array.from({ length: radius * 2 + 1 }, (_, at) =>
    Math.exp(-((at - radius) ** 2) / (2 * deviation ** 2)),
  );
  const total = kernel.reduce((sum, value) => sum + value, 0);
  return kernel.map((value) => value / total);
}

export interface Scene {
  width: number;
  height: number;
  seed: number;
  placed: Placed[];
  conditions: Conditions;
}

/** Draws what a camera would see. The same scene always gives the same pixels. */
export async function render({ width, height, seed, placed, conditions }: Scene): Promise<Picture> {
  const next = random(seed);
  const light = new Float32Array(width * height);
  paintBackground(light, width, height, next);
  for (const each of placed) {
    if (each.cylinder) await paintCylinder(light, width, height, each);
    else paintLabel(light, width, height, await artworkOf(each.label), each.pose);
  }
  if (conditions.blur > 0) {
    const kernel = gaussian(conditions.blur);
    smooth(light, width, height, kernel, true);
    smooth(light, width, height, kernel, false);
  }
  if (conditions.motion > 1) {
    const length = Math.round(conditions.motion) | 1;
    smooth(light, width, height, new Float32Array(length).fill(1 / length), true);
  }

  const data = new Uint8ClampedArray(width * height * 4);
  const slope = (next() - 0.5) * 0.35;
  for (let at = 0; at < light.length; at++) {
    const shading = 1 + slope * (((at % width) / width) * 2 - 1);
    const noise = Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()) * conditions.noise;
    const value = (conditions.black + light[at]! * (conditions.white - conditions.black)) * shading + noise;
    data[at * 4] = data[at * 4 + 1] = data[at * 4 + 2] = value;
    data[at * 4 + 3] = 255;
  }
  return { data, width, height };
}
