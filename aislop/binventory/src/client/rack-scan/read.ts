import type { ReaderOptions, ReadResult } from 'zxing-wasm/reader';
import { completeCode } from '../../shared/codes.js';
import type { Point, Quad } from '../../shared/rack-photo.js';
import { readWith, reliable } from '../scanning/matrix.js';
import { straightenPole } from '../scanning/pole.js';
import { recover } from '../scanning/recover.js';
import { analyseEdges, straighten, type Strip } from '../scanning/stripes.js';
import type { Picture } from '../scanning/types.js';

export interface Reading {
  width: number;
  height: number;
  codes: { code: string; label: Quad; recovered?: boolean }[];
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

const qr: ReaderOptions = { formats: ['QRCode'], textMode: 'Plain', tryDownscale: false, tryInvert: false };

function* poleViews(picture: Picture): Generator<Strip> {
  for (const strip of straightenPole(picture)) {
    yield strip;
    const { width, height, data } = strip.picture;
    const pixels = new Uint32Array(width * height);
    const source = new Uint32Array(data.buffer);
    for (const across of [-1, 1]) for (const down of [-1, 1]) {
      const arc = (y: number) => Math.round(.2 * (y - height / 2) ** 2 / height);
      for (let y = 0; y < height; y++) {
        const shift = arc(y);
        const v = y + down * shift;
        for (let x = 0; x < width; x++) {
          const u = x + across * shift;
          pixels[y * width + x] = u < 0 || u >= width ? 0xffffffff : source[v * width + u] ?? 0xffffffff;
        }
      }
      yield {
        picture: { width, height, data: new Uint8ClampedArray(pixels.buffer) },
        locate: ([x, y]) => strip.locate([x + across * arc(y), y + down * arc(y)]),
      };
    }
  }
}

async function readTile(picture: Picture, add: (result: ReadResult, locate?: (point: Point) => Point, first?: boolean) => boolean) {
  const detections = await readWith(picture, {
    ...qr, formats: ['QRCode', 'Code128'], returnErrors: true, tryDownscale: true, downscaleFactor: 2,
  });
  for (const result of detections) add(result, undefined, true);
  const hints = detections.filter(r => !r.isValid && r.format === 'QRCode' && r.symbol.width >= 15);
  const { stripes, matrixCentre } = analyseEdges(picture);
  if (hints.length || matrixCentre()) {
    for (const result of await readWith(sharpen(picture), qr)) add(result);
  }
  for (const strip of poleViews(picture)) {
    const results = await readWith(strip.picture, qr);
    if (results.some(result => add(result, strip.locate))) break;
  }
  for (const hint of hints.slice(0, 3)) {
    const hit = await recover(picture, hint, undefined);
    if (hit) add(hit.result, hit.locate);
  }
  for (const area of stripes) {
    if (area.length < 110 || area.length < area.depth * 1.3) continue;
    for (const offset of [0, -Math.PI / 18, Math.PI / 18]) {
      const strip = straighten(picture, { ...area, angle: area.angle + offset });
      const results = await readWith(strip.picture, { ...qr, formats: ['Code128'], tryRotate: false });
      if (results.some(result => add(result, strip.locate))) break;
    }
  }
}

export async function readTiles(
  width: number, height: number, host: string,
  tile: (x: number, y: number, width: number, height: number) => Picture,
  progress: (fraction: number, reading: Reading) => void,
): Promise<Reading> {
  const side = 2000;
  const overlap = 400;
  const count = (length: number) => Math.max(1, Math.ceil((length - overlap) / (side - overlap)));
  const total = count(width) * count(height);
  let done = 0;
  const found = new Map<string, Quad>();
  const linear = new Set<string>();
  const easy = new Set<string>();
  const reading = () => ({ width, height, codes: Array.from(found, ([code, label]) => ({ code, label, ...(!easy.has(code) && { recovered: true }) })) });
  for (let y = 0; y === 0 || y + overlap < height; y += side - overlap) {
    for (let x = 0; x === 0 || x + overlap < width; x += side - overlap) {
      const original = tile(x, y, Math.min(side, width - x), Math.min(side, height - y));
      await readTile(original, (result, locate = point => point, first) => {
        const bars = result.format === 'Code128';
        if (bars ? !result.isValid : result.format !== 'QRCode' || !reliable(result)) return false;
        const code = completeCode(result.text, host);
        if (!code) return false;
        if (first) easy.add(code);
        if (found.has(code) && (bars || !linear.has(code))) return true;
        const { topLeft, topRight, bottomRight, bottomLeft } = result.position;
        const corners = clockwise([topLeft, topRight, bottomRight, bottomLeft].map(p => locate([p.x, p.y])));
        const label = corners.map(([u, v]): Point => [
          Math.max(0, Math.min(1, (x + u) / width)), Math.max(0, Math.min(1, (y + v) / height)),
        ]) as Quad;
        if (bars) linear.add(code);
        else linear.delete(code);
        found.set(code, label);
        return true;
      });
      progress(++done / total, reading());
    }
  }
  return reading();
}
