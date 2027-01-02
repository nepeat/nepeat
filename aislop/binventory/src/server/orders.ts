import type { z } from 'zod';
import type { Arrival, orderInput, Order, OrderLine, OrderSummary, receiveInput, ThingOrder } from '../shared/orders.js';
import type { PairedInvoice } from '../shared/invoices.js';
import { shiftEstimate } from '../shared/amount.js';
import { isLineConsistent, lineAmounts, retailNumbers } from '../shared/orders.js';
import { isGtin, pieceLabel, retailKey } from '../shared/amazon.js';
import { codeOf } from '../shared/codes.js';
import { MAX_NAME, nameFromType, tagged } from '../shared/names.js';
import { PAGE_SIZE, type Page } from '../shared/pages.js';
import type { Lot } from '../shared/lots.js';
import type { Thing } from '../shared/types.js';
import { readSerial } from '../shared/units.js';
import { feedLater } from './cat.js';
import { changeOnce, fail, fingerprint, type Actor } from './context.js';
import { sendFile, storeFile, type Upload } from './files.js';
import { recordEvent } from './history.js';
import { deleteFile, dropFiles, queueRemovals } from './pending-files.js';
import { selectProducts } from './products.js';
import { mayWrite } from './households.js';
import { checksForThing, orderChecks } from './return-checks.js';
import type { Database, FileStore, Queries } from './storage.js';
import { orderHistory } from './subject-history.js';
import { addStock, addThing, getThing, requirePresentItem, usedUpLike } from './things.js';
import { requireAvailable } from './loan-items.js';
import { applyLot } from './lots.js';

type Input = z.output<typeof orderInput>;

const FIELDS = `seller, order_number AS "orderNumber", purchase_date AS "purchaseDate", payment_date AS "paymentDate",
  billing_address AS "billingAddress", shipping_address AS "shippingAddress", currency,
  tax_minor AS "taxMinor", shipping_minor AS "shippingMinor", total_minor AS "totalMinor"`;

/** Things deleted as a mistake never arrived. Things that were sold or thrown out later did. */
const ARRIVED = 'FROM arrivals a JOIN things t ON t.id = a.thing_id AND t.removed_at IS NULL';

/** Each word has to be somewhere on the order. */
export async function listOrders(db: Queries, limit = PAGE_SIZE, search = ''): Promise<Page<OrderSummary>> {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 10);
  const where = words.map(() => `strpos(lower(COALESCE(o.seller, '') || ' ' || COALESCE(o.order_number, '') || ' ' || COALESCE(o.purchase_date, '')
    || ' ' || COALESCE((SELECT string_agg(w.description, ' ') FROM order_lines w WHERE w.order_id = o.id), '')), ?) > 0`);
  const orders = await db.all<OrderSummary & { total: number }>(
    `SELECT COUNT(*) OVER () AS total, o.id, o.seller, o.order_number AS "orderNumber", o.purchase_date AS "purchaseDate", o.currency,
            o.total_minor AS "totalMinor", COUNT(l.id) AS lines, CAST(COALESCE(SUM(l.quantity), 0) AS BIGINT) AS quantity,
            COALESCE((SELECT f.description FROM order_lines f WHERE f.order_id = o.id ORDER BY f.position LIMIT 1), '') AS description,
            CAST(COALESCE((SELECT SUM(a.quantity) ${ARRIVED} JOIN order_lines r ON r.id = a.line WHERE r.order_id = o.id), 0) AS BIGINT) AS received
     FROM orders o LEFT JOIN order_lines l ON l.order_id = o.id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     GROUP BY o.id
     ORDER BY COALESCE(o.purchase_date, '') DESC, o.id DESC LIMIT ?`, ...words, limit,
  );
  return { rows: orders.map(({ total: _, ...order }) => order), total: orders[0]?.total ?? 0 };
}

interface LineRow {
  id: number;
  description: string;
  quantity: number;
  unitMinor: number | null;
  lineMinor: number | null;
  product: number | null;
}

