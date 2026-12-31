import { Hono, type Context } from 'hono';
import type { z } from 'zod';
import { compareInvoice, draftOf, mergeInvoice, pairInput, paperId, sameSeller, type Invoice, type InvoiceState, type InvoiceSummary, type SentInvoice } from '../shared/invoices.js';
import { orderInput, type Order, type OrderDraft, type OrderSummary } from '../shared/orders.js';
import { actorFor, change, changeOnce, fail, readBody, type Actor, type AppEnv } from './context.js';
import { sendFile, storeFile, type Upload } from './files.js';
import { getOrder, insertOrder, listOrders, saveOrder } from './orders.js';
import { dropFiles, queueRemovals } from './pending-files.js';
import { requireRoom } from './storage-usage.js';
import type { Database, FileStore, Queries } from './storage.js';

export const MOST_WAITING = 200;
const DISMISSED_FOR = 30 * 24 * 60 * 60 * 1000;
const LIKELY = 5;
const DAY = 24 * 60 * 60 * 1000;

interface Row {
  paper: string;
  title: string;
  draft: string;
  fileId: string | null;
  fileHash: string;
  order: number | null;
  sentAt: number;
  dismissedAt: number | null;
}

const COLUMNS = `paper, title, draft, file_id AS "fileId", file_hash AS "fileHash", order_id AS "order", sent_at AS "sentAt", dismissed_at AS "dismissedAt"`;
const find = (db: Queries, paper: string) => db.first<Row>(`SELECT ${COLUMNS} FROM sent_invoices WHERE paper = ?`, paper);
const stateOf = ({ order, dismissedAt }: Row): InvoiceState => (order !== null ? 'paired' : dismissedAt !== null ? 'dismissed' : 'waiting');

async function requireInvoice(db: Queries, paper: string) {
  const row = await find(db, paper);
  if (!row) throw fail(404, 'That invoice is not here any more');
  return row;
}

async function requireOpen(db: Queries, paper: string) {
  const row = await requireInvoice(db, paper);
  if (row.order !== null) throw fail(409, 'This invoice already belongs to an order');
  return row;
}

export const paperLink = (papersUrl: string | undefined, paper: string) => (papersUrl ? { url: `${papersUrl}/papers/${paper}` } : {});

/** All that papers gets to know. */
export async function sentState(db: Queries, paper: string): Promise<{ state: InvoiceState; order?: number } | undefined> {
  const row = await find(db, paper);
  return row && { state: stateOf(row), ...(row.order !== null && { order: row.order }) };
}

interface Sent {
  paper: string;
  invoice: SentInvoice;
  file: Pick<Upload, 'body' | 'size'>;
}

/** One entry for each paper. Sending it again corrects what waits, and leaves alone what an order has. */
export async function keepSent({ db, userId, now }: Actor, store: FileStore, { paper, invoice, file }: Sent): Promise<void> {
  // Later than the one before, also within one millisecond, because pairing asks whether it is still the same.
  const values = (row?: Row) => [invoice.title, invoice.kind, JSON.stringify(draftOf(invoice)), userId, Math.max(now, (row?.sentAt ?? 0) + 1)] as const;
  const { sha256, type, name } = invoice.file;
  const isKept = await db.transaction(async (tx) => {
    await requireRoom(tx);
    const row = await find(tx, paper);
    if (row?.order != null) return true;
    if (!row || row.fileHash !== sha256 || !row.fileId) return false;
    await tx.run('UPDATE sent_invoices SET title = ?, kind = ?, draft = ?, sent_by = ?, sent_at = ?, dismissed_at = NULL WHERE paper = ?', ...values(row), paper);
    return true;
  });
  if (isKept) return;

  let replaced: { id: string }[] = [];
  await storeFile(db, store, { ...file, name, contentType: type }, 'This invoice already belongs to an order', async (tx, id, size) => {
    await requireRoom(tx);
    const row = await find(tx, paper);
    if (row?.order != null) return undefined;
    if (!row) {
      const { count } = (await tx.first<{ count: number }>('SELECT COUNT(*) AS count FROM sent_invoices WHERE order_id IS NULL AND dismissed_at IS NULL'))!;
      if (count >= MOST_WAITING) throw fail(409, `${MOST_WAITING} invoices are waiting in inventory. Deal with some of them first.`);
    }
    await tx.run('INSERT INTO order_files (id, name, content_type, size, created_at) VALUES (?, ?, ?, ?, ?)', id, name || 'invoice', type, size, now);
    await tx.run(
      `INSERT INTO sent_invoices (title, kind, draft, sent_by, sent_at, paper, file_id, file_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (paper) DO UPDATE SET title = excluded.title, kind = excluded.kind, draft = excluded.draft, sent_by = excluded.sent_by,
         sent_at = excluded.sent_at, file_id = excluded.file_id, file_hash = excluded.file_hash, dismissed_at = NULL`,
      ...values(row), paper, id, sha256,
    );
    replaced = await removeFile(tx, row?.fileId ?? null);
    return { id };
  });
  await dropFiles(db, store, replaced);
}

