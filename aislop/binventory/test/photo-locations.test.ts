import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { ExiflessError, stripBytes } from '../src/server/exifless/index.js';
import { HEIC } from './photos.js';

it('keeps the cleaned rotated photo and its movie box byte for byte', () => {
  const movie = Buffer.from('\x00\x00\x00\x0cmoovabcd');
  const cleaned = stripBytes(Buffer.concat([HEIC, movie]));
  expect(createHash('sha256').update(cleaned).digest('hex')).toBe('42af2d276083fb8b13ef964fb7bcb57fa8895bfc2ed36c2ac43dee95f0b7489d');
});

it.each(['short list', 'extra pieces', 'overlapping metadata', 'excess data'])('refuses a photo with %s promptly', (problem) => {
  const photo = Buffer.from(HEIC);
  const list = photo.indexOf('iloc') - 4;
  const first = list + 16;
  const exif = first + 18;
  const xmp = exif + 18;
  if (problem === 'short list') photo.writeUInt16BE(4, list + 14);
  if (problem === 'extra pieces') photo.writeUInt16BE(4097, first + 8);
  if (problem === 'overlapping metadata') photo.writeUInt32BE(photo.readUInt32BE(exif + 10) + 1, xmp + 10);
  if (problem === 'excess data') {
    photo.writeUInt32BE(0, xmp + 10);
    photo.writeUInt32BE(photo.length, xmp + 14);
  }
  const error = problem === 'short list' ? /incomplete item locations/ : problem === 'extra pieces' ? /invalid item pieces/ : ExiflessError;
  expect(() => stripBytes(photo)).toThrow(error);
}, 500);

it('shares the item count across photo directories', () => {
  const photo = Buffer.from(HEIC);
  const list = photo.indexOf('iloc') - 4;
  const entry = photo.subarray(list + 16, list + 34);
  const more = Buffer.concat(Array<Buffer>(1022).fill(entry));
  const meta = photo.indexOf('meta') - 4;
  photo.writeUInt32BE(photo.readUInt32BE(meta) + more.length, meta);
  photo.writeUInt32BE(photo.readUInt32BE(list) + more.length, list);
  photo.writeUInt16BE(1025, list + 14);
  const directory = Buffer.concat([photo.subarray(meta, list + 16), more, photo.subarray(list + 16, photo.indexOf('mdat') - 4)]);
  const input = Buffer.concat([photo.subarray(0, meta), directory, directory]);
  expect(() => stripBytes(input)).toThrow(/too many item locations|invalid item pieces/);
}, 500);