export async function getOrder(db: Queries, id: number): Promise<Order> {
  const order = Number.isSafeInteger(id)
    ? await db.first<Omit<Order, 'fees' | 'lines' | 'files'>>(`SELECT id, ${FIELDS}, return_by AS "returnBy" FROM orders WHERE id = ?`, id)
    : undefined;
  if (!order) throw fail(404, 'That order does not exist');
  if (!order.returnBy) delete order.returnBy;
  const lines = await db.all<LineRow>(
    `SELECT id, description, quantity, unit_minor AS "unitMinor", line_minor AS "lineMinor", product
     FROM order_lines WHERE order_id = ? ORDER BY position`,
    id,
  );
  const rows = await db.all<Omit<Arrival, 'code' | 'serialUnknown'> & { line: number }>(
    `SELECT a.line, t.id, t.name, t.type, t.one_off_kind AS "oneOffKind", t.serial_number AS "serialNumber", CAST(SUM(a.quantity) AS BIGINT) AS quantity
     ${ARRIVED} WHERE a.line IN (SELECT id FROM order_lines WHERE order_id = ?)
     GROUP BY a.line, t.id, t.name, t.type, t.one_off_kind, t.serial_number ORDER BY MIN(a.id)`,
    id,
  );
  const arrivals = rows.map((row) => ({ ...row, ...readSerial(row.serialNumber), code: codeOf(row) }));
  const products = await selectProducts(db, 'p.id IN (SELECT product FROM order_lines WHERE order_id = ?)', id);
  const fees = await db.all<Order['fees'][number]>('SELECT name, amount_minor AS "amountMinor" FROM order_fees WHERE order_id = ? ORDER BY position', id);
  const files = await db.all<Order['files'][number]>(
    'SELECT id, name, content_type AS "contentType", size FROM order_files WHERE order_id = ? ORDER BY created_at, id',
    id,
  );
  const invoices = await db.all<PairedInvoice>('SELECT paper, title FROM sent_invoices WHERE order_id = ? ORDER BY sent_at, paper', id);
  // The history of an order hides the addresses from everybody. A version made from what is hidden would confirm a guess.
  const shown = mayWrite() ? order : { ...order, billingAddress: null, shippingAddress: null };
  const shownFiles = mayWrite() ? files : [];
  const version = fingerprint([shown, lines, fees]);
  const checks = order.returnBy ? await orderChecks(db, id) : undefined;
  return {
    ...shown,
    ...(checks && { checks }),
    version,
    deleteVersion: fingerprint([version, arrivals, shownFiles, ...(checks?.map(({ version }) => version) ?? [])]),
    fees,
    lines: lines.map(({ product, ...line }) => {
      const arrived = arrivals.filter((arrival) => arrival.line === line.id).map(({ line: _, ...arrival }) => arrival);
      return {
        ...line,
        product: products.find((each) => each.id === product) ?? null,
        received: arrived.reduce((sum, { quantity }) => sum + quantity, 0),
        arrivals: arrived,
      };
    }),
    files: shownFiles,
    ...(invoices.length && mayWrite() && { invoices }),
  };
}

export const listOrdersOf = async (db: Queries, thing: string): Promise<ThingOrder[]> => {
  const rows = await db.all<Omit<ThingOrder, 'unitMinor'> & Omit<LineRow, 'product'> & { dated: number }>(
    `SELECT o.id, l.id AS line, o.seller, o.order_number AS "orderNumber", o.purchase_date AS "purchaseDate", o.currency,
            l.quantity, l.unit_minor AS "unitMinor", l.line_minor AS "lineMinor", CASE WHEN o.return_by IS NULL THEN 0 ELSE 1 END AS dated
     FROM orders o JOIN order_lines l ON l.order_id = o.id
     WHERE l.id IN (SELECT line FROM arrivals WHERE thing_id = ?)
     ORDER BY COALESCE(o.purchase_date, '') DESC, o.id DESC`,
    thing,
  );
  const checks = rows.some(({ dated }) => dated) ? await checksForThing(db, thing) : null;
  return rows.map(({ quantity, unitMinor, lineMinor, description: _, dated, ...order }) => ({
    ...order,
    ...(dated && checks && { check: checks.get(order.line) }),
    unitMinor: lineAmounts({ quantity, unitMinor, lineMinor }).unitMinor,
  }));
};

