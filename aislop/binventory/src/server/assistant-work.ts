import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { asin, isGtin, pieceLabel, retailKey } from '../shared/amazon.js';
import { flowInput } from '../shared/flow.js';
import { quantityInput } from '../shared/inputs.js';
import { MAX_NAME } from '../shared/names.js';
import { orderInput, orderLineFields, receiveInput, retailNumbers, type Order } from '../shared/orders.js';
import { pickAddition, pickChange, pickName, type PickList } from '../shared/picks.js';
import { isUsedUp } from '../shared/types.js';
import { batch, code, entered, id, noTwins, page, photo, save, situation, tool } from './assistant-tool.js';
import { attachPhoto } from './assistant-uploads.js';
import { fail } from './context.js';
import { receiveFlow, undoFlow } from './flow.js';
import { createOrder, getOrder, listOrders, receive } from './orders.js';
import { addPicks, changePick, pickList, pickLists, previewPicks } from './picks.js';
import { getThing, namedId } from './things.js';

function orderView(order: Order, url: string, offset = 0) {
  const { id, seller, orderNumber, purchaseDate, returnBy, currency, taxMinor, shippingMinor, fees, totalMinor } = order;
  return {
    id, seller, orderNumber, purchaseDate, returnBy, currency, taxMinor, shippingMinor, fees, totalMinor, url: `${url}/orders/${id}`,
    lines: order.lines.slice(offset, offset + 50).map(({ id, description, quantity, received, product, unitMinor, lineMinor }) => ({
      id, description, quantity, received, product: product?.name, productId: product?.id, partNumbers: product?.partNumbers, unitMinor, lineMinor,
    })),
    more: order.lines.length > offset + 50,
    receipts: order.files.slice(0, 20).map((file) => ({ name: file.name, url: `${url}/api/orders/${id}/files/${file.id}` })),
  };
}

const orders = tool('orders', 'read', 'List orders or open one to find its line IDs, quantities received and receipt links.', z.strictObject({
  order: id.optional(), ...page,
}), async ({ actor: { db }, publicUrl }, { order, offset }) => {
  if (order) return { data: orderView(await getOrder(db, order), publicUrl, offset) };
  const { rows, total } = await listOrders(db, offset + 20);
  return { data: { orders: rows.slice(offset).map((row) => ({ ...row, url: `${publicUrl}/orders/${row.id}` })), more: total > offset + 20 } };
});

const fields = orderInput.shape;
const line = orderLineFields.omit({ id: true }).extend({
  unitMinor: orderLineFields.shape.unitMinor.default(null),
  lineMinor: orderLineFields.shape.lineMinor.default(null),
  productId: orderLineFields.shape.productId.default(null),
}).strict();
const order = tool('order', 'write', 'Enter a purchase and optional uploaded receipts. Include printed ASINs or UPCs in line descriptions. Give amounts in minor units and include currency.', z.strictObject({
  seller: fields.seller.default(null), orderNumber: fields.orderNumber.default(null),
  purchaseDate: fields.purchaseDate.default(null), paymentDate: fields.paymentDate.default(null), returnBy: fields.returnBy,
  billingAddress: fields.billingAddress.default(null), shippingAddress: fields.shippingAddress.default(null),
  currency: fields.currency.default(null), taxMinor: fields.taxMinor.default(null), shippingMinor: fields.shippingMinor.default(null),
  totalMinor: fields.totalMinor.default(null), fees: fields.fees.default([]), lines: batch(line),
  receipts: z.array(photo).max(10).default([]), ...save,
}), async ({ actor, tokenId, publicUrl }, { receipts, ...input }) => {
  if (input.seller && input.purchaseDate && (await listOrders(actor.db)).rows.some((old) =>
    old.seller === input.seller && old.purchaseDate === input.purchaseDate && (!input.orderNumber || old.orderNumber === input.orderNumber),
  )) throw fail(409, 'A purchase from this seller on this day already exists. Check orders first.');
  const created = await createOrder(actor, orderInput.parse(input));
  const attached = [];
  for (const { upload, name } of receipts) attached.push(await attachPhoto(actor, tokenId, created.id, upload, name));
  return { data: { ...orderView(await getOrder(actor.db, created.id), publicUrl), attached } };
});

