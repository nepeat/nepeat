import type { Sighting, Thing } from './types.js';
import { isPlaceType, isUsedUp, sightingOf } from './types.js';

export interface Difference {
  confirmed: Thing[];
  found: Thing[];
  missed: Thing[];
}

export const reviewedCount = ({ confirmed, found, missed }: Difference) =>
  Object.fromEntries(
    [...confirmed, ...found, ...missed].map(({ id, parent, state, sighting, lastSeenAt }) => [
      id, { parent, state, sighting, lastSeenAt },
    ] as const),
  );

const isRecordedIn = (thing: Thing, place: string) =>
  !thing.loan && !isUsedUp(thing) && thing.parent === place && thing.sighting !== 'lost' && (thing.state === 'stored' || thing.state === 'for_sale');

export const isExpectedIn = (thing: Thing, place: string) =>
  isRecordedIn(thing, place) && thing.portable && thing.type !== 'location';

export const nextSighting = (sighting: Sighting): Sighting => sightingOf(sighting === 'seen' ? 1 : 2);

export function difference(
  things: readonly Thing[],
  seen: ReadonlySet<string>,
  place: string,
  startedAt: number,
): Difference {
  const result: Difference = { confirmed: [], found: [], missed: [] };
  for (const thing of things) {
    if (seen.has(thing.id)) (isRecordedIn(thing, place) ? result.confirmed : result.found).push(thing);
    else if (isExpectedIn(thing, place) && thing.lastSeenAt < startedAt) result.missed.push(thing);
  }
  return result;
}

type Countable = Pick<Thing, 'type' | 'countableCount' | 'lastCountedAt' | 'createdAt' | 'loan'>;

export function countQueue<T extends Countable>(places: readonly T[]): T[] {
  return places
    .filter((place) => !place.loan && isPlaceType(place.type) && place.countableCount > 0)
    .sort((a, b) => (a.lastCountedAt ?? 0) - (b.lastCountedAt ?? 0) || a.createdAt - b.createdAt);
}
