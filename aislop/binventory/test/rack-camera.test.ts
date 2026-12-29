import { expect, it } from 'vitest';
import { trackRack } from '../src/client/rack-scan/track.js';
import type { Sighting } from '../src/client/scanning/types.js';
import type { Quad } from '../src/shared/rack-photo.js';
import type { RackView } from '../src/shared/types.js';

const square = (x: number, y: number, side: number): Quad =>
  [[x, y], [x + side, y], [x + side, y + side], [x, y + side]];
const marker = (code: string, x: number, y: number): Sighting =>
  ({ code, raw: `https://gear.example/${code}`, format: 'QRCode', outline: square(x, y, 50) });
const rack = {
  photos: [{ photo: 'main', anchors: [{ id: 'n4wq6a', label: square(.1, .5, .05) }] }],
  levels: [{ things: [
    { id: 'p3xr7e', spot: { id: 'p3xr7e', photo: 'main', label: square(.4, .2, .05), box: square(.3, .1, .3) } },
    { id: 'q4dm2p', spot: { id: 'q4dm2p', photo: 'main', code: 'BIN-030', label: square(.7, .2, .05), box: square(.6, .1, .3) } },
  ] }],
} as RackView;

it('uses one level label as an anchor, smooths jitter and releases the projection after a gap', () => {
  const track = trackRack(rack, 'gear.example');
  const first = track([marker('loc-n4wq6a', 200, 600)], 1000, 1000, 100);
  expect(first.boxes).toHaveLength(2);
  expect(first.boxes[0]!.box[0][0]).toBeCloseTo(.4);
  const next = track([marker('loc-n4wq6a', 220, 600)], 1000, 1000, 220);
  const x = next.boxes[0]!.box[0][0];
  expect(x).toBeGreaterThan(.4);
  expect(x).toBeLessThan(.42);
  expect(track([], 1000, 1000, 530).boxes).toHaveLength(2);
  expect(track([marker('bin-j7tq4g', 200, 500)], 1000, 1000, 1100).boxes).toEqual([]);
});

it('also matches the old printed code, but not an arbitrary product barcode', () => {
  const track = trackRack(rack, 'gear.example');
  expect(track([{ ...marker('bin-p3xr7e', 400, 200), format: 'Code128' }], 1000, 1000, 0).boxes).toEqual([]);
  const view = track([marker('BIN-030', 700, 200)], 1000, 1000, 100);
  expect(view.seen.has('q4dm2p')).toBe(true);
  expect(view.boxes[1]!.box[2][0]).toBeCloseTo(.9);
});
