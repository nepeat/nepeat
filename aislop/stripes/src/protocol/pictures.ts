import { join } from './bytes.js';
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

const lengthAt = (bytes: ArrayLike<number>) => bytes[0]! + bytes[1]! * 0x100 + bytes[2]! * 0x10000 + bytes[3]! * 0x1000000;
const possible = (length: number) => length >= 1 && length <= LIMIT;
const startsPicture = (bytes: Uint8Array) => bytes.length >= HEADER + 2 && possible(lengthAt(bytes)) && pictureFormat(bytes.subarray(HEADER)) !== 'unknown';

/** Cuts the bulk stream into pictures: 32 bytes of header that begin with the length (little-endian), then the picture. */
export class PictureStream {
  private header: number[] = [];
  private body?: Uint8Array;
  private filled = 0;
  /** Set while looking for the next header: the end of what was searched, as a header can lie across two transfers. */
  private rest?: Uint8Array;

  constructor(private readonly broken: (error: Error) => void = () => {}) {}

  /** How much of the picture being received has come, while one is. */
  get progress(): { got: number; of: number } | undefined {
    return this.body ? { got: this.filled, of: this.body.length } : undefined;
  }

  push(chunk: Uint8Array): { header: Uint8Array; data: Uint8Array }[] {
    // A transfer that begins like a picture is one: what was still filling has lost its end.
    if (this.body && startsPicture(chunk)) {
      this.broken(new Error('A picture ended early'));
      this.header = [];
      this.body = undefined;
    }
    if (this.rest) {
      const bytes = join([this.rest, chunk]);
      let from = 0;
      while (from + HEADER + 2 <= bytes.length && !startsPicture(bytes.subarray(from))) from++;
      if (from + HEADER + 2 > bytes.length) {
        this.rest = bytes.slice(from);
        return [];
      }
      this.rest = undefined;
      chunk = bytes.subarray(from);
    }
    const pictures: { header: Uint8Array; data: Uint8Array }[] = [];
    let at = 0;
    while (at < chunk.length) {
      if (!this.body) {
        while (this.header.length < HEADER && at < chunk.length) this.header.push(chunk[at++]!);
        if (this.header.length < HEADER) break;
        const length = lengthAt(this.header);
        if (!possible(length)) {
          this.broken(new Error(`A picture of ${length} bytes is not possible`));
          const behind = join([Uint8Array.from(this.header.slice(1)), chunk.subarray(at)]);
          this.header = [];
          this.rest = new Uint8Array();
          return [...pictures, ...this.push(behind)];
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
