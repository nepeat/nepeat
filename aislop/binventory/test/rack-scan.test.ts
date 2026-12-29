import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { encode } from 'uqr';
import { describe, expect, it } from 'vitest';
import { prepareZXingModule } from 'zxing-wasm/reader';
import { arrange } from '../src/client/rack-scan/arrange.js';
import { homography } from '../src/client/rack-scan/homography.js';
import { readTiles } from '../src/client/rack-scan/read.js';
import type { Point, Quad, Spot } from '../src/shared/rack-photo.js';

const square = (x: number, y: number, r = .01): Quad => [
  [x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r],
];
const bin = (id: string, x: number, y: number, level: string | null = null) => ({ id, label: square(x, y), level });
const rack = { width: 1800, height: 2400, levels: [{ id: 'top' }, { id: 'mid' }, { id: 'low' }], previous: [] };

describe('a rack seen from the side', () => {
  const camera = ([x, y]: Point): Point => {
    const d = 1 - .6 * (x - .5) - .2 * (y - .5);
    return [.5 + (x - .5 - .12 * (y - .5)) / d, .5 + (y - .5 + .25 * (x - .5)) / d];
  };

  it('straightens converging rows before sorting or measuring the boxes', () => {
    const bins = [.29, .49, .69].flatMap((y, i) => [.22, .46, .7].map((x, j) => ({
      id: `${i}-${j}`, level: null, label: square(x, y).map(camera) as Quad,
    })));
    const spots = arrange({ ...rack, bins: [...bins].reverse() });
    expect(spots.map(s => s.id)).toEqual(bins.map(b => b.id));
    expect(spots.map(s => s.level)).toEqual(['top', 'top', 'top', 'mid', 'mid', 'mid', 'low', 'low', 'low']);
    for (const [index, spot] of spots.entries()) {
      expect(spot.left + spot.width / 2).toBeCloseTo((index % 3 + .5) / 3, 2);
      expect(spot.box.flat().every(n => n >= 0 && n <= 1)).toBe(true);
    }
    expect(spots[0]!.box[1][1]).toBeGreaterThan(spots[0]!.box[0][1]);
  });

  it('uses level labels even if a row is missing or a bin changed levels', () => {
    const levels = rack.levels.map((l, i) => ({ ...l, label: square(.05, .25 + i * .3) }));
    const bins = [bin('one', .4, .2, 'mid'), bin('two', .4, .8)];
    expect(arrange({ ...rack, levels, bins }).map(s => s.level)).toEqual(['top', 'low']);
  });

  it('keeps three levels in order with only the middle beam labelled, without proposing any moves', () => {
    const levels = [{ id: 'top' }, { id: 'mid', label: square(.15, .62) }, { id: 'low' }];
    const bins = levels.flatMap(({ id }, i) => [.25, .7].map((x, n) => bin(`${id}-${n}`, x, .2 + i * .3, id)));
    const places = arrange({ ...rack, levels, bins });
    expect(places.map(p => p.level)).toEqual(bins.map(b => b.level));
    const unplaced = bins.map(b => ({ ...b, level: null }));
    expect(arrange({ ...rack, levels, bins: unplaced }).map(p => p.level)).toEqual(bins.map(b => b.level));
  });

  it('keeps a single stack on its known level if one label gives no distance between levels', () => {
    const levels = [{ id: 'top', label: square(.05, .25) }, { id: 'mid' }, { id: 'low' }];
    const bins = [.4, .55, .7].map((y, i) => bin(String(i), .35, y, 'mid'));
    expect(arrange({ ...rack, levels, bins }).map(p => p.level)).toEqual(['mid', 'mid', 'mid']);
  });

  it('counts up from the chosen level in an unmarked partial view, leaving stacks together', () => {
    const bins = [bin('a', .2, .15), bin('b', .5, .15), bin('c', .4, .56), bin('d', .4, .71)];
    const places = arrange({ ...rack, bins, fromBottom: true });
    expect(places.map(b => b.level)).toEqual(['mid', 'mid', 'low', 'low']);
  });

  it('uses previous sightings to line up a close-up without adding unseen bins', () => {
    const previous: Spot[] = ['a', 'b', 'c'].map((id, i) => ({
      id, level: 'low', left: .2 * i, width: .2, at: 20, photo: 'earlier', box: square(.1 + i * .2, .8, .1),
    }));
    const bins = [bin('c', .5, .5), bin('new', .8, .5), bin('b', .2, .5)];
    const spots = arrange({ ...rack, previous, bins });
    expect(spots.map(s => s.id)).toEqual(['b', 'c', 'new']);
    expect(spots.map(s => s.level)).toEqual(['low', 'low', 'low']);
    for (const [i, s] of spots.entries()) expect(s.left + s.width / 2).toBeCloseTo(.3 + i * .2);
  });

  it('keeps a single known level, clamps the corners and does not invent missing levels', () => {
    const bins = [bin('x', .02, .98, 'mid')];
    const [spot] = arrange({ ...rack, bins });
    expect(spot?.level).toBe('mid');
    expect(spot?.box[3]).toEqual([0, 1]);
    expect(arrange({ ...rack, bins: [] })).toEqual([]);
    expect(arrange({ ...rack, bins, levels: [] })).toEqual([]);
  });

  it('does not collapse a newly visible neighbour when the old estimate ends at the rack edge', () => {
    const previous = [{ id: 'a', level: 'top', box: square(.7, .2), photo: 'before', at: 10, left: .6, width: .4 }];
    const bins = [bin('a', .2, .2), bin('b', .5, .2), bin('c', .8, .2)];
    const result = arrange({ ...rack, previous, bins });
    expect(result.every(s => s.width > 0 && s.left >= 0 && s.left + s.width <= 1)).toBe(true);
    expect(result[2]!.left).toBeGreaterThan(result[1]!.left);
  });

  it('maps an overlay between views using four or more correspondences', () => {
    const points = [...square(.5, .5, .25), [.25, .4] as const];
    for (const input of [points, points.slice(0, 4)]) {
      const map = homography(input, input.map(camera))!;
      const heldOut: Point = [.63, .47];
      expect(map(heldOut)[0]).toBeCloseTo(camera(heldOut)[0], 8);
      expect(map(heldOut)[1]).toBeCloseTo(camera(heldOut)[1], 8);
    }
    const line: Point[] = [[0, 0], [1, 1], [2, 2], [3, 3]];
    expect(homography(line, line)).toBeNull();
    expect(homography(points.slice(0, 4), line)).toBeNull();
    expect(homography([], [])).toBeNull();
    expect(homography(line, points)).toBeNull();
  });
});