async function removeFile(tx: Queries, id: string | null) {
  if (!id) return [];
  await tx.run('DELETE FROM order_files WHERE id = ?', id);
  await queueRemovals(tx, [{ id }]);
  return [{ id }];
}

/** What nobody wanted goes after a month. Papers can send it again. */
export async function forgetDismissed(db: Database, store: FileStore, now = Date.now()) {
  const files = await db.transaction(async (tx) => {
    const gone = await tx.all<{ id: string | null }>(
      'DELETE FROM sent_invoices WHERE order_id IS NULL AND dismissed_at < ? RETURNING file_id AS id', now - DISMISSED_FOR,
    );
    const removed = [];
    for (const { id } of gone) removed.push(...await removeFile(tx, id));
    return removed;
  });
  await dropFiles(db, store, files);
}

export async function listInvoices(db: Queries): Promise<InvoiceSummary[]> {
  const rows = await db.all<Row>(`SELECT ${COLUMNS} FROM sent_invoices WHERE order_id IS NULL ORDER BY sent_at DESC, paper`);
  return rows.map((row) => {
    const { seller, purchaseDate, currency, totalMinor } = JSON.parse(row.draft) as OrderDraft;
    return { paper: row.paper, title: row.title, seller, purchaseDate, currency, totalMinor, sentAt: row.sentAt, state: row.dismissedAt === null ? 'waiting' : 'dismissed' };
  });
}

function likelihood(order: OrderSummary, { seller, orderNumber, purchaseDate, currency, totalMinor }: OrderDraft) {
  const isSeller = sameSeller(order.seller, seller);
  const days = order.purchaseDate && purchaseDate ? Math.abs(Date.parse(order.purchaseDate) - Date.parse(purchaseDate)) / DAY : Infinity;
  const isNumber = !!orderNumber && order.orderNumber?.toLowerCase() === orderNumber.toLowerCase();
  const isTotal = totalMinor !== null && order.totalMinor === totalMinor && order.currency === currency;
  return (isNumber ? 8 : 0) + (isTotal ? 4 : 0) + (isSeller ? 4 : 0) + (days <= 3 ? 3 : days <= 14 ? 2 : days <= 45 ? 1 : 0);
}

/** A near date alone says nothing. */
const LEAST = 4;

async function likelyOrders(db: Queries, draft: OrderDraft) {
  const { rows } = await listOrders(db, 5000);
  return rows.map((order) => ({ order, points: likelihood(order, draft) })).filter(({ points }) => points >= LEAST)
    .sort((a, b) => b.points - a.points).slice(0, LIKELY).map(({ order }) => order);
}

async function describeInvoice(db: Queries, paper: string, papersUrl: string | undefined): Promise<Invoice> {
  const row = await requireInvoice(db, paper);
  const file = row.fileId ? await db.first<NonNullable<Invoice['file']>>(
    'SELECT id, name, content_type AS "contentType", size FROM order_files WHERE id = ?', row.fileId) : undefined;
  const draft = JSON.parse(row.draft) as OrderDraft;
  return {
    paper, title: row.title, state: stateOf(row), draft, sentAt: row.sentAt, ...(row.order !== null && { order: row.order }), ...(file && { file }),
    ...paperLink(papersUrl, paper), likely: row.order === null ? await likelyOrders(db, draft) : [],
  };
}