async function saveParts(db: Queries, order: number, { fees, lines }: Input, before: OrderLine[] = []): Promise<void> {
  await db.run('DELETE FROM order_fees WHERE order_id = ?', order);
  for (const [position, { name, amountMinor }] of fees.entries()) {
    await db.run('INSERT INTO order_fees (order_id, position, name, amount_minor) VALUES (?, ?, ?, ?)', order, position, name, amountMinor);
  }

  for (const { id, description, received } of before) {
    if (lines.some((line) => line.id === id)) continue;
    if (received > 0) throw fail(409, `Something has arrived for “${description}”. Unlink it before you remove the line.`);
    await db.run('DELETE FROM order_lines WHERE id = ?', id);
  }
  for (const [position, { id, description, quantity, unitMinor, lineMinor, productId }] of lines.entries()) {
    const line = before.find((line) => line.id === id);
    if (id !== undefined && !line) throw fail(409, 'That line is not on this order any more');
    if (line && quantity < line.received) throw fail(409, `${line.received} of “${line.description}” have already arrived`);
    if (!isLineConsistent({ quantity, unitMinor, lineMinor })) {
      throw fail(400, `Check the quantity, price and total on line ${position + 1}. They do not match.`);
    }
    if (productId !== null && (await selectProducts(db, 'p.id = ?', productId)).length === 0) {
      throw fail(404, 'That type does not exist');
    }
    const values = [position, description, quantity, unitMinor, lineMinor, productId] as const;
    if (id === undefined) {
      await db.run(
        'INSERT INTO order_lines (position, description, quantity, unit_minor, line_minor, product, order_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        ...values,
        order,
      );
      continue;
    }
    await db.run(
      'UPDATE order_lines SET position = ?, description = ?, quantity = ?, unit_minor = ?, line_minor = ?, product = ? WHERE id = ?',
      ...values,
      id,
    );
  }
}

const fieldsOf = (input: Input) =>
  [
    input.seller,
    input.orderNumber,
    input.purchaseDate,
    input.paymentDate,
    input.billingAddress,
    input.shippingAddress,
    input.currency,
    input.taxMinor,
    input.shippingMinor,
    input.totalMinor,
  ] as const;

