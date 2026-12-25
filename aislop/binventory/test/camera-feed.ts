import { writeFileSync } from 'node:fs';
import type { Picture } from '../src/client/scanning/types.js';

const FRAMES_PER_SECOND = 10;

/** Writes pictures as a video that Chromium can use in place of a camera. */
export function writeFeed(path: string, scenes: { picture: Picture; seconds: number }[]): void {
  const { width, height } = scenes[0]!.picture;
  const parts = [Buffer.from(`YUV4MPEG2 W${width} H${height} F${FRAMES_PER_SECOND}:1 Ip A1:1 C420jpeg\n`)];
  for (const { picture, seconds } of scenes) {
    const light = Buffer.alloc(width * height);
    for (let at = 0; at < light.length; at++) light[at] = picture.data[at * 4]!;
    const frame = [Buffer.from('FRAME\n'), light, Buffer.alloc((width * height) / 2, 128)];
    for (let count = 0; count < seconds * FRAMES_PER_SECOND; count++) parts.push(...frame);
  }
  writeFileSync(path, Buffer.concat(parts));
}

/** Writes a picture as a BMP file, which needs no compression. */
export function toBmp({ data, width, height }: Picture): Buffer {
  const HEADER = 54;
  const file = Buffer.alloc(HEADER + width * height * 4);
  file.write('BM');
  file.writeUInt32LE(file.length, 2);
  file.writeUInt32LE(HEADER, 10);
  file.writeUInt32LE(40, 14);
  file.writeInt32LE(width, 18);
  file.writeInt32LE(-height, 22);
  file.writeUInt16LE(1, 26);
  file.writeUInt16LE(32, 28);
  file.set(data, HEADER);
  return file;
}
