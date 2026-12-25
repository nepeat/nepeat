import { describe, expect, it } from 'vitest';
import { stripJpeg } from '../src/server/jpeg.js';
import { JPEG, PROGRESSIVE_JPEG, SECRETS, withMetadata, withSize } from './photos.js';

describe.each([
  ['baseline', JPEG],
  ['progressive', PROGRESSIVE_JPEG],
])('a %s photo', (_, jpeg) => {
  it('keeps the picture and drops everything else', () => {
    const stripped = stripJpeg(withMetadata(jpeg))!;
    expect(stripped).toMatchObject({ width: 24, height: 16 });
    for (const secret of SECRETS) expect(stripped.bytes.includes(secret)).toBe(false);
    expect(stripped.bytes.includes('JFIF')).toBe(false);
    expect(stripped.bytes).toEqual(stripJpeg(jpeg)!.bytes);
    expect(stripped.bytes.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
  });

  it('is refused when it is cut short anywhere', () => {
    for (let length = 0; length < jpeg.length; length += 1) expect(stripJpeg(jpeg.slice(0, length))).toBeNull();
  });
});

it('reads the size from the picture itself', () => {
  expect(stripJpeg(withSize(JPEG, 4000, 3000))).toMatchObject({ width: 4000, height: 3000 });
});

it.each(['', 'not a photo', '\x89PNG\r\n\x1a\n', 'GIF89a', '\xff\xd8\xff\xd9', '\xff\xd8\xff\xe1\x00\x00', '\xff\xd8\xff\xff\xff\xff'])(
  'refuses %j',
  (content) => {
    expect(stripJpeg(Buffer.from(content, 'latin1'))).toBeNull();
  },
);
