import type { PathNode, Thing } from './types.js';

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
    const { code, type, name, elevation, portable, sighting } = place;
    path.unshift({ code, type, name, elevation, portable, sighting });
    current = place.parent;
  }
  return path;
}

const position = (elevation: string) => Number(/\d+/.exec(elevation)?.[0] ?? Number.NaN);

export function compareThings(a: PathNode, b: PathNode): number {
  const [first, second] = [position(a.elevation), position(b.elevation)];
  if (first !== second && !Number.isNaN(first - second)) return second - first;
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
}

/** The same list of places after some of them were moved. `moves` has the new parent of each. */
export function movePlaces(places: Thing[], moves: ReadonlyMap<string, string | null>): Thing[] {
  if (moves.size === 0) return places;
  const moved = new Map(places.map((place) => [place.code, { ...place }]));
  for (const [code, parent] of moves) {
    const place = moved.get(code);
    if (!place) continue;
    for (const [holder, change] of [[place.parent, -1], [parent, 1]] as const) {
      const found = holder === null ? undefined : moved.get(holder);
      if (found) found.contentCount += change;
    }
    place.parent = parent;
  }
  return [...moved.values()].map((place) => ({ ...place, path: pathTo(moved, place.parent) })).sort(compareThings);
}

export const OFFERS = {
  location: { type: 'location', portable: false },
  'stationary bin': { type: 'bin', portable: false },
  'portable bin': { type: 'bin', portable: true },
  asset: { type: 'asset', portable: true },
  consumable: { type: 'consumable', portable: true },
} as const;
export type Offer = keyof typeof OFFERS;

export function offeredTypes(parent: Pick<PathNode, 'type' | 'portable'> | null): Offer[] {
  if (parent === null || (parent.type === 'location' && !parent.portable)) return Object.keys(OFFERS) as Offer[];
  if (parent.type === 'bin') return ['stationary bin', 'portable bin', 'asset', 'consumable'];
  return ['portable bin', 'asset', 'consumable'];
}
