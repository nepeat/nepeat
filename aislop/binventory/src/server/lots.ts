import { codeOf } from '../shared/codes.js';
import type { Disposal, ThingPatch } from '../shared/inputs.js';
import { lastDay, lotKey, lotStatus, totalOf, type Lot, type LotChange, type LotRestock } from '../shared/lots.js';
import { tagged } from '../shared/names.js';
import { isGone, isUsedUp, type EventDetail, type EventType, type Thing, type ThingType } from '../shared/types.js';
import { changeOnce, fail, type Actor } from './context.js';
import { recordEvent } from './history.js';
import { requireOwn, requireWriter } from './households.js';
import type { Queries } from './storage.js';
import { comeBack, countOf, findThings, MISSES, requirePresentItem, someAgain } from './things.js';
import { stockOf, usedUpBy } from './used-up.js';

/** What was lent is off the count of its lot, so the rest that stayed is still here. Inside something lent, nothing stayed. */
const ACTIVE = `stock_lots IS NOT NULL AND removed_at IS NULL AND state NOT IN ('sold', 'given_away', 'thrown_out')
  AND NOT EXISTS (SELECT 1 FROM loan_items l WHERE l.thing_id = things.id AND l.remaining IS NULL)`;
const changed = () => fail(409, 'This lot changed. Check the latest count and place before trying again.');

function byDate(a: Lot, b: Lot) {
  const first = lastDay(a.date) || 'z';
  const second = lastDay(b.date) || 'z';
  return first < second ? -1 : first > second ? 1 : 0;
}

function checked(lots: Lot[]) {
  if (lots.length > 200) throw fail(409, 'Keep at most 200 lots per item. Remove empty lots in Edit.');
  if (totalOf(lots) > 1_000_000) throw fail(409, 'The new quantity would be too large.');
  if (new Set(lots.map(lotKey)).size !== lots.length) throw fail(409, 'Combine lots with the same number and date.');
  return lots.sort(byDate);
}

export function stockLots(type: ThingType, patch: Pick<ThingPatch, 'food' | 'quantity' | 'level' | 'lots'>, current?: Thing) {
  const food = patch.food ?? current?.food ?? false;
  const lots = patch.lots === undefined ? current?.lots : patch.lots;
  if (food && !lots) throw fail(409, 'Count food by lot, even without a date.');
  if (!lots) return { food: 0, json: null };
  if (type !== 'consumable') throw fail(409, 'Only consumables can have lots.');
  const quantity = totalOf(checked(lots));
  if (patch.level || (patch.quantity !== undefined && patch.quantity !== quantity)) {
    throw fail(409, 'The quantity must be the sum of the lots. Open the item to count each lot.');
  }
  return { food: Number(food), json: JSON.stringify(lots), quantity, lots };
}

export function readLots(row: { stock_lots: string | null; food: number; state: Thing['state'] }) {
  if (!row.stock_lots) return {};
  const lots = JSON.parse(row.stock_lots) as Lot[];
  const firstDate = !isGone(row.state) && lots.find((lot) => lot.quantity && lot.date);
  return { lots, ...(row.food && { food: true }), ...(firstDate && { firstDate }) };
}

interface DatedItem {
  item: string;
  parent_id: string;
  stock_lots: string;
}

function markFirst(place: Thing, first: Lot) {
  if (!place.firstDate || byDate(first, place.firstDate) < 0) place.firstDate = first;
}

function markDates(place: Thing, row: DatedItem) {
  const lots = JSON.parse(row.stock_lots) as Lot[];
  const first = lots.find((lot) => lot.quantity && lot.date);
  if (!first) return;
  markFirst(place, first);
  if (place.id === row.parent_id) {
    const code = codeOf({ type: 'consumable', id: row.item });
    for (const lot of lots) {
      if (lot.quantity && lot.date) (place.directDates ??= []).push({ code, date: lot.date });
    }
  }
  return first;
}

