import type { Point, Quad } from '../../shared/rack-photo.js';
import type { BinColor } from '../../shared/types.js';
import type { Picture } from '../scanning/types.js';

export function front({ data, width, height }: Picture, label: Quad, color?: BinColor): Point {
  const x = label.reduce((sum, p) => sum + p[0], 0) * width / 4;
  const y = label.reduce((sum, p) => sum + p[1], 0) * height / 4;
  const side = Math.max(4, (label[1][0] - label[0][0]) * width);
  const pixel = (u: number, v: number) => {
    const i = 4 * (Math.round(v) * width + Math.round(u));
    const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!;
    if (color === 'blue' && b > 65 && b > 1.6 * r && b > 1.5 * g) return 'bin';
    if (color === 'yellow' && r > 110 && g > 80 && b * 1.8 < g && r > g * .9) return 'bin';
    return Math.min(r, g, b) > 116 && Math.max(r, g, b) - Math.min(r, g, b) < 64 ? 'paper' : 'other';
  };
  const edge = (direction: number, part: 'paper' | 'bin') => {
    let end = .5;
    for (let d = .55; d <= (part === 'bin' ? 7 : 3.9); d += .08) {
      const u = x + direction * d * side;
      if (u < 0 || u >= width - 1) break;
      let hits = 0;
      for (let i = -4; i <= 4; i++) if (pixel(u, y + side * i / 9) === part) hits++;
      if (hits >= 4) end = d;
      else if (d - end > (part === 'bin' && end === .5 ? 3 : .28)) break;
    }
    return end;
  };
  let left = edge(-1, 'paper'), right = edge(1, 'paper');
  if (left + right > 4.8) left = right = .5;
  if (color === 'yellow' || color === 'blue') {
    const a = edge(-1, 'bin'), b = edge(1, 'bin');
    if (a > 1 && b > 1 && Math.abs(b - a) < 3.5) [left, right] = [a, b];
  }
  return [(x + (right - left) * side / 2) / width, y / height];
}

export async function sample(image: Blob) {
  const bitmap = await createImageBitmap(image);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const pen = canvas.getContext('2d')!;
    pen.drawImage(bitmap, 0, 0);
    const data = pen.getImageData(0, 0, bitmap.width, bitmap.height);
    canvas.width = 0;
    return data;
  } finally {
    bitmap.close();
  }
}
