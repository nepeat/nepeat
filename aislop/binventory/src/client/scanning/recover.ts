import type { ReadResult } from 'zxing-wasm/reader';
import { grids } from './grid.js';
import { readWith, reliable } from './matrix.js';
import { combine, type FrameHistory } from './stack.js';
import type { Picture, Point } from './types.js';

function enhance(source: Picture, centre: Point, span: number, blur: number, radius: number, zoom: number) {
  const width = Math.min(span, source.width);
  const height = Math.min(span, source.height);
  const left = Math.min(source.width - width, Math.max(0, Math.round(centre[0] - width / 2)));
  const top = Math.min(source.height - height, Math.max(0, Math.round(centre[1] - height / 2)));
  const pitch = width + 1;
  const sum = new Uint32Array(pitch * (height + 1));
  const squares = new Float64Array(sum.length);
  for (let y = 0; y < height; y++) {
    let total = 0;
    let power = 0;
    for (let x = 0; x < width; x++) {
      const grey = source.data[((y + top) * source.width + x + left) * 4 + 1]!;
      const i = (y + 1) * pitch + x + 1;
      sum[i] = sum[i - pitch]! + (total += grey);
      squares[i] = squares[i - pitch]! + (power += grey * grey);
    }
  }
  const mean = (table: Uint32Array | Float64Array, x: number, y: number, r: number) => {
    const a = Math.max(0, x - r);
    const b = Math.min(width, x + r + 1);
    const c = Math.max(0, y - r) * pitch;
    const d = Math.min(height, y + r + 1) * pitch;
    return (table[d + b]! - table[d + a]! - table[c + b]! + table[c + a]!) * pitch / ((b - a) * (d - c));
  };
  const out = width * zoom;
  const pixels = new Uint32Array(out * height * zoom);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const base = mean(sum, x, y, radius);
      const contrast = Math.sqrt(16 + mean(squares, x, y, radius) - base * base);
      const value = (mean(sum, x, y, blur) - base) / contrast;
      const light = Math.round(Math.max(0, Math.min(255, 128 + 90 * value)));
      const start = (y * out + x) * zoom;
      pixels[start] = 0xff000000 | (0x010101 * light);
      if (zoom === 2) pixels[start + 1] = pixels[start + out] = pixels[start + out + 1] = pixels[start]!;
    }
  }
  return {
    picture: { width: out, height: height * zoom, data: new Uint8ClampedArray(pixels.buffer) },
    locate: ([x, y]: Point): Point => [x / zoom + left, y / zoom + top],
  };
}

const formats = ['QRCode', 'Aztec', 'DataMatrix'] as const;
const valid = (result: ReadResult) => reliable(result) && formats.some((f) => f === result.format);

export async function recover(
  source: Picture, hint: ReadResult | undefined, centre: Point | undefined, onTrying?: () => void, history?: FrameHistory,
): Promise<{ result: ReadResult; locate: (point: Point) => Point } | undefined> {
  let span = 320;
  let dot = 5;
  if (hint) {
    const { topLeft: a, topRight: b, bottomRight: c, bottomLeft: d } = hint.position;
    const side = Math.max(Math.hypot(b.x - a.x, b.y - a.y), Math.hypot(d.x - a.x, d.y - a.y));
    if (side > 28 && side < 550) {
      centre = [(a.x + c.x) / 2, (a.y + c.y) / 2];
      dot = side / hint.symbol.width;
      span = Math.max(96, Math.ceil(side * 1.8));
    }
  }
  if (!centre) return;
  if (hint) onTrying?.();
  let smooth: Picture | undefined;
  let fitted = false;
  for (const [blur, radius, zoom] of [[Math.round(dot / 5), Math.round(dot * 3.6), 1], [0, 5, 1], [2, 22, 1], [0, 7, 2]] as const) {
    if (zoom === 2 && (fitted || span > 320)) break;
    const crop = enhance(source, centre, zoom === 2 ? 144 : span, blur, radius, zoom);
    smooth ??= crop.picture;
    const results = await readWith(crop.picture, {
      formats: [...formats], textMode: 'Plain', tryDownscale: false, tryInvert: true, returnErrors: true,
    });
    const hit = results.find(valid);
    if (hit) return { result: hit, locate: crop.locate };
    if (fitted) continue;
    const local = results.find((r) => !r.isValid && formats.some((f) => f === r.format) && r.symbol.width >= 14);
    const candidate = local ?? (zoom === 1 && blur !== 2 ? hint : undefined);
    if (!candidate) continue;
    const format = formats.find((f) => f === candidate.format)!;
    onTrying?.();
    fitted = true;
    for (const grid of grids(zoom === 1 ? smooth : crop.picture, candidate, local ? [0, 0] : crop.locate([0, 0]))) {
      const read = await readWith(grid.picture, {
        formats: [format], textMode: 'Plain', tryDownscale: false, tryInvert: false, isPure: true,
      });
      const result = read.find(valid);
      if (result) return { result, locate: (point: Point) => crop.locate(grid.locate(point)) };
    }
  }
  if (!history) return;
  const combined = combine(source, centre, history);
  if (!combined) return;
  onTrying?.();
  const results = await readWith(combined.picture, {
    formats: [...formats], textMode: 'Plain', tryDownscale: false, tryInvert: true, returnErrors: true,
  });
  const hit = results.find(valid);
  if (hit) return { result: hit, locate: combined.locate };
  const grid = results.find((r) => (r.format === 'QRCode' || r.format === 'Aztec') && r.symbol.width >= 15);
  if (!grid) return;
  const retry = await recover(combined.picture, grid, undefined, onTrying);
  if (retry) return { result: retry.result, locate: (point) => combined.locate(retry.locate(point)) };
}