async function attach(db: Queries, { paper, fileId }: Row, order: number) {
  await db.run('UPDATE sent_invoices SET order_id = ?, dismissed_at = NULL WHERE paper = ?', order, paper);
  if (fileId) await db.run('UPDATE order_files SET order_id = ? WHERE id = ?', order, fileId);
}

const pairWith = (actor: Actor, paper: string, input: z.output<typeof pairInput>): Promise<number> =>
  changeOnce(actor, ['pair invoice', paper, input], async (current) => {
    const { db } = current;
    const row = await requireOpen(db, paper);
    if (row.sentAt !== input.sentAt) throw fail(409, 'This invoice was sent again. Look at it once more before you pair it.');
    const order = await getOrder(db, input.order);
    if (order.version !== input.version) throw fail(409, 'This order changed. Look at it once more before you pair the invoice.');
    const draft = JSON.parse(row.draft) as OrderDraft;
    const known = new Set(compareInvoice(order, draft).differing.map(({ key }) => key));
    if (input.use.some((key) => !known.has(key))) throw fail(400, 'That is not one of the differences');
    const merged = orderInput.safeParse(mergeInvoice(order, draft, input.use));
    if (!merged.success) throw fail(409, merged.error.issues[0]?.message ?? 'The invoice does not fit this order');
    await saveOrder(current, order.id, merged.data);
    await attach(db, row, order.id);
    return order.id;
  });

const orderFrom = (actor: Actor, paper: string, input: z.output<typeof orderInput>): Promise<number> =>
  changeOnce(actor, ['order from invoice', paper, input], async (current) => {
    const row = await requireOpen(current.db, paper);
    const order = await insertOrder(current, input);
    await attach(current.db, row, order);
    return order;
  });

const setDismissed = (actor: Actor, paper: string, dismissed: boolean) =>
  change(actor, async ({ db, now }) => {
    await requireOpen(db, paper);
    await db.run('UPDATE sent_invoices SET dismissed_at = ? WHERE paper = ?', dismissed ? now : null, paper);
  });

/** The order keeps its values, and the invoice waits again with its file. */
const unpair = (actor: Actor, paper: string, order: number) =>
  change(actor, async ({ db }) => {
    const row = await requireInvoice(db, paper);
    if (row.order !== order) throw fail(409, 'This invoice does not belong to that order any more');
    await db.run('UPDATE sent_invoices SET order_id = NULL WHERE paper = ?', paper);
    if (row.fileId) await db.run('UPDATE order_files SET order_id = NULL WHERE id = ?', row.fileId);
  });

/** What papers has sent, for the people of the household. */
export function invoiceRoutes({ db, files, papersUrl }: { db: Database; files: FileStore; papersUrl?: string | undefined }): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const actor = (c: Context<AppEnv>) => actorFor(c, db);
  const paper = (c: Context) => {
    const id = paperId.safeParse(c.req.param('paper'));
    if (!id.success) throw fail(404, 'That invoice is not here any more');
    return id.data;
  };
  app.get('/', async (c) => c.json(await listInvoices(db)));
  app.get('/:paper', async (c) => c.json(await describeInvoice(db, paper(c), papersUrl)));
  app.get('/:paper/file', async (c) => {
    const { fileId } = await requireInvoice(db, paper(c));
    const row = fileId ? await db.first<{ name: string; content_type: string }>('SELECT name, content_type FROM order_files WHERE id = ?', fileId) : undefined;
    return sendFile(files, fileId ?? '', row);
  });
  app.post('/:paper/pair', async (c) => c.json<Order>(await getOrder(db, await pairWith(actor(c), paper(c), await readBody(c, pairInput)))));
  app.post('/:paper/order', async (c) => c.json<Order>(await getOrder(db, await orderFrom(actor(c), paper(c), await readBody(c, orderInput))), 201));
  app.post('/:paper/dismiss', async (c) => {
    await setDismissed(actor(c), paper(c), true);
    return c.body(null, 204);
  });
  app.post('/:paper/restore', async (c) => {
    await setDismissed(actor(c), paper(c), false);
    return c.body(null, 204);
  });
  app.delete('/:paper/order/:order', async (c) => {
    await unpair(actor(c), paper(c), Number(c.req.param('order')));
    return c.body(null, 204);
  });
  return app;
}
