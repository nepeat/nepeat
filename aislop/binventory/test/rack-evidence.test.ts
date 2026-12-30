import { expect, it } from 'vitest';
import { binColor, clearBorder, oldDesign } from '../src/client/rack-scan/evidence.js';
import type { Quad } from '../src/shared/rack-photo.js';

const box: Quad = [[0, 0], [1, 0], [1, 1], [0, 1]];
const qr: Quad = [[.25, .4], [.45, .4], [.45, .6], [.25, .6]];

function picture() {
  const data = new Uint8ClampedArray(200 * 200 * 4);
  const fill = (left: number, top: number, right: number, bottom: number, rgb: number[]) => {
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) data.set([...rgb, 255], (y * 200 + x) * 4);
  };
  return { width: 200, height: 200, data, fill };
}

it('requires the same saturated colour across the front rather than a small coloured object', () => {
  const pic = picture();
  pic.fill(0, 0, 200, 200, [173, 181, 167]);
  pic.fill(0, 0, 80, 80, [0, 10, 220]);
  expect(binColor(pic, box)).toBeUndefined();
  pic.fill(80, 0, 200, 200, [0, 10, 220]);
  expect(binColor(pic, box)).toBe('blue');
  pic.fill(0, 0, 200, 200, [240, 190, 15]);
  expect(binColor(pic, box)).toBe('yellow');
});

it('recognizes a plain left code beside print, but not a modern heading or a blank patch', () => {
  const pic = picture();
  pic.fill(40, 67, 174, 134, [250, 250, 250]);
  expect(clearBorder(pic, qr)).toBe(true);
  expect(oldDesign(pic, qr)).toBe(false);
  pic.fill(65, 61, 77, 88, [21, 31, 11]);
  expect(clearBorder(pic, qr)).toBe(false);
  pic.fill(65, 61, 77, 88, [250, 250, 250]);
  pic.fill(103, 95, 150, 103, [0, 0, 0]);
  expect(oldDesign(pic, qr)).toBe(true);
  pic.fill(42, 68, 98, 76, [0, 0, 0]);
  expect(oldDesign(pic, qr)).toBe(false);
});