export async function insertOrder({ db, now }: Actor<Queries>, input: Input): Promise<number> {
  const { id } = (await db.first<{ id: number }>(
    `INSERT INTO orders (seller, order_number, purchase_date, payment_date, billing_address, shipping_address,
                         currency, tax_minor, shipping_minor, total_minor, return_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    ...fieldsOf(input),
    input.returnBy ?? null,
    now,
  ))!;
  await saveParts(db, id, input);
  return id;
}

export async function createOrder(actor: Actor, input: Input): Promise<Order> {
  return getOrder(actor.db, await changeOnce(actor, ['order', input], (current) => insertOrder(current, input)));
}

export async function updateOrder(actor: Actor, id: number, input: Input): Promise<Order> {
  await changeOnce(actor, ['edit order', id, input], (current) => saveOrder(current, id, input));
  return getOrder(actor.db, id);
}

export async function saveOrder(actor: Actor<Queries>, id: number, input: Input): Promise<void> {
  const { db } = actor;
  const current = await getOrder(db, id);
  if (input.version !== undefined && current.version !== input.version) {
    throw fail(409, 'This order changed. Open the order again to see the latest version before editing it.');
  }
  await db.run(
    `UPDATE orders SET seller = ?, order_number = ?, purchase_date = ?, payment_date = ?, billing_address = ?,
                       shipping_address = ?, currency = ?, tax_minor = ?, shipping_minor = ?, total_minor = ?, return_by = ?
     WHERE id = ?`,
    ...fieldsOf(input),
    input.returnBy === undefined ? current.returnBy ?? null : input.returnBy,
    id,
  );
  await saveParts(db, id, input, current.lines);
  await orderHistory(actor, current, await getOrder(db, id));
}

/** The things that arrived stay where they are. */
export async function removeOrder(actor: Actor, store: FileStore, id: number, version?: string): Promise<void> {
  let files: Order['files'] = [];
  await changeOnce(actor, ['remove order', id, version], async (tx) => {
    const { db } = tx;
    const current = await getOrder(db, id);
    if (version !== undefined && current.deleteVersion !== version) throw fail(409, 'This order changed. Check it before deleting it.');
    await orderHistory(tx, current);
    await db.run('DELETE FROM orders WHERE id = ?', id);
    await queueRemovals(db, current.files);
    files = current.files;
  });
  await dropFiles(actor.db, store, files);
}

async function requireLine(db: Queries, order: number, id: number, basis?: string): Promise<OrderLine> {
  const current = await getOrder(db, order);
  if (basis !== undefined && basis !== current.deleteVersion) throw fail(409, 'The order changed. Check what arrived before receiving more.');
  const line = current.lines.find((line) => line.id === id);
  if (!line) throw fail(404, 'That line is not on this order');
  return line;
}

export function requireArrivalKind(line: OrderLine, kind: Arrival['type']) {
  if (line.arrivals.some(({ type }) => type !== kind)) {
    throw fail(409, 'This line already has a different kind of item. Check the order before receiving more.');
  }
}

/** Adds what is linked to a line. Nothing can be on two orders, except something that was bought again. */
export async function arrive({ db, now }: Actor<Queries>, line: OrderLine, thing: string, quantity: number): Promise<number> {
  const open = line.quantity - line.received;
  if (quantity > open) {
    throw fail(409, open === 0 ? `All ${line.quantity} have already arrived` : `Only ${open} of ${line.quantity} are still expected`);
  }
  const arrival = await db.first<{ id: number }>(
    'INSERT INTO arrivals (line, thing_id, quantity, created_at) VALUES (?, ?, ?, ?) RETURNING id',
    line.id, thing, quantity, now,
  );
  return arrival!.id;
}

/** What is used up and arrives again with this line. A name that somebody chose themselves is for something new. */
export function boughtAgain(db: Queries, line: OrderLine, name: string) {
  const { product, description } = line;
  const suggested = [...(product ? [nameFromType(product), product.name] : []), description].map((text) => text.slice(0, MAX_NAME).trim());
  return usedUpLike(db, { name, ...((!name || suggested.includes(name)) && { barcodes: retailNumbers(line), line }) });
}

interface Added {
  /** Only for something that was used up. */
  to?: string | undefined;
  foodLot?: Omit<Lot, 'quantity'> | undefined;
}

export async function addArrived(actor: Actor<Queries>, thing: Thing, quantity: number, { to, foodLot }: Added = {}) {
  if (!thing.lots && !foodLot) return addStock(actor, thing.id, thing.quantity === null && !thing.estimate ? { level: 'plenty', to } : { add: quantity, to });
  if (thing.estimate) throw fail(409, 'Set an exact quantity before tracking lots.');
  const lot = foodLot ?? { number: '', date: '', kind: thing.food ? 'best_by' : 'expires' } as const;
  if (foodLot && !thing.food) await actor.db.run('UPDATE things SET food = 1 WHERE id = ?', thing.id);
  await applyLot(actor, { ...thing, lots: thing.lots ?? [] }, { action: 'stow', lot: { ...lot, quantity: 0 }, amount: quantity, to });
}

/** Turns expected items into real ones, and returns the ID of the thing that they became or were added to. */
export const receive = (
  actor: Actor, order: number, lineId: number, input: z.output<typeof receiveInput>, basis?: string, beforeStock?: (thing: Thing | undefined) => void,
): Promise<string> =>
  changeOnce(actor, ['receive', order, lineId, input], async (actor) => {
    const { db } = actor;
    const line = await requireLine(db, order, lineId, basis);
    requireArrivalKind(line, input.as === 'restock' ? 'consumable' : input.as);
    if (input.as === 'asset') {
      const known = retailNumbers(line).filter(isGtin).map(retailKey);
      for (const number of input.identifiers ?? []) {
        const gtin = pieceLabel(number)?.gtin;
        if (gtin && known.length && !known.includes(gtin)) throw fail(409, 'The barcode on this piece does not match the order line.');
      }
      const chosen = input.product ?? (line.product && { id: line.product.id, partNumbers: [] });
      const id = await addThing(actor, { ...input, product: chosen, type: 'asset' });
      await arrive(actor, line, id, 1);
      const { product } = await getThing(db, id);
      if (line.product && line.product.id !== product?.id) throw fail(409, 'The type on this line changed. Check it before receiving another unit.');
      if (product && !line.product) {
        const before = await getOrder(db, order);
        await db.run('UPDATE order_lines SET product = ? WHERE id = ?', product.id, line.id);
        await orderHistory(actor, before, await getOrder(db, order));
      }
      return id;
    }
    const { quantity } = input;
    if (input.as === 'consumable') {
      const { name, parent } = input;
      const again = await boughtAgain(db, line, name);
      beforeStock?.(again);
      if (again) await addArrived(actor, again, quantity, { to: parent });
      const id = again?.id ?? await addThing(actor, { type: 'consumable', name, parent, quantity });
      await arrive(actor, line, id, quantity);
      return id;
    }
    const thing = await requirePresentItem(db, input.thing);
    if (thing.type !== 'consumable') throw fail(409, `${tagged(thing)} is not a consumable`);
    beforeStock?.(thing);
    await addArrived(actor, thing, quantity, { to: input.to });
    await arrive(actor, line, thing.id, quantity);
    return thing.id;
  });

export const linkThing = (actor: Actor, order: number, lineId: number, id: string, basis?: string): Promise<string> =>
  changeOnce(actor, ['link', order, lineId, id], async (actor) => {
    const { db } = actor;
    const line = await requireLine(db, order, lineId, basis);
    requireArrivalKind(line, 'asset');
    const thing = await getThing(db, id);
    if (thing.type !== 'asset') throw fail(409, `${tagged(thing)} is not an asset`);
    if (await db.first('SELECT 1 FROM arrivals WHERE thing_id = ?', id)) throw fail(409, `${tagged(thing)} already belongs to an order`);
    await arrive(actor, line, id, 1);
    return id;
  });

/** An asset only loses its order. What was added to a consumable is taken out again. */
export const unlinkThing = (actor: Actor, order: number, lineId: number, id: string, expected?: number): Promise<void> =>
  changeOnce(actor, ['unlink', order, lineId, id, expected], async (actor) => {
    const { db } = actor;
    const arrival = (await requireLine(db, order, lineId)).arrivals.find((arrival) => arrival.id === id);
    if (!arrival) throw fail(404, 'That is not linked to this line');
    if (expected !== undefined && expected !== arrival.quantity) {
      throw fail(409, 'The quantity received has changed. Check the order before unlinking it.');
    }
    await db.run('DELETE FROM arrivals WHERE line = ? AND thing_id = ?', lineId, id);
    if (arrival.type !== 'consumable') return;
    const thing = await getThing(db, id);
    requireAvailable(thing);
    if (thing.estimate) {
      const estimate = shiftEstimate(thing.estimate, -arrival.quantity);
      if (!estimate) throw fail(409, 'Check the estimate in Edit before unlinking this quantity.');
      await db.run('UPDATE things SET estimate = ? WHERE id = ?', estimate, id);
      await recordEvent(actor, { type: 'picked', thing: id, from: thing.parent, detail: { take: arrival.quantity, estimate } });
      return;
    }
    if (thing.quantity === null || thing.quantity === 0) return;
    const take = Math.min(thing.quantity, arrival.quantity);
    if (thing.lots) {
      const lot = thing.lots.find(({ number, date }) => !number && !date);
      if (!lot || lot.quantity < take) throw fail(409, 'Move the received quantity to a lot without a number or date in Edit before unlinking.');
      await applyLot(actor, thing, { action: 'take', lot, amount: take }, { unlink: true });
      return;
    }
    const left = thing.quantity - take;
    await db.run('UPDATE things SET quantity = ? WHERE id = ?', left, id);
    await recordEvent(actor, { type: 'picked', thing: id, from: thing.parent, detail: { take, left } });
  });

export const attachOrderFile = (order: number, upload: Pick<Upload, 'name' | 'contentType'>, now: number) =>
  (tx: Queries, id: string, size: number) =>
    tx.first<{ id: string }>(
      `INSERT INTO order_files (id, order_id, name, content_type, size, created_at)
       SELECT ?, id, ?, ?, ?, ? FROM orders WHERE id = ? RETURNING id`,
      id,
      upload.name.slice(0, 200),
      upload.contentType,
      size,
      now,
      order,
    );

export async function addOrderFile(actor: Actor, store: FileStore, order: number, upload: Omit<Upload, 'kind'>): Promise<string> {
  const { db, now } = actor;
  await getOrder(db, order);
  const id = await storeFile(db, store, upload, 'That order does not exist', attachOrderFile(order, upload, now));
  if (upload.contentType.startsWith('image/')) void feedLater(actor, { bites: ['attached'], unlisted: 1 });
  return id;
}

export async function readOrderFile(db: Queries, store: FileStore, order: number, id: string): Promise<Response> {
  const row = await db.first<{ name: string; content_type: string }>(
    'SELECT name, content_type FROM order_files WHERE id = ? AND order_id = ?',
    id,
    order,
  );
  return sendFile(store, id, row);
}

export const deleteOrderFile = (db: Database, store: FileStore, order: number, id: string) =>
  deleteFile(db, store, id, order);
