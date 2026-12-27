import type { Picture } from '../src/client/scanning/types.js';
import { PICTURE_WIDTH } from '../src/shared/printing.js';

export function flatLabel(job: Buffer): Picture {
  const [, header, rows] = /(BITMAP 3,0,50,(\d+),0,)/.exec(job.toString('latin1'))!;
  const start = job.indexOf(header!) + header!.length;
  const width = Number(rows);
  const height = PICTURE_WIDTH;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      const dot = (width - 1 - x) * height + y;
      if (job[start + (dot >> 3)]! & (0x80 >> (dot % 8))) continue;
      const at = (y * width + x) * 4;
      data.fill(0, at, at + 3);
    }
  }
  return { data, width, height };
}

export function onBin(label: Picture, half: number, bent: boolean): Picture {
  const width = 720;
  const height = 420;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const centre = label.width * (half ? 0.75 : 0.25);
  const margin = label.width === 800 ? 32 : 0;
  const sample = (x: number, y: number) => {
    const dx = x - width / 2;
    const dy = y - height / 2;
    const u = centre + (dx * 0.966 + dy * 0.259) / 0.49;
    const v = 200 + (dy * 0.966 - dx * 0.259) / 0.55;
    const curl = bent ? Math.max(0, 100 - Math.min(u, label.width - u)) ** 2 / 320 : 0;
    const col = Math.floor(u + (u < centre ? -curl : curl));
    const row = Math.floor(v + curl * 0.3);
    if (col < margin || col >= label.width - margin || row < 36 || row >= 364) return 255;
    const pixel = label.data[(row * label.width + col) * 4]!;
    const shine = bent ? 255 * Math.exp(-((v - 190) ** 2) / 50) : 0;
    return Math.max(pixel, shine);
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let total = 0;
      for (const dy of [-0.6, 0, 0.6]) for (const dx of [-0.6, 0, 0.6]) total += sample(x + dx, y + dy);
      const at = (y * width + x) * 4;
      data.fill(total / 9, at, at + 3);
    }
  }
  return { data, width, height };
}

export function onPole(label: Picture, view: number, width = 1280, distance = 150, glare = 0.55, tilt = 0, aim = label.width / 2): Picture {
  const height = width * 9 / 16;
  const radius = 12.5;
  const axis = distance + radius;
  const focal = width / (2 * Math.tan(35 * Math.PI / 180));
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const cos = Math.cos(tilt);
  const sin = Math.sin(tilt);
  const sample = (x: number, y: number) => {
    const slope = (y * cos - x * sin) / focal;
    const discriminant = radius ** 2 - slope ** 2 * (axis ** 2 - radius ** 2);
    if (discriminant <= 0) return 132;
    const z = (axis - Math.sqrt(discriminant)) / (1 + slope ** 2);
    const angle = Math.atan2(slope * z, axis - z);
    const row = Math.floor(label.height / 2 + (angle + view) * radius * 8);
    const col = Math.floor(aim + (x * cos + y * sin) * z * 8 / focal);
    const onPaper = col >= 0 && col < label.width && row >= 0 && row < label.height;
    const value = onPaper ? label.data[(row * label.width + col) * 4]! * 0.83 + 24 : 85;
    const reflection = glare * Math.exp(-0.5 * (angle / 0.087) ** 2);
    return value * (0.65 + 0.35 * Math.cos(angle)) * (1 - reflection) + 255 * reflection;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let total = 0;
      const dx = x - width / 2;
      const dy = y - height / 2;
      if (Math.abs(dy * cos - dx * sin) > focal * radius / distance + 2) total = 132 * 9;
      else for (const v of [-0.6, 0, 0.6]) for (const u of [-0.6, 0, 0.6]) total += sample(dx + u, dy + v);
      const at = (y * width + x) * 4;
      data.fill(total / 9, at, at + 3);
    }
  }
  return { data, width, height };
}
