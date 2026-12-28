import { labelKey } from '../../shared/codes.js';
import type { Point, Sighting } from './types.js';

const HOLD = 300;
const LOST_AFTER = 500;
const OUT_OF_VIEW_AFTER = 2000;
/** These correct their own errors. Other codes must read the same in two frames. */
const SELF_CHECKING = ['QRCode', 'DataMatrix', 'Aztec'];

function distanceToEdge([x, y]: Point, [ax, ay]: Point, [bx, by]: Point): number {
  const [dx, dy] = [bx - ax, by - ay];
  const along = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1);
  const nearest = Math.min(1, Math.max(0, along));
  return Math.hypot(x - ax - dx * nearest, y - ay - dy * nearest);
}

function isInside([x, y]: Point, outline: Point[]): boolean {
  let inside = false;
  for (const [at, [ax, ay]] of outline.entries()) {
    const [bx, by] = outline[(at + 1) % outline.length]!;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

function distanceTo(centre: Point, outline: Point[]): number {
  if (isInside(centre, outline)) return 0;
  return Math.min(...outline.map((corner, at) => distanceToEdge(centre, corner, outline[(at + 1) % outline.length]!)));
}

function distanceToMiddle([x, y]: Point, outline: Point[]): number {
  const middle = (axis: 0 | 1) => outline.reduce((sum, point) => sum + point[axis], 0) / outline.length;
  return Math.hypot(middle(0) - x, middle(1) - y);
}

/** The code under the centre of the picture, or else the one whose edge is nearest to it. */
export function nearestCentre(sightings: Sighting[], width: number, height: number): Sighting | undefined {
  const centre: Point = [width / 2, height / 2];
  const ranked = sightings.map((sighting) => ({
    sighting,
    edge: distanceTo(centre, sighting.outline),
    middle: distanceToMiddle(centre, sighting.outline),
  }));
  return ranked.sort((a, b) => a.edge - b.edge || a.middle - b.middle)[0]?.sighting;
}

export interface Choice {
  picked: Sighting | undefined;
  /** True once for each time a code is brought into view. */
  isNew: boolean;
}

/**
 * Chooses one code from each frame. A code under the centre is taken at once. A
 * code beside the centre has to stay the nearest for a moment, so that a code
 * in the centre that takes longer to read is not passed over. All codes of one
 * label count as the same one.
 */
export function createChooser() {
  const taken = new Map<string, number>();
  let candidate: { key: string; since: number; at: number; frames: number } | undefined;

  return (sightings: Sighting[], width: number, height: number, now: number): Choice => {
    for (const [code, at] of taken) if (now - at > OUT_OF_VIEW_AFTER) taken.delete(code);
    for (const { code } of sightings) {
      const key = labelKey(code);
      if (taken.has(key)) taken.set(key, now);
    }

    const picked = nearestCentre(sightings, width, height);
    if (!picked) return { picked, isNew: false };
    const { format, outline } = picked;
    const key = labelKey(picked.code);
    if (candidate?.key !== key || now - candidate.at > LOST_AFTER)
      candidate = { key, since: now, at: now, frames: 0 };
    candidate.at = now;
    candidate.frames++;

    const isCertain = SELF_CHECKING.includes(format) || candidate.frames >= 2;
    const isAimedAt = isInside([width / 2, height / 2], outline) || now - candidate.since >= HOLD;
    if (taken.has(key) || !isCertain || !isAimedAt) return { picked, isNew: false };
    taken.set(key, now);
    return { picked, isNew: true };
  };
}
