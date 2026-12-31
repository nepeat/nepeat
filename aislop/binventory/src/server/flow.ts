import { isFnsku, isGtin, pieceLabel, retailKey } from '../shared/amazon.js';
import { parseScan } from '../shared/codes.js';
import type { FlowInput, FlowResult } from '../shared/flow.js';
import { isBoardCode, isNvidiaPart, isProductCode } from '../shared/label-rules.js';
import { holderProblem } from '../shared/move.js';
import { MAX_NAME, nameFromType, nameWithShelf, tagged } from '../shared/names.js';
import { retailNumbers, type OrderLine } from '../shared/orders.js';
import { isGone, type Thing } from '../shared/types.js';
import { isUnitNumberOf, plainNumber, readSerialIn, unitKey } from '../shared/units.js';
import { thingAttributes } from './attributes.js';
import { changeOnce, fail, fingerprint, type Actor } from './context.js';
import { loginRevision } from './factory-login.js';
import { listFiles } from './files.js';
import { recordEvent } from './history.js';
import { addArrived, arrive, boughtAgain, getOrder, requireArrivalKind } from './orders.js';
import { scan, scanNumber } from './search.js';
import type { Queries } from './storage.js';
import { addThing, deleteVersion, findThings, getThing, markRemoved } from './things.js';

type Receipt = {
  status: 'received' | 'restocked' | 'linked';
  thing: string;
  arrival: number;
  flow: string;
  version: string;
  /** How something was that had been used up. */
  used?: Pick<Thing, 'parent' | 'quantity' | 'level' | 'lots' | 'food'>;
};
type Outcome = Receipt | { status: 'existing' | 'duplicate'; thing: string };

const operation = (order: number, digest: string) => ['flow', order, digest];

/** Its bin can be moved and its type can get a number without anything happening to the thing itself. */
async function receiptVersion(db: Queries, received: Thing) {
  const thing = { ...received, path: [], product: received.product && { ...received.product, partNumbers: [] } };
  const files = await listFiles(db, thing.id);
  const attributes = await thingAttributes(db, thing);
  const login = thing.type === 'asset' ? await loginRevision(db, thing.id) : undefined;
  const version = await deleteVersion(db, thing, files, attributes, login);
  const latest = await db.first('SELECT MAX(id) AS event FROM events WHERE thing_id = ?', thing.id);
  return fingerprint([version, latest]);
}

async function receiptThing(db: Queries, receipt: Receipt) {
  const [thing] = await findThings(db,
    't.id = ? AND EXISTS (SELECT 1 FROM arrivals WHERE id = ? AND thing_id = t.id)',
    [receipt.thing, receipt.arrival],
  );
  if (!thing) throw fail(409, 'That receipt is no longer on the order.');
  return thing;
}

/** A barcode can have an S in front of the serial number, and only the other barcodes on the label tell. */
async function requireNoTwin(db: Queries, serialNumber: string) {
  for (const other of [`S${serialNumber}`, ...(/^S.{2}/i.test(serialNumber) ? [serialNumber.slice(1)] : [])]) {
    const twin = (await scanNumber(db, other)).find((thing) => thing.type === 'asset' && isUnitNumberOf(other, thing));
    if (!twin) continue;
    throw fail(409, `${tagged(twin)} has the number ${other}, and barcodes can put an S in front. Skip this if it is the same unit. If not, use Receive with details on the order.`);
  }
}

async function matchingAsset(db: Queries, line: OrderLine, input: Extract<FlowInput, { as: 'asset' }>, host: string) {
  const numbers = [...new Set([input.serialNumber, ...input.identifiers].filter(Boolean))];
  const keys = numbers.map(unitKey);
  if (keys.some(isProductCode) || keys.includes(plainNumber(line.product?.model ?? '')) ||
      numbers.some((text) => isProductCode(text) || isFnsku(text) || isNvidiaPart(text.toUpperCase()) || isBoardCode(text.toUpperCase())) ||
      await db.first(`SELECT 1 FROM part_numbers WHERE plain IN (${keys.map(() => '?').join(', ')})`, ...keys)) {
    throw fail(409, 'That number identifies a product, not one unit. Scan the serial number instead.');
  }
  let match: Thing | undefined;
  for (const text of numbers) {
    const gtin = pieceLabel(text)?.gtin;
    if (gtin) {
      const products = retailNumbers(line).filter(isGtin).map(retailKey);
      if (products.length && !products.includes(gtin)) throw fail(409, 'The barcode on this piece does not match the order line.');
    }
    const label = 'code' in parseScan(text, host);
    if (!label && text.includes('://') && !readSerialIn(text)) throw fail(409, 'That link does not identify a unit. Scan its serial number.');
    const found = await scan(db, text, host);
    if (!found.length && label) throw fail(409, 'That inventory label does not match a current item.');
    for (const thing of found) {
      if (match && match.id !== thing.id) throw fail(409, 'These numbers match more than one item. Check the labels.');
      if (thing.type !== 'asset') throw fail(409, `${tagged(thing)} is not an asset.`);
      match = thing;
    }
  }
  if (input.link && input.link !== match?.id) throw fail(409, 'The asset no longer matches. Scan it again.');
  if (!match && input.serialNumber) await requireNoTwin(db, input.serialNumber);
  return match;
}

