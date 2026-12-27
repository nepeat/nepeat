import { Hono } from 'hono';
import { z } from 'zod';
import { idInput, lot, quantityInput } from '../shared/inputs.js';
import { actorFor, changeOnce, readBody, type AppEnv } from './context.js';
import { borrowers, lend, listLoans, returnLoan, undoLoan } from './loans.js';
import type { Database } from './storage.js';
import { getThing, thingParam } from './things.js';

const line = z.string().trim().min(1).regex(/^[^\0\r\n]+$/);
export const terms = z.strictObject({
  borrower: line.max(100),
  due: z.iso.date().optional(),
  note: line.max(500).optional(),
});
const lending = terms.extend({
  version: z.string().length(64),
  quantity: quantityInput.min(1).optional(),
  lot: lot.optional(),
});
const undo = z.strictObject({ loan: z.number().int().positive() });
const returning = undo.extend({
  to: idInput.nullable(),
  quantity: quantityInput.optional(),
  remaining: quantityInput.min(1).optional(),
  keepRest: z.boolean().optional(),
});

export function loanRoutes(db: Database) {
  const app = new Hono<AppEnv>();
  app.get('/', async (c) => c.json(await listLoans(db)));
  app.get('/borrowers', async (c) => c.json(await borrowers(db)));
  app.post('/:thing', async (c) => {
    const id = await thingParam(c, db);
    const { version, ...input } = await readBody(c, lending);
    return c.json(await changeOnce(actorFor(c, db), ['lend', id, version, input], async (actor) =>
      lend(actor, await getThing(actor.db, id), input, version)));
  });
  app.post('/:thing/return', async (c) => {
    const id = await thingParam(c, db);
    const input = await readBody(c, returning);
    await changeOnce(actorFor(c, db), ['return', id, input], async (actor) =>
      returnLoan(actor, await getThing(actor.db, id), input));
    return c.body(null, 204);
  });
  app.post('/:thing/undo', async (c) => {
    const id = await thingParam(c, db);
    const { loan } = await readBody(c, undo);
    await changeOnce(actorFor(c, db), ['undo-loan', id, loan], async (actor) =>
      undoLoan(actor, await getThing(actor.db, id), loan));
    return c.body(null, 204);
  });
  return app;
}
