import { isPlaceType, isShelf, isTier, type PathNode, type Thing } from './types.js';

export interface TreeNode extends PathNode {
  parent: string | null;
}

export function pathTo(places: ReadonlyMap<string, TreeNode>, parent: string | null): PathNode[] {
  const path: PathNode[] = [];
  const visited = new Set<string>();
  let current = parent;
  while (current !== null && !visited.has(current)) {
    visited.add(current);
    const place = places.get(current);
    if (!place) break;
    const { id, code, type, name, elevation, portable, sighting, tier } = place;
    path.unshift({ id, code, type, name, elevation, portable, sighting, tier });
    current = place.parent;
  }
  return path;
}

const position = (elevation: string) => Number(/\d+/.exec(elevation)?.[0] ?? Number.NaN);

/** What is higher up comes first, as it stands there. Only things in the same place have a clear order, because levels go by number and all else by name. */
export function compareThings(a: PathNode, b: PathNode): number {
  if (isTier(a) && isTier(b) && a.tier !== b.tier) return b.tier! - a.tier!;
  const [first, second] = [position(a.elevation), position(b.elevation)];
  if (first !== second && !Number.isNaN(first - second)) return second - first;
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
}

/** What has to be known about a place to choose its label. One that is not saved yet has no code. */
export type Labelled = Pick<Thing, 'id' | 'name' | 'type' | 'tier' | 'portable' | 'elevation'> & Partial<Pick<Thing, 'code' | 'path'>>;

/** A place with the places in it. */
export interface Nest<Place = Labelled> {
  place: Place;
  inside: Nest<Place>[];
}

/** The places in a place, in the order of the list. What is in an asset counts as in the place around it. */
export function nestsIn(places: readonly Thing[], id: string): Nest<Thing>[] {
  const groups = new Map<string | undefined, Thing[]>();
  for (const place of places.filter(({ type }) => isPlaceType(type))) {
    const around = place.path.filter(({ type }) => isPlaceType(type)).at(-1)?.id;
    groups.set(around, [...(groups.get(around) ?? []), place]);
  }
  const under = (id: string): Nest<Thing>[] => (groups.get(id) ?? []).sort(compareThings).map((place) => ({ place, inside: under(place.id) }));
  return under(id);
}

/** A place and everything in it, from the top of the list down. */
export const placesOf = <Place>({ place, inside }: Nest<Place>): Place[] => [place, ...inside.flatMap(placesOf)];

/** The same list of places after some of them were moved. `moves` has the new parent of each. */
export function movePlaces(places: Thing[], moves: ReadonlyMap<string, string | null>): Thing[] {
  if (moves.size === 0) return places;
  const moved = new Map(places.map((place) => [place.id, { ...place }]));
  for (const [id, parent] of moves) {
    const place = moved.get(id);
    if (!place) continue;
    for (const [holder, change] of [[place.parent, -1], [parent, 1]] as const) {
      const found = holder === null ? undefined : moved.get(holder);
      if (found) found.contentCount += change;
      const shelf = found && isTier(found) ? moved.get(found.parent!) : undefined;
      if (shelf) shelf.contentCount += change;
    }
    place.parent = parent;
  }
  return [...moved.values()].map((place) => ({ ...place, path: pathTo(moved, place.parent) })).sort(compareThings);
}

export const OFFERS = {
  location: { type: 'location', portable: false },
  shelf: { type: 'bin', portable: false },
  'stationary bin': { type: 'bin', portable: false },
  'portable bin': { type: 'bin', portable: true },
  asset: { type: 'asset', portable: true },
  consumable: { type: 'consumable', portable: true },
} as const;
export type Offer = keyof typeof OFFERS;

/** What the form for adding calls this kind of thing. */
export const offerOf = (thing: Pick<Thing, 'type' | 'portable' | 'tier'>) =>
  isShelf(thing)
    ? 'shelf'
    : (Object.keys(OFFERS) as Offer[]).find(
        (offer) => offer !== 'shelf' && OFFERS[offer].type === thing.type && OFFERS[offer].portable === thing.portable,
      );

export function offeredTypes(parent: Pick<PathNode, 'type' | 'portable'> | null): Offer[] {
  if (parent === null || (parent.type === 'location' && !parent.portable)) return Object.keys(OFFERS) as Offer[];
  if (parent.type === 'bin') return ['shelf', 'stationary bin', 'portable bin', 'asset', 'consumable'];
  return ['portable bin', 'asset', 'consumable'];
}
