import { slotOrder } from './slots.js';
import { isPart, isPlaceType, isShelf, isTier, type PathNode, type Thing } from './types.js';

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
    const { id, code, type, name, elevation, portable, sighting, tier, binColor, slot, split, organizer, drawer, toolbox, grid, compartment } = place;
    path.unshift({
      id, code, type, name, elevation, portable, sighting, tier, ...(binColor && { binColor }), ...(slot && { slot }),
      ...(place.levelCount && { levelCount: place.levelCount }),
      ...(place.look && { look: place.look }),
      ...(place.look === 'built-in' && { doors: place.doors ?? [] }),
      ...(place.binLook && { binLook: place.binLook }),
      ...(split && { split }), ...(organizer && { organizer }), ...(drawer && { drawer }),
      ...(toolbox && { toolbox }), ...(grid && { grid }), ...(compartment && { compartment }),
    });
    current = place.parent;
  }
  return path;
}

export const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

type Placed = Pick<PathNode, 'name' | 'elevation' | 'tier' | 'slot' | 'drawer' | 'compartment'>;

const position = (elevation: string) => Number(/\d+/.exec(elevation)?.[0] ?? Number.NaN);

/** What is higher up comes first, as it stands there. Only things in the same place have a clear order, because levels go by number and all else by name. */
export function compareThings(a: Placed, b: Placed): number {
  if (a.drawer || b.drawer) return a.drawer && b.drawer ? byName.compare(a.drawer, b.drawer) : a.drawer ? -1 : 1;
  if (a.slot || b.slot) return slotOrder(a.slot) - slotOrder(b.slot);
  if (a.compartment !== b.compartment) return a.compartment && b.compartment ? byName.compare(a.compartment, b.compartment) : a.compartment ? -1 : 1;
  if (isTier(a) && isTier(b) && a.tier !== b.tier) return b.tier! - a.tier!;
  const [first, second] = [position(a.elevation), position(b.elevation)];
  if (first !== second && !Number.isNaN(first - second)) return second - first;
  return byName.compare(a.name, b.name);
}

/** The places in a location in the order of the levels of a shelf, the lowest first. */
export const fromBottom = <Place extends PathNode>(places: readonly Place[]): Place[] =>
  [...places].sort((a, b) => position(a.elevation) - position(b.elevation) || compareThings(a, b));

/** What has to be known about a place to choose its label. One that is not saved yet has no code. */
export type Labelled = Pick<Thing, 'id' | 'name' | 'type' | 'tier' | 'portable' | 'elevation' | 'binColor' | 'drawer'> & Partial<Pick<Thing, 'code' | 'path' | 'look' | 'toolbox' | 'grid'>>;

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
      const owner = found && isPart(found) ? moved.get(found.parent!) : undefined;
      if (owner) owner.contentCount += change;
    }
    if (place.parent !== parent) {
      delete place.drawer;
      delete place.compartment;
    }
    place.parent = parent;
  }
  return [...moved.values()].map((place) => ({ ...place, path: pathTo(moved, place.parent) })).sort(compareThings);
}

export const OFFERS = {
  location: { type: 'location', portable: false },
  shelf: { type: 'bin', portable: false },
  organizer: { type: 'bin', portable: false },
  bin: { type: 'bin', portable: true },
  asset: { type: 'asset', portable: true },
  'one-off': { type: 'asset', portable: true },
  consumable: { type: 'consumable', portable: true },
  food: { type: 'consumable', portable: true },
} as const;
export type Offer = keyof typeof OFFERS;

/** What the form for adding can open with. It once had two kinds of bin, and addresses and kept drafts still name them. */
const OPENINGS: ReadonlyMap<string, { offer: Offer; portable: boolean }> = new Map([
  ...(Object.keys(OFFERS) as Offer[]).map((offer) => [offer, { offer, portable: OFFERS[offer].portable }] as const),
  ['stationary bin', { offer: 'bin', portable: false }] as const,
  ['portable bin', { offer: 'bin', portable: true }] as const,
]);

export const readOpening = (name: string | null) => OPENINGS.get(name ?? '');

/** The name of what the form opens with, to add another thing like this one. */
export const openingOf = (thing: Pick<Thing, 'type' | 'portable' | 'tier' | 'oneOffKind' | 'food' | 'organizer' | 'toolbox' | 'grid'>) => {
  if (thing.organizer || thing.toolbox || thing.grid) return 'organizer';
  if (thing.oneOffKind) return 'one-off';
  if (thing.food) return 'food';
  if (isShelf(thing)) return 'shelf';
  return [...OPENINGS].find(
    ([name, { offer, portable }]) => name !== 'shelf' && name !== 'organizer' && OFFERS[offer].type === thing.type && portable === thing.portable,
  )?.[0];
};

export function offeredTypes(parent: Pick<PathNode, 'type' | 'portable'> | null): Offer[] {
  if (parent === null || (parent.type === 'location' && !parent.portable)) return Object.keys(OFFERS) as Offer[];
  if (parent.type === 'bin') return ['shelf', 'organizer', 'bin', 'asset', 'one-off', 'consumable', 'food'];
  return ['bin', 'asset', 'one-off', 'consumable', 'food'];
}
