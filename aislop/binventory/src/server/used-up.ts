import { isUsedUp, type EventDetail, type Thing } from '../shared/types.js';

/**
 * SQL for whether there is any of it left. Something that is used up keeps its parent, because that says where it was
 * last, where it goes back to and what an undo compares. So whatever lists or counts what is in a place asks this too.
 */
export const hasSome = (thing: string) => `(COALESCE(${thing}.quantity, 1) > 0 AND COALESCE(${thing}.level, '') <> 'out')`;

/** What the history keeps when the last of something goes. */
export const usedUpBy = (before: Thing): Pick<EventDetail, 'used'> => {
  if (isUsedUp(before)) return {};
  const { quantity, estimate, level, lots, sighting } = before;
  return { used: { quantity, level, sighting, ...(estimate && { estimate }), ...(lots && { lots }) } };
};
