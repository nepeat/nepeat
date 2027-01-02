import type { GatherAction, Gathered, GatherPreview } from '../shared/gather.js';
import { lotLabel } from '../shared/lots.js';
import { destinationProblem, sourceProblem } from '../shared/move.js';
import { fullName, nameOfPlace, tagged } from '../shared/names.js';
import { isGone, isPlaceType, type Thing } from '../shared/types.js';
import { fail, fingerprint, type Actor } from './context.js';
import { recordEvent } from './history.js';
import { requireWriter } from './households.js';
import { requireAvailable } from './loan-items.js';
import { borrowerOf, lend, lendable, undoLoan } from './loans.js';
import type { Queries } from './storage.js';
import { applyLiquidation, applyPick, comeBack, findThings, getThing, MISSES, moveTo, placeDrawer, putBackInCase } from './things.js';

type Before = Pick<Thing, 'id' | 'parent' | 'state' | 'sighting' | 'lastSeenAt' | 'quantity' | 'drawer' | 'compartment'>;
export type GatherReceipt = { kind: GatherAction['kind']; before: Before[]; after: string };

async function revision(db: Queries, things: Thing[], moving: boolean) {
  if (!things.length) return fingerprint([]);
  const ids = things.map(({ id }) => id);
  const rows = await db.all(
    `WITH RECURSIVE affected(id) AS (
       SELECT id FROM things WHERE id IN (${ids.map(() => '?').join(', ')})
       ${moving ? 'UNION SELECT t.id FROM things t JOIN affected a ON t.parent_id = a.id' : ''}
     )
     SELECT t.*, (SELECT MAX(id) FROM events WHERE thing_id = t.id) AS latest,
       (SELECT revision FROM factory_logins WHERE thing_id = t.id) AS login_revision,
       (SELECT string_agg(id, ',' ORDER BY id) FROM files WHERE thing_id = t.id) AS files,
       (SELECT string_agg(value, '\n' ORDER BY value) FROM identifiers WHERE thing_id = t.id) AS identifiers
     FROM things t JOIN affected a ON t.id = a.id ORDER BY t.id`,
    ...ids,
  );
  return fingerprint([things.map(({ id, path }) => [id, path]), rows]);
}

async function plan(db: Queries, items: Gathered[], action: GatherAction) {
  if (action.kind === 'for_sale') requireWriter();
  if (action.kind === 'nothing') {
    const lines = items.map(({ thing, quantity }) => `${quantity} × ${fullName(thing)} · No inventory change.`);
    return { changes: [], lines, version: fingerprint([action, items]) };
  }
  const destination = action.kind === 'move' ? await getThing(db, action.to) : null;
  const borrower = action.kind === 'lend' && await borrowerOf(db, action);
  const selected = new Set(items.map(({ thing }) => thing.id));
  if (selected.size !== items.length) throw fail(409, 'Include each thing only once.');
  const changes: Gathered[] = [];
  const lines: string[] = [];
  for (const item of items) {
    const { thing, quantity } = item;
    const name = fullName(thing);
    requireAvailable(thing);
    if (isGone(thing.state)) throw fail(409, `${name} is already gone.`);
    if (thing.type === 'consumable' && thing.quantity === null) {
      throw fail(409, `${name} has a stock level, not a quantity. Open it to change the level.`);
    }
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > (thing.quantity ?? 1)) {
      throw fail(409, `Check the quantity of ${name}. There are not that many available.`);
    }
    if (thing.quantity !== null && quantity < thing.quantity && action.kind !== 'in_use' && action.kind !== 'lend') {
      throw fail(409, `${name}: you gathered ${quantity} of ${thing.quantity}. Only the whole stock can move or go on To sell.`);
    }
    const what = thing.quantity === null ? name : `all ${quantity} of ${name}`;
    const label = thing.quantity === null ? name : `${quantity} × ${name}`;
    if (destination || action.kind === 'lend') {
      const ancestor = thing.path.find(({ id }) => selected.has(id));
      if (ancestor) {
        if (thing.quantity !== null && quantity < thing.quantity) throw fail(409, `All of ${name} goes along inside ${tagged(ancestor)}. Check the quantity first.`);
        lines.push(`${label} stays inside ${tagged(ancestor)}.`);
        continue;
      }
    }
    if (action.kind === 'lend') {
      await lendable(db, thing);
      const lot = thing.lots?.find((entry) => entry.quantity >= quantity);
      if (thing.lots && !lot) throw fail(409, `Choose a quantity from a single lot of ${name}.`);
      lines.push(`Lend ${label}${lot ? ` (${lotLabel(lot)})` : ''}${thing.contentCount ? ' and everything inside' : ''} to ${borrower}.`);
    } else if (destination) {
      const problem = sourceProblem(thing) ?? destinationProblem(thing, destination);
      if (problem) throw fail(409, problem.text);
      const from = nameOfPlace(thing.path);
      lines.push(`Move ${what}${thing.contentCount ? ' and everything inside' : ''}${from ? ` from ${from}` : ''} to ${fullName(destination)}.`);
    } else if (isPlaceType(thing.type)) {
      throw fail(409, `${name} is a place. Move it or choose the items inside instead.`);
    } else if (action.kind === 'in_use' && thing.quantity !== null) {
      if (thing.lots) throw fail(409, `Open ${name} and choose a lot to take from.`);
      lines.push(`Take ${quantity} of ${name}, leaving ${thing.quantity - quantity}.`);
    } else if (thing.state === action.kind) {
      lines.push(`${label} is already ${action.kind === 'in_use' ? 'in use' : 'on To sell'}.`);
      continue;
    } else {
      lines.push(action.kind === 'in_use' ? `Mark ${name} in use.` : `Put ${what} on To sell.`);
    }
    changes.push(item);
  }
  const current = await revision(db, items.map(({ thing }) => thing), action.kind === 'move' || action.kind === 'lend');
  const version = fingerprint([action, borrower, destination, items.map(({ quantity }) => quantity), current]);
  return { changes, lines, version };
}

