import { matchesFileType, WRONG_FILE_TYPE } from '../shared/file-types.js';
import { fail } from './context.js';
import { ExiflessError, MAX_IMAGE_PARTS, stripBytes } from './exifless/index.js';
import type { StoredFile } from './storage.js';

const GIF_IMAGE = 0x2c;
const GIF_EXTENSION = 0x21;
const GIF_END = 0x3b;
const GIF_CONTROL = 0xf9;
const GIF_APPLICATION = 0xff;
const animationAndColor = new Set(['NETSCAPE2.0', 'ANIMEXTS1.0', 'ICCRGBG1012']);

function stripGif(bytes: Buffer) {
  const paletteSize = (flags: number) => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
  let at = 13 + paletteSize(bytes[10]!);
  let kept = at;
  let remaining = MAX_IMAGE_PARTS;
  while (at < bytes.length && remaining-- > 0) {
    const start = at;
    const marker = bytes[at++];
    if (marker === GIF_END) {
      bytes[kept] = marker;
      return bytes.subarray(0, kept + 1);
    }
    let keep = true;
    if (marker === GIF_IMAGE) {
      at += 10 + paletteSize(bytes[at + 8]!);
    } else if (marker === GIF_EXTENSION) {
      const extension = bytes[at++];
      keep = extension === GIF_CONTROL || (extension === GIF_APPLICATION && animationAndColor.has(bytes.toString('latin1', at + 1, at + 12)));
    } else break;
    while (bytes[at]) at += 1 + bytes[at]!;
    at++;
    if (keep) kept += bytes.copy(bytes, kept, start, at);
  }
  throw fail(415, 'This GIF could not be read.');
}

function clean(bytes: Buffer, type: string) {
  if (!matchesFileType(type, bytes)) throw fail(415, WRONG_FILE_TYPE);
  if (type === 'application/pdf') return bytes;
  if (type === 'image/gif') return stripGif(bytes);
  try {
    return stripBytes(bytes);
  } catch (error) {
    if (error instanceof ExiflessError) throw fail(415, 'This photo could not be read. Choose another photo.');
    throw error;
  }
}

export async function prepareAttachment({ body, size, contentType }: StoredFile & { contentType: string }): Promise<StoredFile> {
  const input = Buffer.allocUnsafe(size);
  let received = 0;
  for await (const chunk of body) {
    if (received + chunk.length > size) throw fail(400, 'The file is larger than expected.');
    input.set(chunk, received);
    received += chunk.length;
  }
  if (received !== size) throw new Error(`expected ${size} bytes, received ${received}`);
  const bytes = clean(input, contentType);
  return {
    size: bytes.length,
    body: new ReadableStream({
      start(stream) {
        stream.enqueue(bytes);
        stream.close();
      },
    }),
  };
}
