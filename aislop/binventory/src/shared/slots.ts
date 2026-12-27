import type { Thing } from './types.js';

export interface Split {
  axis: 'across' | 'deep';
  cuts: number[];
  steps?: 7;
}

export function slotsOf(split: Split | null | undefined) {
  if (!split) return [];
  const { axis, cuts } = split;
  const [start, end] = axis === 'across' ? ['Left', 'Right'] as const : ['Front', 'Back'] as const;
  const middle = cuts.length === 2 ? ['Middle']
    : cuts.length === 3 && axis === 'across' ? ['Inner left', 'Inner right']
    : Array.from({ length: cuts.length - 1 }, (_, index) => String(index + 2));
  const positions = [start, ...middle, end];
  return positions.map((position, index) => ({
    position,
    span: (cuts[index] ?? split.steps ?? 6) - (cuts[index - 1] ?? 0),
  }));
}

export const slotOrder = (slot?: string) => {
  if (!slot) return 8;
  if (slot === 'Left' || slot === 'Front') return 1;
  if (slot === 'Right' || slot === 'Back') return 7;
  if (slot === 'Middle' || slot === 'Inner left') return 2;
  return slot === 'Inner right' ? 3 : Number(slot);
};

/** Where each slot begins and ends. Both kinds of steps fit into the same small ones, so the numbers stay whole. */
function placesOf(split: Split) {
  const size = 42 / (split.steps ?? 6);
  let end = 0;
  return slotsOf(split).map(({ position, span }) => ({ position, start: end, end: (end += span * size) }));
}

const isNumbered = ({ position }: { position: string }) => /^\d$/.test(position);

/**
 * What the slots that stay are called afterwards. A number only counts from the front, so it changes when a divider before
 * the slot comes or goes, and the slot keeps the number that is now where it is.
 */
function positionsAfter(before: Split | null | undefined, after: Split | null) {
  const [from, to] = [before, after].map((split) => (split ? placesOf(split) : []));
  const next = new Map(to!.filter((place) => !isNumbered(place)).map(({ position }) => [position, position]));
  const free = to!.filter(isNumbered);
  for (const { position, start, end } of from!.filter(isNumbered)) {
    const shared = free.map((place) => Math.min(end, place.end) - Math.max(start, place.start));
    const most = Math.max(...shared);
    if (most <= 0) continue;
    next.set(position, free.splice(0, shared.indexOf(most) + 1).at(-1)!.position);
  }
  return next;
}

export function splitPlan({ split: before }: Pick<Thing, 'split'>, contents: Thing[], split: Split | null) {
  const wanted = slotsOf(split).map(({ position }) => position);
  const next = positionsAfter(before, split);
  const slots = contents.filter((thing) => thing.slot);
  const loose = contents.filter((thing) => !thing.slot);
  const leaving = slots.filter((thing) => !next.has(thing.slot!));
  const keeping = slots.flatMap((slot) => next.has(slot.slot!) ? [{ slot, position: next.get(slot.slot!)! }] : []);
  return { wanted, loose, leaving, keeping };
}
