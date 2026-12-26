import { isDeepStrictEqual } from 'node:util';
import type { z } from 'zod';
import { difference, nextSighting, reviewedCount } from '../shared/count.js';
import type { countInput } from '../shared/inputs.js';
import { destinationProblem, holderProblem, sourceProblem } from '../shared/move.js';
import type { CountResult } from '../shared/types.js';
import { change, fail, type Actor } from './context.js';
import { recordEvent } from './history.js';
import { findThings, getThing, relocate } from './things.js';

type Count = z.output<typeof countInput>;

export function recordCount(actor: Actor, code: string, input: Count): Promise<CountResult> {
  return change(actor, async (actor) => {
    const { db, now } = actor;
    const place = await getThing(db, code);
    const problem = holderProblem(place);
    if (problem) throw fail(409, problem.text);
    if (place.lastCountedAt !== null && place.lastCountedAt >= input.startedAt) {
      throw fail(409, `A count of ${place.name} was already saved since this one started. Check its history before starting over.`);
    }
    const seen = new Set(input.seen);
    const wasSeen = seen.size > 0 ? `OR t.code IN (${[...seen].map(() => '?').join(', ')})` : '';
    const things = await findThings(db, `(t.parent = ? ${wasSeen})`, [code, ...seen]);
    const unknown = seen.difference(new Set(things.map((thing) => thing.code)));
    for (const missing of unknown) throw fail(404, `${missing} does not exist`);

    const changes = difference(things, seen, code, input.startedAt);
    if (input.reviewed && !isDeepStrictEqual(input.reviewed, reviewedCount(changes))) {
      throw fail(409, 'What is recorded has changed. Start over to check the count against the latest information.');
    }
    const { confirmed, found, missed } = changes;

    for (const thing of confirmed) {
      await db.run('UPDATE things SET misses = 0, last_seen_at = ? WHERE code = ?', Math.max(now, thing.lastSeenAt + 1), thing.code);
    }
    for (const thing of found) {
      const problem = sourceProblem(thing) ?? destinationProblem(thing, place);
      if (problem) throw fail(409, problem.text);
      await relocate(db, thing.code, code, now);
      await recordEvent(actor, { type: 'found', thing: thing.code, from: thing.parent, to: code });
    }
    for (const thing of missed) {
      const sighting = nextSighting(thing.sighting);
      await db.run('UPDATE things SET misses = ? WHERE code = ?', sighting === 'lost' ? 2 : 1, thing.code);
      await recordEvent(actor, { type: 'missed', thing: thing.code, from: code, detail: { sighting } });
    }
    await db.run('UPDATE things SET last_counted_at = ? WHERE code = ?', now, code);
    await recordEvent(actor, {
      type: 'counted',
      thing: code,
      detail: { confirmed: confirmed.length, found: found.length, missed: missed.length },
    });

    return {
      confirmed: confirmed.length,
      found: found.map((thing) => ({ code: thing.code, name: thing.name, from: thing.parent })),
      missed: missed.map((thing) => ({
        code: thing.code,
        name: thing.name,
        sighting: nextSighting(thing.sighting),
      })),
    };
  });
}
