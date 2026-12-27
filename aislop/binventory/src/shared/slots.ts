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

export const canSplit = (thing: Thing) => thing.type === 'bin' && thing.tier === null && !thing.slot;

export function splitPlan(contents: Thing[], split: Split | null) {
  const wanted = slotsOf(split).map(({ position }) => position);
  const slots = contents.filter((thing) => thing.slot);
  const loose = contents.filter((thing) => !thing.slot);
  const leaving = slots.filter((thing) => !wanted.includes(thing.slot!));
  const keeping = slots.filter((thing) => wanted.includes(thing.slot!));
  return { wanted, loose, leaving, keeping };
}
