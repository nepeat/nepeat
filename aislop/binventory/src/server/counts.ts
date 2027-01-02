import { isDeepStrictEqual } from 'node:util';
import type { z } from 'zod';
import { difference, nextSighting, reviewedCount } from '../shared/count.js';
import type { countInput } from '../shared/inputs.js';
import { destinationProblem, holderProblem, sourceProblem } from '../shared/move.js';
import { tagged } from '../shared/names.js';
import { isGone, type CountResult } from '../shared/types.js';
import { changeOnce, fail, type Actor } from './context.js';
import { recordEvent } from './history.js';
import { requireWriter } from './households.js';
import { findThings, getThing, placeDrawer, relocate } from './things.js';

type Count = z.output<typeof countInput>;

export function recordCount(actor: Actor, id: string, input: Count): Promise<CountResult> {
  return changeOnce(actor, ['count', id, input], async (actor) => {
    const { db, now } = actor;
    const place = await getThing(db, id);
    const problem = holderProblem(place);
    if (problem) throw fail(409, problem.text);
    if (place.lastCountedAt !== null && place.lastCountedAt >= input.startedAt) {
      throw fail(409, `A count of ${tagged(place)} was already saved since this one started. Check its history before starting over.`);
    }
    const seen = new Set(input.seen);
    const wasSeen = seen.size > 0 ? `OR t.id IN (${[...seen].map(() => '?').join(', ')})` : '';
    const things = await findThings(db, `(t.parent_id = ? ${wasSeen})`, [id, ...seen]);
    for (const missing of seen.difference(new Set(things.map((thing) => thing.id)))) await getThing(db, missing);

    const listed = things.filter((thing) => !thing.hidden || seen.has(thing.id) || input.reviewed?.[thing.id]);
    const changes = difference(listed, seen, id, input.startedAt);
    if (input.reviewed && !isDeepStrictEqual(input.reviewed, reviewedCount(changes))) {
      throw fail(409, 'What is recorded has changed. Start over to check the count against the latest information.');
    }
    const { confirmed, found } = changes;
    const missed = changes.missed.filter((thing) => !thing.hidden);

    for (const thing of confirmed) {
      await db.run('UPDATE things SET misses = 0, last_seen_at = ? WHERE id = ?', Math.max(now, thing.lastSeenAt + 1), thing.id);
    }
    for (const thing of found) {
      if (isGone(thing.state)) requireWriter();
      const problem = sourceProblem(thing) ?? destinationProblem(thing, place);
      if (problem) throw fail(409, problem.text);
      await relocate(db, thing.id, id, now);
      if (thing.drawer && thing.parent === id) await placeDrawer(db, thing, id, thing.drawer);
      await recordEvent(actor, { type: 'found', thing: thing.id, from: thing.parent, to: id, detail: thing.drawer ? { fromDrawer: thing.drawer } : {} });
    }
    for (const thing of missed) {
      const sighting = nextSighting(thing.sighting);
      await db.run('UPDATE things SET misses = ? WHERE id = ?', sighting === 'lost' ? 2 : 1, thing.id);
      await recordEvent(actor, { type: 'missed', thing: thing.id, from: id, detail: { sighting } });
    }
    await db.run('UPDATE things SET last_counted_at = ? WHERE id = ?', now, id);
    await recordEvent(actor, {
      type: 'counted',
      thing: id,
      detail: { confirmed: confirmed.length, found: found.length, missed: missed.length },
    });

    return {
      confirmed: confirmed.length,
      found: found.map((thing) => ({ id: thing.id, code: thing.code, name: thing.name, from: thing.parent })),
      missed: missed.map((thing) => ({
        id: thing.id,
        code: thing.code,
        name: thing.name,
        sighting: nextSighting(thing.sighting),
      })),
    };
  });
}