export async function markAllPlaces(db: Queries, places: ReadonlyMap<string, Thing>) {
  if (!places.size) return;
  const rows = await db.all<DatedItem>(
    `SELECT id AS item, parent_id, stock_lots FROM things WHERE ${ACTIVE} AND parent_id IS NOT NULL ORDER BY id`,
  );
  for (const row of rows) {
    const place = places.get(row.parent_id);
    if (!place) continue;
    const first = markDates(place, row);
    if (!first) continue;
    for (const ancestor of place.path) markFirst(places.get(ancestor.id)!, first);
  }
}

export async function markPlaces(db: Queries, things: Thing[]) {
  const places = new Map(things.filter((thing) => thing.holdsThings).map((thing) => [thing.id, thing]));
  if (!places.size) return;
  const ids = [...places.keys()];
  const rows = await db.all<DatedItem & { id: string }>(
    `WITH RECURSIVE inside(id, item) AS (
       SELECT parent_id, id FROM things WHERE parent_id IN (${ids.map(() => '?').join(', ')})
       UNION
       SELECT i.id, t.id FROM inside i JOIN things t ON t.parent_id = i.item
     ) SELECT i.id, i.item, parent_id, stock_lots FROM inside i JOIN things ON things.id = i.item
       WHERE ${ACTIVE} ORDER BY i.id, i.item`,
    ...ids,
  );
  for (const row of rows) markDates(places.get(row.id)!, row);
}

export async function dateCounts(db: Queries, day: string) {
  const counts = { past: 0, soon: 0 };
  for (const { stock_lots } of await db.all<{ stock_lots: string }>(`SELECT stock_lots FROM things WHERE ${ACTIVE}`)) {
    for (const lot of JSON.parse(stock_lots) as Lot[]) {
      const status = lotStatus(lot, day);
      if (status) counts[status]++;
    }
  }
  return counts;
}

export async function applyLot(
  actor: Actor<Queries>, thing: Thing, { action, lot, amount, to }: LotChange, { restores, unlink = false }: { restores?: number; unlink?: boolean } = {},
) {
  if (!thing.lots) throw fail(409, 'This item is not counted by lot.');
  const lots = [...thing.lots];
  const index = lots.findIndex((each) => lotKey(each) === lotKey(lot));
  const found = lots[index];
  // Another date or lot number says more than how many there are.
  if (!found || action === 'discard') requireWriter();
  if (action !== 'stow' && found?.quantity !== lot.quantity) throw changed();
  if (!found && lot.quantity && !restores) throw changed();
  const adding = action === 'stow';
  const quantity = action === 'count' ? amount : (found?.quantity ?? 0) + (adding ? amount : -amount);
  if (quantity < 0) throw fail(409, 'There are not that many left in this lot.');
  lots[found ? index : lots.length] = { ...lot, quantity };
  const left = totalOf(checked(lots));
  const place = left > 0 ? await comeBack(actor.db, thing, to) : thing.parent;
  const seenAt = Math.max(actor.now, thing.lastSeenAt + 1);
  if (unlink) {
    await actor.db.run('UPDATE things SET stock_lots = ?, quantity = ? WHERE id = ?', JSON.stringify(lots), left, thing.id);
  } else {
    await actor.db.run(
      'UPDATE things SET stock_lots = ?, quantity = ?, misses = 0, last_seen_at = ? WHERE id = ?',
      JSON.stringify(lots), left, seenAt, thing.id,
    );
  }
  const type = restores ? 'restored' : ({ stow: 'restocked', take: 'picked', count: 'counted', discard: 'discarded' } as const)[action];
  return recordEvent(actor, {
    type, thing: thing.id, ...(adding ? { ...(place !== thing.parent && { from: thing.parent }), to: place } : { from: thing.parent }), ...(restores && { restores }),
    detail: {
      lot: { ...lot, quantity: amount }, lotLeft: quantity, left, ...(left === 0 && usedUpBy(thing)),
      ...(action === 'count' && quantity !== found!.quantity && { previousLot: found!.quantity, ...(left > 0 && { was: { ...stockOf(thing), at: seenAt } }) }),
      ...(action === 'take' && { take: amount }),
      ...(adding && { add: amount }),
      ...((action === 'discard' || restores) && { place: thing.path.map(({ name }) => name).join(' › ') }),
    },
  });
}

