import { MAX_IMAGE_PARTS } from './exifless/index.js';

const START = 0xd8;
const END = 0xd9;
const SCAN = 0xda;
const COMMENT = 0xfe;

const isFrame = (marker: number) => marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
const isApplicationData = (marker: number) => marker >= 0xe0 && marker <= 0xef;
const isInsideScan = (next: number | undefined) => next === 0x00 || (next !== undefined && next >= 0xd0 && next <= 0xd7);

export interface Jpeg {
  bytes: Buffer;
  width: number;
  height: number;
}

/** Copies only what is needed to draw the picture, so no location, camera details, thumbnail or trailing data is kept. */
export function stripJpeg(source: Uint8Array): Jpeg | null {
  const input = Buffer.from(source.buffer, source.byteOffset, source.byteLength);
  if (input[0] !== 0xff || input[1] !== START) return null;
  const parts = [input.subarray(0, 2)];
  let size: { width: number; height: number } | undefined;
  let at = 2;
  let remaining = MAX_IMAGE_PARTS;

  while (at + 4 <= input.length || input[at + 1] === END) {
    if (input[at] !== 0xff) return null;
    const marker = input[at + 1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (--remaining < 0) return null;
    if (marker === END) {
      parts.push(input.subarray(at, at + 2));
      return size ? { bytes: Buffer.concat(parts), ...size } : null;
    }

    let end = at + 2 + input.readUInt16BE(at + 2);
    if (end < at + 4 || end > input.length) return null;
    if (isFrame(marker)) {
      if (end < at + 9) return null;
      size = { height: input.readUInt16BE(at + 5), width: input.readUInt16BE(at + 7) };
    }
    if (marker === SCAN) {
      while (end < input.length && (input[end] !== 0xff || isInsideScan(input[end + 1]))) end += 1;
    }
    if (!isApplicationData(marker) && marker !== COMMENT) parts.push(input.subarray(at, end));
    at = end;
  }
  return null;
}