export async function previewGather(db: Queries, items: Gathered[], action: GatherAction): Promise<GatherPreview> {
  const { lines, version } = await plan(db, items, action);
  return { lines, version };
}

const readThings = (db: Queries, ids: string[]) =>
  ids.length ? findThings(db, `t.id IN (${ids.map(() => '?').join(', ')})`, ids, 't.id') : [];

export async function finishGather(
  actor: Actor<Queries>, items: Gathered[], action: GatherAction, version: string,
): Promise<{ receipt: GatherReceipt; lines: string[] }> {
  const planned = await plan(actor.db, items, action);
  if (planned.version !== version) throw fail(409, 'The inventory changed. Check the preview again before finishing.');
  const before: Before[] = [];
  for (const { thing, quantity } of planned.changes) {
    const { id, parent, state, sighting, lastSeenAt } = thing;
    before.push({ id, parent, state, sighting, lastSeenAt, quantity: thing.quantity, ...(thing.drawer && { drawer: thing.drawer }), ...(thing.compartment && { compartment: thing.compartment }) });
    if (action.kind === 'lend') {
      const { borrower, member, due, note } = action;
      const lot = thing.lots?.find((entry) => entry.quantity >= quantity);
      await lend(actor, thing, { borrower, member, due, note, ...(thing.quantity !== null && { quantity }), ...(lot && { lot: { ...lot } }) });
    }
    if (action.kind === 'move') await moveTo(actor, thing, action.to);
    if (action.kind === 'in_use') await applyPick(actor, thing, thing.quantity === null ? { inUse: true } : { take: quantity });
    if (action.kind === 'for_sale') {
      await applyLiquidation(actor, thing, { state: 'for_sale', currency: thing.soldCurrency, priceCents: null, on: null });
    }
  }
  const changed = await readThings(actor.db, before.map(({ id }) => id));
  const after = await revision(actor.db, changed, action.kind === 'move' || action.kind === 'lend');
  return { receipt: { kind: action.kind, before, after }, lines: planned.lines };
}

export async function undoGather(actor: Actor<Queries>, { kind, before, after }: GatherReceipt): Promise<void> {
  const { db } = actor;
  if (kind === 'for_sale') requireWriter();
  const changed = await readThings(db, before.map(({ id }) => id));
  if (after !== await revision(db, changed, kind === 'move' || kind === 'lend')) {
    throw fail(409, 'Something changed since you finished. Check the inventory before putting it back.');
  }
  if (kind === 'lend') {
    for (const thing of changed) {
      if (!thing.loan) throw fail(409, 'This loan has changed. Open the item again.');
      await undoLoan(actor, thing, thing.loan.id);
    }
    return;
  }
  const current = new Map(changed.map((thing) => [thing.id, thing]));
  const parents = new Set(before.flatMap(({ parent }) => kind === 'move' && parent ? [parent] : []));
  const places = new Map((await readThings(db, [...parents])).map((thing) => [thing.id, thing]));
  for (const { id, parent, state, sighting, lastSeenAt, quantity, drawer, compartment } of before) {
    const thing = current.get(id)!;
    if (parent && parent !== thing.parent) {
      const destination = places.get(parent);
      if (!destination) throw fail(409, `The old place of ${tagged(thing)} is gone.`);
      const problem = destinationProblem(thing, destination);
      if (problem) throw fail(409, problem.text);
    }
    const taken = quantity !== null && thing.quantity !== null ? quantity - thing.quantity : 0;
    if (taken && thing.quantity === 0 && parent) await comeBack(db, thing, parent);
    await db.run(
      'UPDATE things SET parent_id = ?, state = ?, misses = ?, last_seen_at = ?, quantity = ? WHERE id = ?',
      parent, state, MISSES[sighting], taken ? Math.max(actor.now, thing.lastSeenAt + 1) : lastSeenAt, quantity, id,
    );
    if (kind === 'move' && (parent !== thing.parent || state === thing.state)) {
      if (drawer && parent) await placeDrawer(db, thing, parent, drawer);
      await putBackInCase(db, id, parent, compartment);
      await recordEvent(actor, { type: 'moved', thing: id, from: thing.parent, to: parent, restores: 'previous', detail: { ...(drawer && { toDrawer: drawer }), ...(compartment && { toCompartment: compartment }) } });
    }
    if (taken) {
      await recordEvent(actor, { type: 'restocked', thing: id, to: parent, restores: 'previous', detail: { add: taken, left: quantity! } });
    } else if (state !== thing.state) {
      if (state === 'in_use') await recordEvent(actor, { type: 'picked', thing: id, from: parent, restores: 'previous', detail: { state } });
      else if (kind === 'for_sale' || state === 'for_sale') {
        await recordEvent(actor, { type: 'liquidated', thing: id, from: parent, restores: 'previous', detail: { state } });
      } else {
        await recordEvent(actor, { type: parent ? 'stowed' : 'moved', thing: id, to: parent, restores: 'previous' });
      }
    }
  }
}
