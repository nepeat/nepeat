import { expect, it } from 'vitest';
import { prepareAttachment } from '../src/server/attachments.js';
import { MAX_IMAGE_PARTS, stripBytes } from '../src/server/exifless/index.js';
import { readScan, readWebP } from '../src/server/glb.js';
import { stripJpeg } from '../src/server/jpeg.js';
import { JPEG } from './photos.js';
import { glb, webp } from './scan3d.js';

const repeat = (section: Buffer) => Buffer.alloc(section.length * (MAX_IMAGE_PARTS + 1), section);

it('limits sections for attachments, labels and receipts', () => {
  const notes = repeat(Buffer.from([0xff, 0xfe, 0, 2]));
  const jpeg = Buffer.concat([JPEG.subarray(0, 2), notes, JPEG.subarray(2)]);
  expect(stripJpeg(jpeg)).toBeNull();
  expect(() => stripBytes(jpeg)).toThrow(/too many picture sections/);
});

it('limits the number of PNG and WebP sections', () => {
  const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), repeat(Buffer.alloc(12))]);
  const riff = Buffer.concat([Buffer.from('RIFF    WEBP'), repeat(Buffer.from('VP8 \0\0\0\0'))]);
  riff.writeUInt32LE(riff.length - 8, 4);
  expect(() => stripBytes(png)).toThrow(/too many picture sections/);
  expect(() => stripBytes(riff)).toThrow(/too many picture sections/);
});

it('stops reading a GIF with too many extensions', async () => {
  const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(7), repeat(Buffer.from([0x21, 0xfe, 0])), Buffer.from([0x3b])]);
  const body = new Blob([gif]).stream();
  await expect(prepareAttachment({ body, size: gif.length, contentType: 'image/gif' })).rejects.toMatchObject({ status: 415 });
});

it('keeps scan tables and still picture sections small', () => {
  const scan = glb({ edit: (json) => { json.nodes = Array(1001).fill({ mesh: 0 }); } });
  expect(() => readScan(scan)).toThrow(/nodes/);
  const picture = webp();
  const parts = Buffer.alloc(8 * 17, Buffer.from('ICCP\0\0\0\0'));
  const still = Buffer.concat([picture.subarray(0, 12), parts, picture.subarray(12)]);
  still.writeUInt32LE(still.length - 8, 4);
  expect(() => readWebP(still)).toThrow(/WebP/);
});
