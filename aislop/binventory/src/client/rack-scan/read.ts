import { completeCode } from '../../shared/codes.js';
import type { Point, Quad } from '../../shared/rack-photo.js';
import { readWith, reliable } from '../scanning/matrix.js';
import type { Picture } from '../scanning/types.js';

export interface Reading {
  width: number;
  height: number;
  codes: { code: string; label: Quad }[];
}

function clockwise(corners: Point[]): Quad {
  const x = corners.reduce((s, p) => s + p[0], 0) / 4;
  const y = corners.reduce((s, p) => s + p[1], 0) / 4;
  const angle = (p: Point) => Math.atan2(p[1] - y, p[0] - x);
  corners.sort((a, b) => angle(a) - angle(b));
  const start = corners.reduce((best, p, i) => p[0] + p[1] < corners[best]![0] + corners[best]![1] ? i : best, 0);
  return [...corners.slice(start), ...corners.slice(0, start)] as Quad;
}

function sharpen({ width, height, data }: Picture): Picture {
  const pixels = new Uint32Array(width * height);
  const stride = 4 * width;
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const i = y * width + x;
      const k = i * 4 + 1;
      const value = 5 * data[k]! - data[k - 8]! - data[k + 8]! - data[k - 2 * stride]! - data[k + 2 * stride]!;
      pixels[i] = 0xff000000 | (0x010101 * Math.max(0, Math.min(255, value)));
    }
  }
  return { width, height, data: new Uint8ClampedArray(pixels.buffer) };
}

export async function readTiles(
  width: number, height: number, host: string,
  tile: (x: number, y: number, width: number, height: number) => Picture,
  progress: (fraction: number) => void,
): Promise<Reading> {
  const side = 2000;
  const overlap = 400;
  const count = (length: number) => Math.max(1, Math.ceil((length - overlap) / (side - overlap)));
  const total = count(width) * count(height);
  let done = 0;
  const found = new Map<string, Quad>();
  for (let y = 0; y === 0 || y + overlap < height; y += side - overlap) {
    for (let x = 0; x === 0 || x + overlap < width; x += side - overlap) {
      const original = tile(x, y, Math.min(side, width - x), Math.min(side, height - y));
      for (const picture of [original, sharpen(original)]) {
        const results = await readWith(picture, { formats: ['QRCode'], textMode: 'Plain', tryDownscale: false, tryInvert: false });
        for (const { text, position } of results.filter(reliable)) {
          const code = completeCode(text, host);
          if (!code || found.has(code)) continue;
          const { topLeft, topRight, bottomRight, bottomLeft } = position;
          const corners = clockwise([topLeft, topRight, bottomRight, bottomLeft].map(p => [x + p.x, y + p.y]));
          const label = corners.map(([u, v]): Point => [
            Math.max(0, Math.min(1, u / width)), Math.max(0, Math.min(1, v / height)),
          ]) as Quad;
          found.set(code, label);
        }
      }
      progress(++done / total);
    }
  }
  return { width, height, codes: Array.from(found, ([code, label]) => ({ code, label })) };
}
