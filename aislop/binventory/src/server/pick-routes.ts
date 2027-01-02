import { Hono, type Context } from 'hono';
import { gatherAction } from '../shared/gather.js';
import { pickAddition, pickChange } from '../shared/picks.js';
import { actorFor, fail, readBody, type AppEnv } from './context.js';
import { addPicks, changePick, pickList, pickLists, previewPicks } from './picks.js';
import type { Database } from './storage.js';

export function pickRoutes(db: Database) {
  const app = new Hono<AppEnv>();
  const id = (c: Context) => {
    const value = Number(c.req.param('id'));
    if (!Number.isSafeInteger(value) || value <= 0) throw fail(404, 'No such pick list.');
    return value;
  };
  app.get('/', async (c) => c.json(await pickLists(db)));
  app.post('/', async (c) => c.json(await addPicks(actorFor(c, db), await readBody(c, pickAddition))));
  app.get('/:id', async (c) => c.json(await db.transaction((tx) => pickList(tx, id(c)))));
  app.get('/:id/preview', async (c) => {
    const { revision, member, ...query } = c.req.query();
    const action = gatherAction.safeParse({ ...query, ...(member !== undefined && { member: Number(member) }) });
    if (!action.success) throw fail(400, 'Choose how to finish this list.');
    return c.json(await db.transaction((tx) => previewPicks(tx, id(c), Number(revision), action.data)));
  });
  app.post('/:id', async (c) => {
    await changePick(actorFor(c, db), id(c), await readBody(c, pickChange));
    return c.body(null, 204);
  });
  return app;
}
