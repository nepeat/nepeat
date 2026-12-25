import type { z } from 'zod';
import { difference, nextSighting } from '../shared/count.js';
import type { countInput } from '../shared/inputs.js';
import type { CountResult } from '../shared/types.js';
import { fail, type Actor } from './context.js';
import { recordEvent } from './history.js';
import { findThings, getThing, relocate } from './things.js';

export function recordCount(actor: Actor, code: string, input: z.output<typeof countInput>): CountResult {
  const { db, now } = actor;
  return db.transaction(() => {
    const place = getThing(db, code);
    if (place.type === 'consumable') throw fail(409, `${place.name} cannot hold anything`);
    const things = findThings(db, '(t.parent = ?1 OR t.code IN (SELECT value FROM json_each(?2)))', [
      code,
      JSON.stringify(input.seen),
    ]);

    const seen = new Set(input.seen);
    const unknown = seen.difference(new Set(things.map((thing) => thing.code)));
    for (const missing of unknown) throw fail(404, `${missing} does not exist`);

    const around = new Set([code, ...place.path.map((node) => node.code)]);
    const { confirmed, found, missed } = difference(things, seen, code, input.startedAt);

    for (const thing of confirmed) {
      db.run('UPDATE things SET misses = 0, last_seen_at = ? WHERE code = ?', now, thing.code);
    }
    for (const thing of found) {
      if (around.has(thing.code)) throw fail(409, `${thing.name} contains ${place.name}`);
      if (!thing.portable) throw fail(409, `${thing.name} is stationary. Open its page to move it on purpose.`);
      relocate(db, thing.code, code, now);
      recordEvent(actor, { type: 'found', thing: thing.code, from: thing.parent, to: code });
    }
    for (const thing of missed) {
      const sighting = nextSighting(thing.sighting);
      db.run('UPDATE things SET misses = ? WHERE code = ?', sighting === 'lost' ? 2 : 1, thing.code);
      recordEvent(actor, { type: 'missed', thing: thing.code, from: code, detail: { sighting } });
    }
    db.run('UPDATE things SET last_counted_at = ? WHERE code = ?', now, code);
    recordEvent(actor, {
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
