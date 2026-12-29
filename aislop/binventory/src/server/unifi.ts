import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { Picture } from '../client/scanning/types.js';
import { isUbiquitiMac, readUbiquiti } from '../shared/units.js';

const executable = '/usr/bin/tesseract';
export const canReadPrint = existsSync(executable);
const unique = (values: Set<string>) => values.size === 1 ? [...values][0] : undefined;
export const uniFiModel = (text: string) => /^(?:U[67]|UAP|USW|US|UDM|UCG|UX|USG|UCK|UVC|UNVR|UDR|UCI)[A-Z0-9]*(?:-[A-Z0-9]+)*$/i.test(text) && text.length <= 60;

export function readMarkings(lines: string[], known?: string) {
  const models = new Set<string>();
  const serials = new Set<string>();
  for (const line of lines) {
    const model = /(?:^|\s)(?:M\/N|Model)(?:\s*[:#]\s*|\s+)(U[\w-]+)(?=\s|$)/i.exec(line)?.[1];
    if (model && uniFiModel(model)) models.add(model);
    const tag = readUbiquiti(line.replace(/^\*\d{4}[A-Z]{1,2}\s+/, ''));
    if (tag) serials.add(tag.serialNumber);
  }
  const serialNumber = known ?? unique(serials);
  const model = !serials.size || (serialNumber && serialNumber === unique(serials)) ? unique(models) : undefined;
  if (!serialNumber && !(model && lines.some((line) => /\b(?:Ubiquiti|UniFi)\b/i.test(line)))) return;
  return { vendor: 'Ubiquiti', ...(model && { model }), ...(serialNumber && { serialNumber }) };
}

function recognize(pixels: Buffer, width: number, height: number, word = false) {
  return new Promise<string>((resolve) => {
    const args = ['stdin', 'stdout', '--psm', ...(word ? ['7'] : ['11', 'tsv'])];
    const child = execFile(executable, args, {
      timeout: 4000, killSignal: 'SIGKILL', maxBuffer: 256_000, env: { OMP_THREAD_LIMIT: '1' },
    }, (error, stdout) => resolve(error ? '' : stdout.trim()));
    child.stdin!.on('error', () => child.kill()).end(Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`), pixels]));
  });
}

function contrast({ data, width, height }: Picture) {
  const stride = width + 1;
  const sums = new Uint32Array(stride * (height + 1));
  const pixels = Buffer.alloc(width * height);
  for (let y = 0; y < height; y++) {
    let sum = 0;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const gray = data[4 * i + 1]!;
      pixels[i] = gray;
      sum += gray;
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1]! + sum;
    }
  }
  for (let y = 0; y < height; y++) {
    const top = Math.max(0, y - 15) * stride;
    const bottom = Math.min(height, y + 16) * stride;
    for (let x = 0; x < width; x++) {
      const l = Math.max(0, x - 15);
      const r = Math.min(width, x + 16);
      const sum = sums[bottom + r]! - sums[top + r]! - sums[bottom + l]! + sums[top + l]!;
      const background = Math.round(sum * stride / ((r - l) * (bottom - top)));
      const i = y * width + x;
      pixels[i] = Math.max(0, Math.min(255, 255 + (pixels[i]! - background) * 6));
    }
  }
  return pixels;
}

export async function readPrint(picture: Picture, serial?: string) {
  if (!canReadPrint) return;
  const { width, height } = picture;
  const pixels = contrast(picture);
  const tsv = await recognize(pixels, width, height);
  const lines = new Map<string, string>();
  let retried = false;
  for (const line of tsv.split('\n')) {
    const columns = line.split('\t');
    if (columns[0] !== '5' || !columns[11]) continue;
    const key = columns.slice(1, 5).join(':');
    const before = lines.get(key);
    const label = /^(?:M\/N:|Model:|Ubiquiti)$/i.test(columns[11]) || uniFiModel(columns[11]);
    let word = Number(columns[10]) >= (label ? 55 : 65) ? columns[11] : '?';
    if (!serial && !retried && before && /^[\da-f]{9}$/i.test(before) && isUbiquitiMac(before) && word.length === 3 && !/^[\da-f]{3}$/i.test(word)) {
      retried = true;
      const x = Number(columns[6]) - 3;
      const y = Number(columns[7]) - 3;
      const w = Number(columns[8]) + 6;
      const h = Number(columns[9]) + 6;
      if (x >= 0 && y >= 0 && x + w <= width && y + h <= height) {
        const crop = Buffer.alloc(w * h);
        for (let j = 0; j < h; j++) pixels.copy(crop, j * w, (y + j) * width + x, (y + j) * width + x + w);
        const again = await recognize(crop, w, h, true);
        if (/^[\da-f]{3}$/i.test(again)) word = again;
      }
    }
    lines.set(key, before ? `${before} ${word}` : word);
  }
  return readMarkings([...lines.values()], serial);
}

export async function readDevice(photo: Buffer, serial?: string) {
  if (!canReadPrint) return;
  const image = await loadImage(photo).catch(() => undefined);
  if (!image || Math.min(image.width, image.height) < 64) return;
  const pen = createCanvas(image.width, image.height).getContext('2d');
  pen.drawImage(image, 0, 0);
  return readPrint(pen.getImageData(0, 0, image.width, image.height) as Picture, serial);
}