const asset = receiveInput.options[0].omit({ parent: true, type: true }).extend({ as: z.literal('asset').default('asset') }).strict();
const delivery = z.union([
  asset,
  receiveInput.options[1].omit({ parent: true }).strict(),
  receiveInput.options[2].omit({ to: true }).extend({ thing: code }).strict(),
  z.strictObject({ as: z.literal('scan'), serialNumber: flowInput.options[0].shape.serialNumber.default(''),
    identifiers: flowInput.options[0].shape.identifiers.default([]) }),
]);

function lineFor(order: Order, productCode: string) {
  const key = retailKey(productCode);
  const matches = order.lines.filter((line) => retailNumbers(line).some((value) => retailKey(value) === key));
  if (matches.length !== 1) throw fail(409, 'That product code does not identify just one line. Give the line ID instead.');
  return matches[0]!.id;
}

const receiveDelivery = tool('receive', 'write',
  'Receive one order line by ID or productCode (ASIN, Amazon link or GTIN). Default asset takes product.partNumbers and details; scan uses quick receiving with undo. Put Transparency labels in identifiers, not serialNumber. Use consumable for new stock or restock with a thing code.',
  z.strictObject({
    order: id, line: id.optional(), place: code.optional(), things: batch(delivery).optional(),
    productCode: z.string().trim().max(4000).refine((text) => asin(text) || isGtin(text), 'Give an ASIN or GTIN.').optional(),
    undo: batch(z.uuid()).optional().describe('Quick receipt IDs from this assistant, instead of line, place and things.'), ...save,
  }), async ({ actor, publicUrl, tokenId }, { order, line, productCode, place, things, undo }) => {
    const { db } = actor;
    const receiptKey = (receipt: string) => `assistant-flow:${tokenId}:${receipt}`;
    if (undo) {
      if (things || line || productCode || place) throw fail(400, 'Send only order and undo.');
      for (const receipt of undo) await undoFlow(actor, order, receiptKey(receipt));
      return { data: { order, undone: undo, result: orderView(await getOrder(db, order), publicUrl) } };
    }
    if (!things) throw fail(400, 'Give the things that arrived.');
    const before = await getOrder(db, order);
    if (line && productCode) throw fail(400, 'Give a line ID or a product code, not both.');
    const labels = things.flatMap((item) => item.as === 'asset' || item.as === 'scan' ? item.identifiers ?? [] : []);
    const codes = new Set(labels.flatMap((text) => pieceLabel(text)?.gtin ?? []));
    const number = productCode ?? (codes.size === 1 ? [...codes][0] : undefined);
    if (!line && number) line = lineFor(before, number);
    if (!line) throw fail(400, 'Give the order line ID or product code.');
    await noTwins(db, things.filter((item) => item.as === 'asset'));
    const into = place && await getThing(db, await namedId(db, place));
    const parent = into && into.id;
    const received = [];
    const expected = before.lines.find((row) => row.id === line);
    // The names that the page for receiving suggests.
    const suggested = (expected?.product?.name ?? expected?.description ?? '').slice(0, MAX_NAME).trim();
    const basis: unknown[] = [before.version, line, expected?.received, into && situation(into)];
    for (const item of things) {
      if (item.as !== 'restock' && !parent) throw fail(400, 'Give a place for the delivery.');
      if (item.as === 'scan') {
        const receipt = randomUUID();
        const input = flowInput.parse({ ...item, as: 'asset', parent, line, version: (await getOrder(db, order)).version });
        const result = await receiveFlow({ ...actor, requestId: receiptKey(receipt) }, order, input, new URL(publicUrl).host);
        if (result.status === 'duplicate') throw fail(409, `${result.thing.code} was already received. This is the same piece.`);
        if (result.status !== 'received') throw fail(409, `Check existing item ${result.thing.code} before receiving.`);
        received.push({ ...entered(await getThing(db, result.thing.id), publicUrl), receipt });
        continue;
      }
      const stock = item.as === 'restock' && await getThing(db, await namedId(db, item.thing));
      const isTyped = item.as === 'asset' && (item.product || expected?.product);
      const name = item.as === 'restock' || isTyped ? undefined : item.name || suggested;
      const input = receiveInput.parse(stock ? { ...item, thing: stock.id, ...(isUsedUp(stock) && parent && { to: parent }) } : { ...item, parent, ...(name && { name }) });
      const id = await receive(actor, order, line, input, undefined, (previous) => {
        basis.push(previous ? [situation(previous), previous.food] : null);
      });
      received.push(entered(await getThing(db, id), publicUrl));
    }
    const progress = (await getOrder(db, order)).lines.find((row) => row.id === line)!;
    return { data: { order, line, received, arrived: progress.received, expected: progress.quantity }, basis };
  });