export async function receiveFlow(actor: Actor, order: number, input: FlowInput, host: string): Promise<FlowResult> {
  const flow = fingerprint(input);
  const quantity = input.as === 'asset' ? 1 : input.quantity;
  const outcome = await changeOnce<Outcome>(actor, operation(order, flow), async (actor) => {
    const { db } = actor;
    const current = await getOrder(db, order);
    const line = current.lines.find(({ id }) => id === input.line);
    if (!line || input.version !== current.version) throw fail(409, 'The order changed. Open it again before receiving more.');
    if (input.as === 'consumable' && input.received !== undefined && input.received !== line.received) {
      throw fail(409, 'The quantity received has changed. Check what arrived before receiving more.');
    }
    requireArrivalKind(line, input.as);
    const match = input.as === 'asset' ? await matchingAsset(db, line, input, host) : undefined;
    if (match) {
      const problem = holderProblem(await getThing(db, input.parent));
      if (problem) throw fail(409, problem.text);
      if (await db.first('SELECT 1 FROM arrivals WHERE thing_id = ?', match.id)) return { status: 'duplicate', thing: match.id };
      if (isGone(match.state)) throw fail(409, `${tagged(match)} is recorded as gone. If it is back, move it into a bin first.`);
      if (line.received >= line.quantity) throw fail(409, `All ${line.quantity} have already arrived`);
      if (line.product && match.product && match.product.id !== line.product.id) {
        throw fail(409, `${tagged(match)} is a different type from this line.`);
      }
      if (input.as === 'asset' && !input.link) return { status: 'existing', thing: match.id };
    }
    const name = line.product ? nameFromType(line.product) : line.description.slice(0, MAX_NAME).trim();
    const foodLot = input.as === 'consumable' ? input.foodLot : undefined;
    const found = input.as === 'consumable' ? await boughtAgain(db, line, name) : undefined;
    // Plenty, low or out has no place for a lot.
    const again = foodLot && found?.quantity === null ? undefined : found;
    if (again) await addArrived(actor, again, quantity, { to: input.parent, foodLot });
    const id = match?.id ?? again?.id ?? await addThing(actor, {
      type: input.as,
      parent: input.parent,
      name,
      product: input.as === 'asset' && line.product ? { id: line.product.id, partNumbers: [] } : null,
      ...(input.as === 'asset' ? { serialNumber: input.serialNumber, identifiers: input.identifiers } : { quantity }),
      ...(foodLot && { food: true, lots: [{ ...foodLot, quantity }] }),
    });
    const arrival = await arrive(actor, line, id, quantity);
    const version = await receiptVersion(db, match ?? await getThing(db, id));
    const { parent, quantity: before = null, level = null, lots, food } = again ?? {};
    return {
      status: match ? 'linked' : again ? 'restocked' : 'received', thing: id, arrival, flow, version,
      ...(again && { used: { parent: parent ?? null, quantity: before, level, ...(lots && { lots }), ...(food && { food }) } }),
    };
  }, (outcome) => 'arrival' in outcome);

  const thing = 'arrival' in outcome ? await receiptThing(actor.db, outcome) : await getThing(actor.db, outcome.thing);
  const parent = thing.path.at(-1);
  return {
    status: outcome.status,
    thing: { id: thing.id, code: thing.code, name: thing.name },
    parent: parent ? { id: parent.id, code: parent.code, name: nameWithShelf({ ...parent, path: thing.path.slice(0, -1) }) } : null,
    serialNumber: thing.serialNumber,
    quantity,
  };
}

export const undoFlow = (actor: Actor, order: number, requestId: string): Promise<void> =>
  changeOnce(actor, ['undo flow', order, requestId], async (actor) => {
    const { db } = actor;
    const saved = await db.first<{ fingerprint: string; result: string }>(
      'SELECT fingerprint, result FROM saved_requests WHERE actor = ? AND request_id = ?',
      actor.userId, requestId,
    );
    const receipt = saved && JSON.parse(saved.result) as Receipt | null;
    if (!receipt || !['received', 'restocked', 'linked'].includes(receipt.status) ||
        saved.fingerprint !== fingerprint(operation(order, receipt.flow))) {
      throw fail(409, 'That request did not receive anything on this order.');
    }
    const thing = await receiptThing(db, receipt);
    if (await receiptVersion(db, thing) !== receipt.version) throw fail(409, 'This item changed since it arrived. Check it before unlinking it.');
    await db.run('DELETE FROM arrivals WHERE id = ?', receipt.arrival);
    if (receipt.status === 'received') await markRemoved(actor, thing, 'previous');
    if (receipt.used) {
      const { parent, quantity, level, lots, food } = receipt.used;
      const [last] = parent ? await findThings(db, 't.id = ?', [parent]) : [];
      await db.run('UPDATE things SET parent_id = ?, quantity = ?, level = ?, stock_lots = ?, food = ? WHERE id = ?',
        last?.id ?? null, quantity, level, lots ? JSON.stringify(lots) : null, Number(food ?? false), thing.id);
      await recordEvent(actor, { type: 'picked', thing: thing.id, from: thing.parent, restores: 'previous', detail: level ? { level } : { take: thing.quantity ?? 0, left: 0 } });
    }
  });
