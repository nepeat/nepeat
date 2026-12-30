import type { Picture } from './types.js';

export const IMAGE_ENDPOINT = 2;
export const VIDEO_ENDPOINT = 3;

const HEADER = 32;
const LIMIT = 16 * 1024 * 1024;

export function pictureFormat(data: Uint8Array): Picture['format'] {
  if (data[0] === 0xff && data[1] === 0xd8) return 'jpeg';
  if (data[0] === 0x42 && data[1] === 0x4d) return 'bmp';
  if (data[0] === 0x49 && data[1] === 0x49 || data[0] === 0x4d && data[1] === 0x4d) return 'tiff';
  return 'unknown';
}

/** Cuts the bulk stream into pictures: 32 bytes of header that begin with the length (little-endian), then the picture. */
export class PictureStream {
  private header: number[] = [];
  private body?: Uint8Array;
  private filled = 0;

  push(chunk: Uint8Array): { header: Uint8Array; data: Uint8Array }[] {
    const pictures: { header: Uint8Array; data: Uint8Array }[] = [];
    let at = 0;
    while (at < chunk.length) {
      if (!this.body) {
        while (this.header.length < HEADER && at < chunk.length) this.header.push(chunk[at++]!);
        if (this.header.length < HEADER) break;
        const [a, b, c, d] = this.header as [number, number, number, number];
        const length = a + b * 0x100 + c * 0x10000 + d * 0x1000000;
        if (length < 1 || length > LIMIT) {
          this.header = [];
          throw new Error(`A picture of ${length} bytes is not possible`);
        }
        this.body = new Uint8Array(length);
        this.filled = 0;
      }
      const part = chunk.subarray(at, at + this.body.length - this.filled);
      this.body.set(part, this.filled);
      this.filled += part.length;
      at += part.length;
      if (this.filled === this.body.length) {
        pictures.push({ header: Uint8Array.from(this.header), data: this.body });
        this.header = [];
        this.body = undefined;
      }
    }
    return pictures;
  }
}