function listView(list: PickList, url: string, offset = 0) {
  return {
    id: list.id, name: list.name, revision: list.revision, closed: list.closedAt !== null, url: `${url}/picks/${list.id}`,
    entries: list.entries.slice(offset, offset + 50).map(({ thing, name, requested, gathered, revision, markedBy }) => ({
      name, code: thing?.code, place: thing && !isUsedUp(thing) ? thing.path.at(-1)?.code : undefined, requested, gathered, revision, markedBy,
    })),
    more: list.entries.length > offset + 50,
  };
}

const picks = tool('picks', 'read', 'List pick lists, or open a list to get entry revisions for marks and the list revision for finishing.', z.strictObject({
  list: id.optional(), ...page,
}), async ({ actor: { db }, publicUrl }, { list, offset }) => {
  if (list) return { data: listView(await pickList(db, list), publicUrl, offset) };
  const all = await pickLists(db);
  return { data: { lists: all.slice(offset, offset + 20).map(({ id, name, gathered, total, closedAt }) => ({
    id, name, gathered, total, closedAt, url: `${publicUrl}/picks/${id}`,
  })), more: all.length > offset + 20 } };
});

const pickAction = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('mark'), code, revision: id, quantity: quantityInput.nullable() }),
  z.strictObject({ kind: z.literal('finish'), revision: id, action: z.union([
    z.strictObject({ kind: z.enum(['nothing', 'in_use']) }), z.strictObject({ kind: z.literal('move'), to: code }),
  ]) }),
  z.strictObject({ kind: z.literal('undo'), revision: id }),
  z.strictObject({ kind: z.literal('rename'), revision: id, name: pickName }),
  z.strictObject({ kind: z.literal('close'), revision: id }),
]);
const pick = tool('pick', 'write',
  'Create or extend a list using target and items. Or supply list and change: mark (null undoes), rename, close, finish gathered items, or undo finish.',
  z.strictObject({
    target: pickAddition.shape.target.optional(), items: batch(z.strictObject({ code, quantity: quantityInput.min(1).default(1) })).optional(),
    list: id.optional(), change: pickAction.optional(), ...save,
  }), async ({ actor, publicUrl }, { target, items, list, change }) => {
    const { db } = actor;
    if (target && items && !list && !change) {
      const additions = [];
      for (const item of items) additions.push({ id: await namedId(db, item.code), quantity: item.quantity });
      const basis = 'id' in target && (await pickList(db, target.id)).revision;
      const created = await addPicks(actor, pickAddition.parse({ target, items: additions }));
      return { data: listView(await pickList(db, created.id), publicUrl), basis };
    }
    if (!list || !change || target || items) throw fail(400, 'Give target and items, or list and change.');
    const { kind, revision } = change;
    let lines: string[] | undefined;
    let basis: string | undefined;
    if (kind === 'finish') {
      const action = change.action.kind === 'move' ? { kind: 'move' as const, to: await namedId(db, change.action.to) } : change.action;
      const plan = await previewPicks(db, list, revision, action);
      lines = plan.lines;
      basis = plan.version;
      await changePick(actor, list, pickChange.parse({ kind, revision, action, version: plan.version }));
    } else if (kind === 'mark') {
      await changePick(actor, list, pickChange.parse({ kind, revision, id: await namedId(db, change.code), quantity: change.quantity }));
    } else {
      if (kind === 'undo') {
        const last = (await pickList(db, list)).finishes[0];
        if (!last || last.action.kind === 'for_sale' || last.action.kind === 'lend') throw fail(400, 'Use the app for that finish.');
        lines = last.lines;
      }
      await changePick(actor, list, pickChange.parse(change));
    }
    return { data: { ...listView(await pickList(db, list), publicUrl), change, lines }, basis };
  });

export const orderTools = [orders, order, receiveDelivery];
export const pickTools = [picks, pick];
