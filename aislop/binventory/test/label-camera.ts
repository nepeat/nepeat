import type { Picture } from '../src/client/scanning/types.js';
import { DOTS_PER_MM, PICTURE_WIDTH, SMALL_LENGTH } from '../src/shared/printers.js';

const PRINT_WIDTH = 438;
const TAPE_WIDTH = 402;

/** The dots that a SignMaker burns for a job, over the width and the length that the job asks for. */
function burn(job: Buffer) {
  const text = job.toString('latin1');
  const { index, 0: header, 1: left, 2: top, 3: rowBytes, 4: rows } = /BITMAP (\d+),(\d+),(\d+),(\d+),0,/.exec(text)!;
  const length = Number(/^SIZE 54\.8 mm,(\d+) mm\r\n/.exec(text)![1]);
  const height = length * DOTS_PER_MM;
  const dots = new Uint8Array(PRINT_WIDTH * height);
  const ink = (x: number, y: number) => {
    if (x < 0 || x >= PRINT_WIDTH || y < 0 || y >= height) throw new Error('A dot outside the label');
    dots[y * PRINT_WIDTH + x] = 1;
  };
  for (const [, ...numbers] of text.slice(0, index).matchAll(/^BAR (\d+),(\d+),(\d+),(\d+)\r$/gm)) {
    const [x, y, across, along] = numbers.map(Number) as [number, number, number, number];
    for (let row = y; row < y + along; row++) for (let column = x; column < x + across; column++) ink(column, row);
  }
  const width = Number(rowBytes) * 8;
  for (let dot = 0; dot < width * Number(rows); dot++) {
    if (!(job[index + header.length + (dot >> 3)]! & (0x80 >> (dot & 7)))) ink(Number(left) + (dot % width), Number(top) + Math.floor(dot / width));
  }
  return { dots, length, height };
}

function pictureOf(width: number, height: number, isBlack: (x: number, y: number) => boolean): Picture {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (isBlack(x, y)) data.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
  return { data, width, height };
}

/** The picture that a job carries, read along the tape. */
export function flatLabel(job: Buffer): Picture {
  const { dots, height } = burn(job);
  return pictureOf(height, PICTURE_WIDTH, (x, y) => x + 5 < height && dots[(x + 5) * PRINT_WIDTH + 29 + PICTURE_WIDTH - 1 - y] === 1);
}

/**
 * The label that is cut off, upright. The tape of the SignMaker lies 10 dots beside the middle and is cut 5 dots late,
 * as measured on two labels, and here as many dots more as given.
 */
export function cutLabel(job: Buffer, { across = 0, along = 0 } = {}): Picture {
  const { dots, length, height } = burn(job);
  const isBlack = (x: number, y: number) =>
    y + 5 + along < height && dots[(y + 5 + along) * PRINT_WIDTH + (PRINT_WIDTH - TAPE_WIDTH) / 2 + 10 + across + x] === 1;
  return length === SMALL_LENGTH
    ? pictureOf(TAPE_WIDTH, height, isBlack)
    : pictureOf(height, TAPE_WIDTH, (x, y) => isBlack(TAPE_WIDTH - 1 - y, x));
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