it('reads only label QRs, once per code, in full-photo coordinates across a tile boundary', async () => {
  const wasm = createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm');
  await prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(readFileSync(wasm)).buffer }, fireImmediately: true });
  const labels = [
    { x: 150, text: 'https://shop.example.org/product' },
    { x: 1800, text: 'HTTPS://BINS.EXAMPLE.ORG/BIN-K7F3QX' },
    { x: 2220, text: 'LOC-X2FH5S' },
  ];
  const progress: number[] = [];
  const result = await readTiles(2400, 256, 'bins.example.org', (left, top, width, height) => {
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    for (const { x, text } of labels) {
      const { data: cells, size } = encode(text, { ecc: 'M', border: 4 });
      for (let j = 0; j < size * 4; j++) for (let i = 0; i < size * 4; i++) {
        const u = x - size * 2 + i - left, v = 128 - size * 2 + j - top;
        if (u < 0 || u >= width || !cells[Math.floor(j / 4)]![Math.floor(i / 4)]) continue;
        const k = 4 * (v * width + u);
        data.fill(0, k, k + 3);
      }
    }
    return { data, width, height };
  }, p => progress.push(p));
  expect(progress).toEqual([.5, 1]);
  expect(result.codes.map(c => c.code)).toEqual(['bin-k7f3qx', 'loc-x2fh5s']);
  const [a, b, c, d] = result.codes[0]!.label;
  expect((a[0] + c[0]) / 2).toBeCloseTo(.75, 2);
  expect((a[1] + c[1]) / 2).toBeCloseTo(.5, 2);
  expect(a[0]).toBeLessThan(b[0]);
  expect(a[1]).toBeLessThan(d[1]);
});
