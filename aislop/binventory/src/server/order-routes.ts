import { Hono, type Context } from 'hono';
import { flowInput, undoFlowInput } from '../shared/flow.js';
import { linkInput, orderInput, receiptInput } from '../shared/orders.js';
import { subjectHistory } from './subject-history.js';
import { actorFor, fail, listLimit, listResponse, readBody, readUpload, type AppEnv } from './context.js';
import { paperLink } from './invoices.js';
import { receiveFlow, undoFlow } from './flow.js';
import {
  addOrderFile,
  createOrder,
  deleteOrderFile,
  getOrder,
  linkThing,
  listOrders,
  readOrderFile,
  receive,
  removeOrder,
  unlinkThing,
  updateOrder,
} from './orders.js';
import type { Database, FileStore } from './storage.js';
import { getThing, thingParam } from './things.js';

/** Purchase orders and receipts. Only the answers of these routes hold the addresses on them. */
export function orderRoutes({ db, files, host, papersUrl }: { db: Database; files: FileStore; host: string; papersUrl?: string | undefined }): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const actor = (c: Context<AppEnv>) => actorFor(c, db);
  const flowActor = (c: Context<AppEnv>) => {
    const current = actor(c);
    if (!current.requestId) throw fail(400, 'An Idempotency-Key is required.');
    return current;
  };
  const id = (c: Context) => Number(c.req.param('id'));
  const line = (c: Context) => Number(c.req.param('line'));

  app.get('/', async (c) => listResponse(c, await listOrders(db, listLimit(c), c.req.query('q')?.slice(0, 200))));
  app.post('/', async (c) => c.json(await createOrder(actor(c), await readBody(c, orderInput)), 201));
  app.get('/:id', async (c) => {
    const { requestId, userId } = actor(c);
    const { invoices, ...order } = requestId ? await db.transaction(async (tx) => {
      const saved = await tx.first<{ result: string }>(
        'SELECT result FROM saved_requests WHERE actor = ? AND request_id = ?', userId, requestId,
      );
      const current = await getOrder(tx, id(c));
      if (!saved) return current;
      const result: unknown = JSON.parse(saved.result);
      const receipt = current.lines.some(({ arrivals }) => arrivals.some(({ id }) => id === result)) ? result : null;
      return { ...current, receipt };
    }) : await getOrder(db, id(c));
    return c.json({ ...order, ...(invoices && { invoices: invoices.map((invoice) => ({ ...invoice, ...paperLink(papersUrl, invoice.paper) })) }) });
  });
  app.put('/:id', async (c) => c.json(await updateOrder(actor(c), id(c), await readBody(c, orderInput))));
  app.get('/:id/history', async (c) => listResponse(c, await subjectHistory(db, 'order', id(c), listLimit(c))));
  app.delete('/:id', async (c) => {
    await removeOrder(actor(c), files, id(c), c.req.query('version'));
    return c.body(null, 204);
  });

  app.post('/:id/flow', async (c) => {
    const result = await receiveFlow(flowActor(c), id(c), await readBody(c, flowInput), host);
    return c.json(result, result.status === 'existing' || result.status === 'duplicate' ? 200 : 201);
  });
  app.post('/:id/flow/undo', async (c) => {
    await undoFlow(flowActor(c), id(c), (await readBody(c, undoFlowInput)).requestId);
    return c.body(null, 204);
  });

  app.post('/:id/lines/:line/receive', async (c) => {
    const { basis, ...input } = await readBody(c, receiptInput);
    return c.json(await getThing(db, await receive(actor(c), id(c), line(c), input, basis)), 201);
  });
  app.post('/:id/lines/:line/things', async (c) => {
    const { thing, basis } = await readBody(c, linkInput);
    await linkThing(actor(c), id(c), line(c), thing, basis);
    return c.json(await getOrder(db, id(c)), 201);
  });
  app.delete('/:id/lines/:line/things/:thing', async (c) => {
    const quantity = c.req.query('quantity');
    await unlinkThing(actor(c), id(c), line(c), await thingParam(c, db), quantity === undefined ? undefined : Number(quantity));
    return c.json(await getOrder(db, id(c)));
  });

  app.post('/:id/files', async (c) => c.json({ id: await addOrderFile(actor(c), files, id(c), readUpload(c, 'receipt')) }, 201));
  app.get('/:id/files/:file', (c) => readOrderFile(db, files, id(c), c.req.param('file')));
  app.delete('/:id/files/:file', async (c) => {
    await deleteOrderFile(db, files, id(c), c.req.param('file'));
    return c.body(null, 204);
  });
  return app;
}
