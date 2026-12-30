import type { Point, Quad } from '../../shared/rack-photo.js';
import type { BinColor } from '../../shared/types.js';
import type { Picture } from '../scanning/types.js';

function sample({ data, width, height }: Picture, [a, b, c, d]: Quad, u: number, v: number) {
  const at = (i: 0 | 1) => (a[i] * (1 - u) + b[i] * u) * (1 - v) + (d[i] * (1 - u) + c[i] * u) * v;
  const x = Math.floor(at(0) * width), y = Math.floor(at(1) * height);
  if (x < 0 || y < 0 || x >= width || y >= height) return null;
  const offset = (y * width + x) * 4;
  return [data[offset]!, data[offset + 1]!, data[offset + 2]!] as const;
}

function plastic(r: number, g: number, b: number): BinColor | undefined {
  if (b > 75 && b > r * 1.8 && b > g * 1.55) return 'blue';
  if (r > 120 && g > 78 && g > b * 1.9 && g > r * .63 && g < r * 1.08) return 'yellow';
  if (r > 115 && r > g * 2.8 && r > b * 2.8) return 'red';
  if (g > 90 && g > r * 1.8 && g > b * 1.6) return 'green';
}

export function binColor(picture: Picture, box: Quad): BinColor | undefined {
  const votes = new Map<BinColor, number>();
  for (const left of [.06, .56]) for (const top of [.08, .52]) {
    const counts = new Map<BinColor, number>();
    for (let x = 0; x < 12; x++) for (let y = 0; y < 12; y++) {
      const pixel = sample(picture, box, left + x / 30, top + y / 30);
      const color = pixel && plastic(...pixel);
      if (color) counts.set(color, (counts.get(color) ?? 0) + 1);
    }
    for (const [color, count] of counts) if (count >= 70) votes.set(color, (votes.get(color) ?? 0) + 1);
  }
  return [...votes].find(([, count]) => count >= 3)?.[0];
}

export function oldDesign(picture: Picture, label: Quad) {
  const length = (a: Point, b: Point) => Math.hypot((a[0] - b[0]) * picture.width, (a[1] - b[1]) * picture.height);
  const width = length(label[0], label[1]), height = length(label[0], label[3]);
  if (width < 28 || height < width * .75 || height > width * 1.35) return false;
  const white = (u: number, v: number, w: number, h: number) => {
    let light = 0;
    for (let x = 0; x < 20; x++) for (let y = 0; y < 8; y++) {
      const pixel = sample(picture, label, u + w * x / 20, v + h * y / 8);
      if (pixel && Math.min(...pixel) > 145 && Math.max(...pixel) - Math.min(...pixel) < 48) light++;
    }
    return light / 160;
  };
  const text = white(1.23, .05, 1.5, .88);
  return text > .48 && text < .93 && white(.02, -.23, .96, .18) > .95 && white(.02, 1.08, .96, .16) > .95 &&
    white(1.15, -.15, 1.6, .15) > .9 && white(-.75, .1, .48, .8) < .45;
}

export function clearBorder(picture: Picture, label: Quad) {
  for (const edge of [0, 1, 2, 3]) {
    let paper = 0;
    for (let i = 0; i < 20; i++) {
      const at = (i + .5) / 20;
      const across = edge % 2 === 0 ? -.08 : 1.08;
      const pixel = edge < 2 ? sample(picture, label, at, across) : sample(picture, label, across, at);
      if (pixel && Math.min(...pixel) > 125 && Math.max(...pixel) - Math.min(...pixel) < 55) paper++;
    }
    if (paper < 17) return false;
  }
  return true;
}
