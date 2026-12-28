import type { ReadResult } from 'zxing-wasm/reader';
import type { Strip } from './stripes.js';
import type { Picture, Point } from './types.js';

function fixedSquares(format: string, size: number) {
  const bits = new Int8Array(size * size);
  const ring = (x: number, y: number, radius: number, finder = false) => {
    for (let j = -radius; j <= radius; j++) for (let i = -radius; i <= radius; i++) {
      if (x + i < 0 || y + j < 0 || x + i >= size || y + j >= size) continue;
      const d = Math.max(Math.abs(i), Math.abs(j));
      bits[(y + j) * size + x + i] = finder ? (d === 2 || d === 4 ? 1 : -1) : d % 2 ? 1 : -1;
    }
  };
  if (format === 'QRCode') {
    ring(3, 3, 4, true);
    ring(size - 4, 3, 4, true);
    ring(3, size - 4, 4, true);
    if (size > 21) ring(size - 7, size - 7, 2);
    for (let i = 8; i < size - 8; i++) bits[6 * size + i] = bits[i * size + 6] = i % 2 ? 1 : -1;
  } else if (format === 'Aztec') {
    ring(size >> 1, size >> 1, 4);
  } else {
    for (let i = 0; i < size; i++) {
      bits[i * size] = bits[(size - 1) * size + i] = -1;
      bits[i] = i % 2 ? 1 : -1;
      bits[(i + 1) * size - 1] = i % 2 ? -1 : 1;
    }
  }
  return bits;
}

export function* grids(picture: Picture, result: ReadResult, offset: Point): Generator<Strip> {
  const { width: size, height } = result.symbol;
  if (size !== height || size < 14 || size > 49) return;
  const { topLeft: a, topRight: b, bottomRight: c, bottomLeft: d } = result.position;
  const dot = (Math.hypot(b.x - a.x, b.y - a.y) + Math.hypot(d.x - a.x, d.y - a.y)) / (2 * size);
  if (dot < 1.7 || dot > 28) return;
  const width = picture.width;
  const known = fixedSquares(result.format, size);
  const params = [a, b, c, d].flatMap(({ x, y }) => [x - offset[0], y - offset[1]]);
  params.push(0, 0, 0, 0);
  const weights = new Float32Array(size * size * 6);
  const values = new Float32Array(size * size);
  const p = new Float32Array(params);
  const basis = (u: number, v: number) =>
    [(1 - u) * (1 - v), u * (1 - v), u * v, (1 - u) * v, 4 * u * (1 - u), 4 * v * (1 - v)];
  for (let i = 0; i < values.length; i++)
    weights.set(basis((i % size + 0.5) / size, (Math.floor(i / size) + 0.5) / size), i * 6);

  const score = () => {
    let quality = 0;
    for (let i = 0, at = 0; i < values.length; i++) {
      let x = -0.5;
      let y = -0.5;
      for (let k = 0; k < 12; k += 2) {
        const w = weights[at++]!;
        x += p[k]! * w;
        y += p[k + 1]! * w;
      }
      if (x < 0 || y < 0 || x >= width - 1 || y >= picture.height - 1) return -Infinity;
      const index = (Math.floor(y) * width + Math.floor(x)) * 4 + 1;
      const fx = x - Math.floor(x);
      const fy = y - Math.floor(y);
      const row = width * 4;
      const data = picture.data;
      const top = data[index]! + fx * (data[index + 4]! - data[index]!);
      const lower = data[index + row]! + fx * (data[index + row + 4]! - data[index + row]!);
      const value = (top + (lower - top) * fy - 128) * (result.isInverted ? -1 : 1);
      values[i] = value;
      quality += known[i] ? value * known[i]! : Math.abs(value);
    }
    return quality;
  };
  const fit = (strong: boolean) => {
    let best = score();
    const steps = strong ? [0.4, 0.38, 0.36, 0.3, 0.28, 0.23, 0.2, 0.14, 0.1, 0.08, 0.08, 0.08]
      : [0.4, 0.38, 0.3, 0.23, 0.2, 0.14, 0.1, 0.08];
    for (const step of steps) {
      for (let k = 0; k < p.length; k++) {
        const base = p[k]!;
        let selected = base;
        for (const direction of [-1, 1]) {
          p[k] = base + direction * step * dot;
          const trial = score();
          if (trial > best) {
            best = trial;
            selected = p[k]!;
          }
        }
        p[k] = selected;
      }
    }
    return best;
  };
  if (score() < 0) return;
  const starts: Point[] = [[0, 0]];
  if (result.format === 'Aztec') starts.push([10, 1.3], [10, -1.3], [9, 1.3], [9, -1.3]);
  if (result.format === 'QRCode') {
    starts.push([8, 1.4], [8, -1.4], [10, 1.4], [10, -1.4]);
    if (size >= 25) starts.push([8, 2.25], [8, -2.25]);
  }
  let best = -Infinity;
  const fitted = p.slice();
  for (const [index, shift] of starts) {
    p.set(params);
    p[index]! += dot * shift;
    if (shift && result.format === 'Aztec') {
      for (let corner = index % 2; corner < 8; corner += 2) p[corner]! -= dot * shift;
    }
    const quality = fit(Math.abs(shift) > 2);
    if (quality > best) {
      best = quality;
      fitted.set(p);
      if (best > size * size * 95) break;
    }
  }
  p.set(fitted);
  score();
  let matched = 0;
  let fixed = 0;
  for (let i = 0; i < known.length; i++) {
    if (!known[i]) continue;
    fixed++;
    if (values[i]! * known[i]! > 0) matched++;
  }
  if (matched < fixed * 0.86) return;
  const scale = 4;
  const side = scale * (size + 8);
  const locate = ([x, y]: Point): Point => {
    const w = basis((x / scale - 4) / size, (y / scale - 4) / size);
    const project = (axis: number) => w.reduce((sum, value, i) => sum + value * p[2 * i + axis]!, 0);
    return [project(0), project(1)];
  };
  const pixels = new Uint32Array(side * side);
  const data = new Uint8ClampedArray(pixels.buffer);
  for (const threshold of [0, -16, 16]) {
    pixels.fill(0xffffffff);
    for (let i = 0; i < values.length; i++) {
      if (known[i] ? known[i]! > 0 : values[i]! > threshold) continue;
      const start = ((Math.floor(i / size) + 4) * side + (i % size) + 4) * scale;
      for (let j = start; j < start + scale * side; j += side) pixels.fill(0xff000000, j, j + scale);
    }
    yield { picture: { width: side, height: side, data }, locate };
  }
}