export const changeLot = (actor: Actor, id: string, input: LotChange) =>
  changeOnce(actor, ['lot', id, input], async (actor) => {
    const thing = await requirePresentItem(actor.db, id);
    if (input.action === 'count' && !input.amount && !input.lot.quantity && isUsedUp(thing) &&
        thing.lots?.some((lot) => lotKey(lot) === lotKey(input.lot))) return 0;
    await applyLot(actor, thing, input);
    const taken = input.action === 'count' ? input.lot.quantity - input.amount : input.amount;
    return input.action !== 'stow' && taken === thing.quantity ? Math.max(actor.now, thing.lastSeenAt + 1) : 0;
  });

function withAdded(lots: Lot[], added: Lot[]) {
  const all = [...lots];
  for (const lot of added) {
    const index = all.findIndex((each) => lotKey(each) === lotKey(lot));
    const found = all[index];
    all[found ? index : all.length] = { ...lot, quantity: (found?.quantity ?? 0) + lot.quantity };
  }
  return checked(all);
}

/** Answers with the time that `undoRestock` wants. */
export const restockLots = (actor: Actor, id: string, input: LotRestock) =>
  changeOnce(actor, ['lot', id, input], async (actor) => {
    requireWriter();
    const thing = await requirePresentItem(actor.db, id);
    if (!isUsedUp(thing)) throw someAgain(thing);
    const { parent, quantity, level, food, lots, sighting } = thing;
    const all = withAdded(lots ?? [], input.lots);
    const place = await comeBack(actor.db, thing, input.to);
    const stowedAt = Math.max(actor.now, thing.lastSeenAt + 1);
    await actor.db.run(
      'UPDATE things SET stock_lots = ?, food = ?, quantity = ?, level = NULL, misses = 0, last_seen_at = ? WHERE id = ?',
      JSON.stringify(all), Number(food || input.food), totalOf(all), stowedAt, id,
    );
    await recordEvent(actor, {
      type: 'restocked', thing: id, ...(place !== parent && { from: parent }), to: place,
      detail: {
        lots: input.lots, add: totalOf(input.lots), left: totalOf(all),
        out: { parent, quantity, level, sighting, ...(food && { food }), ...(lots && { lots }) },
      },
    });
    return stowedAt;
  });

/** Takes all the lots back that were stowed at once, as if it had not happened. Refused once anything else has happened. */
export const undoRestock = (actor: Actor, id: string, input: { stowedAt: number }) =>
  changeOnce(actor, ['undo restock', id, input], async (actor) => {
    requireWriter();
    const { db, now } = actor;
    const thing = await requirePresentItem(db, id);
    const last = await db.first<{ id: number; to_id: string | null; detail: string }>(
      'SELECT id, to_id, detail FROM events WHERE thing_id = ? ORDER BY id DESC LIMIT 1', id);
    const { out, lots = [] } = JSON.parse(last?.detail ?? '{}') as EventDetail;
    if (!last || !out || thing.lastSeenAt !== input.stowedAt || thing.parent !== last.to_id ||
        JSON.stringify(thing.lots) !== JSON.stringify(withAdded(out.lots ?? [], lots))) {
      throw fail(409, `${tagged(thing)} has changed since then. Check its history.`);
    }
    const [place] = out.parent ? await findThings(db, 't.id = ?', [out.parent]) : [];
    await db.run('UPDATE things SET parent_id = ?, quantity = ?, level = ?, stock_lots = ?, food = ?, misses = ?, last_seen_at = ? WHERE id = ?',
      place?.id ?? null, out.quantity, out.level, out.lots ? JSON.stringify(out.lots) : null, Number(out.food ?? false),
      MISSES[out.sighting], Math.max(now, thing.lastSeenAt + 1), id);
    await recordEvent(actor, { type: 'picked', thing: id, from: thing.parent, restores: last.id, detail: { lots, take: totalOf(lots), left: 0 } });
  });

