import type { RackInput } from '../shared/rack-photo.js';
import type { RackView } from '../shared/types.js';
import type { Queries } from './storage.js';

interface Row {
  rack: string;
  photo: string;
  at: number;
  layout: string;
  through_event: number;
}

export async function placeBins(db: Queries, views: RackView[]) {
  const racks = new Map<string, RackView>();
  function visit(rack: RackView) {
    racks.set(rack.shelf.id, rack);
    for (const { things } of rack.levels) for (const bin of things) if (bin.rack) visit(bin.rack);
  }
  views.forEach(visit);
  if (!racks.size) return;
  const photos = await db.all<Row>(
    `SELECT f.thing_id AS rack, f.id AS photo, f.created_at AS at, p.layout, p.through_event
     FROM files f JOIN rack_photos p ON p.photo_id = f.id
     WHERE f.thing_id IN (${[...racks].map(() => '?').join(', ')}) ORDER BY p.id DESC`,
    ...racks.keys(),
  );
  if (!photos.length) return;
  const bins = new Map([...racks.values()].flatMap(({ levels }) => levels.flatMap(({ level, things }) =>
    things.map((bin) => [bin.id, { level: level.id, bin }] as const))));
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
  for (const { rack, photo, at, layout, through_event } of photos) {
    const view = racks.get(rack)!;
    const input = JSON.parse(layout) as RackInput;
    (view.photos ??= []).push({ photo, at, anchors: input.anchors });
    for (const { id, level, box, label, left, width, stack, code } of input.bins) {
      const current = bins.get(id);
      if (current?.level === level && !current.bin.spot && (moves.get(id) ?? 0) <= through_event) {
        current.bin.spot = { id, level, box, label, left, width, stack, code, photo, at };
      }
    }
  }
}
