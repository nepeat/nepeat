import type { RackInput, Spot } from '../shared/rack-photo.js';
import { isTier, type RackView, type Thing } from '../shared/types.js';
import { fingerprint } from './context.js';
import { visibility } from './empty-bins.js';
import type { Queries } from './storage.js';

interface Row {
  rack: string;
  photo: string;
  at: number;
  layout: string;
  through_event: number;
}

export type StoredLayout = Omit<RackInput, 'bins'> & {
  bins: (RackInput['bins'][number] & { through?: number })[];
};

export async function hiddenByOverlap(db: Queries, rack: string, photo: string, previous: StoredLayout) {
  const bins = new Map(previous.bins.map(bin => [bin.id, bin.level]));
  const { photos, spots } = await layout(db, [rack], bins);
  const newer = new Set(photos.slice(0, photos.findIndex(view => view.photo === photo)).map(view => view.photo));
  const empty = new Set((await db.all<{ id: string }>(`${visibility} SELECT id FROM hidden ORDER BY id`)).map(row => row.id));
  return previous.bins.filter(bin => empty.has(bin.id) || newer.has(spots.get(bin.id)?.photo ?? ''));
}

export async function placeBins(db: Queries, views: RackView[]) {
  const racks = new Map<string, RackView>();
  function visit(rack: RackView) {
    racks.set(rack.shelf.id, rack);
    for (const { things } of rack.levels) for (const bin of things) if (bin.rack) visit(bin.rack);
  }
  views.forEach(visit);
  const bins = [...racks.values()].flatMap(({ levels }) => levels.flatMap(({ level, things }) =>
    things.map((bin) => ({ level: level.id, bin }))));
  const { photos, spots } = await layout(db, [...racks.keys()], new Map(bins.map(({ level, bin }) => [bin.id, level])));
  for (const { rack, photo, at, anchors, revision } of photos) {
    (racks.get(rack)!.photos ??= []).push({ photo, at, anchors, revision });
  }
  for (const { bin } of bins) {
    const spot = spots.get(bin.id);
    if (spot) bin.spot = spot;
  }
}

export async function markResults(db: Queries, results: Thing[]) {
  const racks = new Set<string>();
  const bins = new Map<string, string>();
  const targets = new Map<Thing, string>();
  for (const thing of results) {
    const path = [...thing.path, thing];
    const i = path.findLastIndex(isTier);
    if (i < 1 || i + 1 >= path.length) continue;
    const bin = path[i + 1]!.id;
    racks.add(path[i - 1]!.id);
    bins.set(bin, path[i]!.id);
    targets.set(thing, bin);
  }
  const { spots } = await layout(db, [...racks], bins);
  for (const [thing, bin] of targets) {
    const spot = spots.get(bin);
    if (spot) thing.rackMark = { left: spot.left, width: spot.width, stack: spot.stack };
  }
}

async function layout(db: Queries, racks: string[], bins: Map<string, string>) {
  const spots = new Map<string, Spot>();
  if (!racks.length) return { photos: [], spots };
  const photos = await db.all<Row>(
    `SELECT f.thing_id AS rack, f.id AS photo, f.created_at AS at, p.layout, p.through_event
     FROM files f JOIN rack_photos p ON p.photo_id = f.id
     WHERE f.thing_id IN (${racks.map(() => '?').join(', ')}) ORDER BY p.id DESC`, ...racks,
  );
  if (!photos.length) return { photos: [], spots };
  const moves = new Map<string, number>();
  if (bins.size) {
    const changed = await db.all<{ thing_id: string; last_move: number }>(
      `SELECT e.thing_id, MAX(e.id) AS last_move FROM events e
       WHERE e.thing_id IN (${[...bins].map(() => '?').join(', ')}) AND e.type IN ('moved', 'found', 'lent', 'returned')
       AND e.restores IS NULL AND NOT EXISTS (SELECT 1 FROM events u WHERE u.thing_id = e.thing_id AND u.restores = e.id)
       GROUP BY e.thing_id ORDER BY e.thing_id`, ...bins.keys(),
    );
    for (const row of changed) moves.set(row.thing_id, row.last_move);
  }
  const views = photos.map(({ rack, photo, at, layout, through_event }) => {
    const input = JSON.parse(layout) as StoredLayout;
    for (const { id, level, box, label, left, width, stack, code, through } of input.bins) {
      if (bins.get(id) === level && !spots.has(id) && (moves.get(id) ?? 0) <= (through ?? through_event)) {
        spots.set(id, { id, level, box, label, left, width, stack, code, photo, at });
      }
    }
    return { rack, photo, at, anchors: input.anchors, revision: fingerprint(layout) };
  });
  return { photos: views, spots };
}