/** Takes back what used something up, as if it had not happened. Refused once anything else has happened to it. */
export const undoUse = (actor: Actor, id: string, input: { usedAt: number }) =>
  changeOnce(actor, ['undo use', id, input], async (actor) => {
    const { db, now } = actor;
    const thing = await requirePresentItem(db, id);
    const last = await db.first<{ id: number; actor: number; type: EventType; from_id: string | null; detail: string }>(
      'SELECT id, actor, type, from_id, detail FROM events WHERE thing_id = ? ORDER BY id DESC LIMIT 1', id);
    requireOwn(last?.actor);
    if (last?.type === 'discarded') requireWriter();
    const { used, lot } = JSON.parse(last?.detail ?? '{}') as EventDetail;
    // A count is exact, also of something that had only an estimate before.
    const isCount = last?.type === 'counted' && !used?.lots;
    if (!last || !used || !isUsedUp(thing) || thing.lastSeenAt !== input.usedAt || thing.parent !== last.from_id ||
        (!isCount && (used.quantity === null) !== (thing.quantity === null)) || !used.lots !== !thing.lots) {
      throw fail(409, `${tagged(thing)} has changed since then. Check its history.`);
    }
    await comeBack(db, thing, thing.parent ?? undefined);
    await db.run('UPDATE things SET quantity = ?, level = ?, estimate = ?, stock_lots = ?, misses = ?, last_seen_at = ? WHERE id = ?',
      used.quantity, used.level, used.estimate ?? null, used.lots ? JSON.stringify(used.lots) : null, MISSES[used.sighting], Math.max(now, thing.lastSeenAt + 1), id);
    const left = used.quantity ?? 0;
    const isDisposal = last.type === 'discarded';
    await recordEvent(actor, {
      type: isDisposal ? 'restored' : last.type === 'counted' ? 'counted' : 'restocked', thing: id, to: thing.parent,
      restores: last.id,
      detail: isCount ? { previousQuantity: 0, ...countOf(used), correctionUndone: true } : last.type === 'counted' ? { lots: used.lots!, left } : {
        ...(lot && { lot, lotLeft: left }), ...(used.level ? { level: used.level, ...(used.estimate && { estimate: used.estimate }) } : { add: left, left }),
        ...(isDisposal && { place: thing.path.map(({ name }) => name).join(' › ') }),
      },
    });
  });

export const discard = (actor: Actor, input: Disposal) =>
  changeOnce(actor, ['discard', input], async (actor) => {
    const [{ id, path, lot, amount }] = input.entries;
    const thing = await requirePresentItem(actor.db, id);
    if (thing.path.map(({ id }) => id).join('/') !== path.join('/')) throw changed();
    if (!lotStatus(lot, input.day)) throw changed();
    return [await applyLot(actor, thing, { action: 'discard', lot, amount })];
  });

export const restore = (actor: Actor, events: number[]) =>
  changeOnce(actor, ['restore', events], async (actor) => {
    for (const event of events) {
      const saved = await actor.db.first<{ thing_id: string; from_id: string | null; detail: string }>(
        `SELECT thing_id, from_id, detail FROM events e
         WHERE id = ? AND actor = ? AND type = 'discarded' AND at >= ?
           AND NOT EXISTS (SELECT 1 FROM events r WHERE r.restores = e.id)`,
        event, actor.userId, actor.now - 120_000,
      );
      if (!saved) throw fail(409, 'This disposal can no longer be undone. Check History.');
      const thing = await requirePresentItem(actor.db, saved.thing_id);
      const { lot, lotLeft } = JSON.parse(saved.detail) as EventDetail;
      if (!lot || thing.parent !== saved.from_id || thing.lots?.find((each) => lotKey(each) === lotKey(lot))?.quantity !== lotLeft) throw changed();
      await applyLot(actor, thing, { action: 'stow', lot, amount: lot.quantity }, { restores: event });
    }
  });
