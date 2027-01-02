import type { GatherAction } from '../shared/gather.js';
import { tagged } from '../shared/names.js';
import type { PickAddition, PickChange, PickEntry, PickFinish, PickList, PickSummary } from '../shared/picks.js';
import { isBin, isGone, type Thing } from '../shared/types.js';
import { changeOnce, fail, type Actor } from './context.js';
import { finishGather, previewGather, undoGather, type GatherReceipt } from './gather.js';
import { mayWrite, requireOwn } from './households.js';
import { requireAvailable } from './loan-items.js';
import type { Queries } from './storage.js';
import { findThings, getThing } from './things.js';

const RECENT = 30 * 24 * 60 * 60 * 1000;
const changed = () => fail(409, 'The list changed. Check it again before continuing.');
type Header = Omit<PickList, 'entries' | 'finishes'> & { creator: number };
type Entry = Omit<PickEntry, 'thing' | 'marker'> & { actor: number | null };
type Receipt = { inventory: GatherReceipt; entries: Entry[] };

export async function pickLists(db: Queries): Promise<PickSummary[]> {
  const rows = await db.all<Pick<PickSummary, 'id' | 'name' | 'creator' | 'closedAt'> & { thing: string | null; amount: number }>(
    `SELECT l.id, l.name, l.created_by AS creator, l.closed_at AS "closedAt", e.thing_id AS thing, e.gathered AS amount
     FROM pick_lists l LEFT JOIN pick_entries e ON e.list_id = l.id
     WHERE l.closed_at IS NULL OR l.closed_at >= ?
     ORDER BY l.closed_at DESC NULLS FIRST, l.id DESC`, Date.now() - RECENT,
  );
  const lists = new Map<number, PickSummary>();
  for (const { id, name, creator, closedAt, thing, amount } of rows) {
    let list = lists.get(id);
    if (!list) {
      list = { id, name, creator, closedAt, entries: [], gathered: 0, total: 0 };
      lists.set(id, list);
    }
    if (thing) {
      list.entries.push(thing);
      list.total++;
      if (amount > 0) list.gathered++;
    }
  }
  return [...lists.values()];
}

async function header(db: Queries, id: number, allowClosed = false) {
  const list = await db.first<Header>(
    `SELECT l.id, l.name, l.closed_at AS "closedAt", l.created_at AS "createdAt", u.name AS "createdBy", l.created_by AS "creator", l.revision
     FROM pick_lists l JOIN users u ON u.id = l.created_by WHERE l.id = ?`, id,
  );
  if (!list) throw fail(404, 'No such pick list.');
  if (!allowClosed && list.closedAt !== null) throw fail(409, 'This pick list is closed.');
  return list;
}

/** Members tick and finish every list, and change what is on it only on their own. */
function requireOwnList(list: Header, person: number) {
  if (!mayWrite() && list.creator !== person) throw fail(403, 'Only writers can change a list that somebody else made.');
}

const entries = (db: Queries, id: number) => db.all<Entry>(
  `SELECT e.thing_id AS id, t.name, e.requested, e.gathered, e.marked_by AS actor, u.name AS "markedBy",
          e.marked_at AS "markedAt", e.revision
   FROM pick_entries e JOIN things t ON t.id = e.thing_id LEFT JOIN users u ON u.id = e.marked_by
   WHERE e.list_id = ? ORDER BY e.thing_id`, id,
);

async function thingsById(db: Queries, ids: string[]) {
  const things = ids.length ? await findThings(db, `t.id IN (${ids.map(() => '?').join(',')})`, ids) : [];
  return new Map(things.map((thing) => [thing.id, thing]));
}

export async function pickList(db: Queries, id: number): Promise<PickList> {
  const list = await header(db, id, true);
  const rows = await entries(db, id);
  const things = await thingsById(db, rows.map((row) => row.id));
  const finished = await db.all<{ summary: string; actor: string; finisher: number; at: number }>(
    `SELECT f.summary, u.name AS actor, f.actor AS finisher, f.at FROM pick_finishes f JOIN users u ON f.actor = u.id
     WHERE f.list_id = ? ORDER BY f.revision DESC`, id,
  );
  return {
    ...list,
    entries: rows.map(({ actor: marker, ...row }) => ({ ...row, marker, thing: things.get(row.id) ?? null })),
    finishes: finished.map(({ summary, actor, finisher, at }) => ({ ...JSON.parse(summary) as PickFinish, actor, finisher, at })),
  };
}

function checkItem(thing: Thing | undefined, amount: number) {
  if (!thing) throw fail(409, 'An item was removed. Check the list.');
  requireAvailable(thing);
  if (isGone(thing.state)) throw fail(409, `${tagged(thing)} is ${thing.state.replace('_', ' ')}.`);
  if (thing.type === 'location' || (thing.type === 'bin' && !isBin(thing))) {
    throw fail(409, 'Choose an item or a whole bin.');
  }
  if (thing.type === 'consumable' && thing.quantity === null) throw fail(409, `${tagged(thing)} has no count.`);
  if (amount > (thing.quantity ?? 1)) throw fail(409, `Only ${thing.quantity ?? 1} of ${tagged(thing)} available.`);
  return thing;
}

async function checkAvailable(db: Queries, list: number, thing: Thing, amount: number) {
  const reserved = await db.all<{ name: string; gathered: number }>(
    `SELECT l.name, e.gathered FROM pick_entries e JOIN pick_lists l ON l.id = e.list_id
     WHERE e.thing_id = ? AND l.id <> ? AND l.closed_at IS NULL AND e.gathered > 0`, thing.id, list,
  );
  if (amount + reserved.reduce((sum, row) => sum + row.gathered, 0) > (thing.quantity ?? 1)) {
    throw fail(409, `${tagged(thing)} already gathered for ${reserved.map((row) => row.name).join(', ')}.`);
  }
}

export const addPicks = (actor: Actor, input: PickAddition) =>
  changeOnce(actor, ['add picks', input], async ({ db, now, userId }) => {
    const { target, items } = input;
    let id: number;
    let revision = 1;
    const existing = new Set<string>();
    if ('name' in target) {
      const row = await db.first<{ id: number }>(
        'INSERT INTO pick_lists (name, created_by, created_at) VALUES (?, ?, ?) RETURNING id', target.name, userId, now,
      );
      id = row!.id;
    } else {
      id = target.id;
      const list = await header(db, id);
      requireOwnList(list, userId);
      revision = list.revision + 1;
      for (const row of await entries(db, id)) existing.add(row.id);
      await db.run('UPDATE pick_lists SET revision = ? WHERE id = ?', revision, id);
    }
    const things = await thingsById(db, items.map((item) => item.id));
    for (const { id: thingId, quantity } of items) {
      const thing = checkItem(things.get(thingId), quantity);
      if (existing.has(thingId)) throw fail(409, `${tagged(thing)} is already on this list.`);
      existing.add(thingId);
      await db.run('INSERT INTO pick_entries (list_id, thing_id, requested, revision) VALUES (?, ?, ?, ?)', id, thingId, quantity, revision);
    }
    return { id };
  });

async function gathered(db: Queries, id: number) {
  const rows = (await entries(db, id)).filter((row) => row.gathered > 0);
  if (!rows.length) throw fail(409, 'Gather something first.');
  const things = await thingsById(db, rows.map((row) => row.id));
  const items = rows.map((row) => ({ thing: checkItem(things.get(row.id), row.gathered), quantity: row.gathered }));
  for (const item of items) await checkAvailable(db, id, item.thing, item.quantity);
  return { rows, items };
}

export async function previewPicks(db: Queries, id: number, revision: number, action: GatherAction) {
  if ((await header(db, id)).revision !== revision) throw changed();
  return previewGather(db, (await gathered(db, id)).items, action);
}

async function finish(actor: Actor<Queries>, id: number, revision: number, action: GatherAction, version: string) {
  const { db, userId, now } = actor;
  const { rows, items } = await gathered(db, id);
  const { receipt: inventory, lines } = await finishGather(actor, items, action, version);
  const marks = items.map(({ thing, quantity }, i) => ({
    name: thing.name, code: thing.code, quantity, by: rows[i]!.markedBy!, at: rows[i]!.markedAt!,
  }));
  const receipt: Receipt = { inventory, entries: rows };
  await db.run(
    `INSERT INTO pick_finishes (list_id, revision, actor, at, summary, receipt) VALUES (?, ?, ?, ?, ?, ?)`,
    id, revision, userId, now, JSON.stringify({ action, marks, lines }), JSON.stringify(receipt),
  );
  await db.run('DELETE FROM pick_entries WHERE list_id = ? AND requested = gathered', id);
  await db.run(
    `UPDATE pick_entries SET requested = requested - gathered, gathered = 0, marked_by = NULL, marked_at = NULL, revision = ?
     WHERE list_id = ? AND gathered > 0`, revision, id,
  );
  if (!(await db.first('SELECT 1 FROM pick_entries WHERE list_id = ?', id))) {
    await db.run('UPDATE pick_lists SET closed_at = ? WHERE id = ?', now, id);
  }
}

async function undo(actor: Actor<Queries>, id: number, revision: number) {
  const { db } = actor;
  const last = await db.first<{ revision: number; actor: number; receipt: string }>(
    'SELECT revision, actor, receipt FROM pick_finishes WHERE list_id = ? ORDER BY revision DESC LIMIT 1', id,
  );
  if (!last) throw changed();
  requireOwn(last.actor);
  const receipt = JSON.parse(last.receipt) as Receipt;
  const current = await entries(db, id);
  await undoGather(actor, receipt.inventory);
  for (const row of receipt.entries) {
    const left = current.find((entry) => entry.id === row.id);
    if (row.requested > row.gathered ? left?.revision !== last.revision : left) throw changed();
    const thing = checkItem(await getThing(db, row.id), row.gathered);
    await checkAvailable(db, id, thing, row.gathered);
    if (left) await db.run('DELETE FROM pick_entries WHERE list_id = ? AND thing_id = ?', id, row.id);
    await db.run(
      `INSERT INTO pick_entries (list_id, thing_id, requested, gathered, marked_by, marked_at, revision)
       VALUES (?, ?, ?, ?, ?, ?, ?)`, id, row.id, row.requested, row.gathered, row.actor, row.markedAt, revision,
    );
  }
  await db.run('DELETE FROM pick_finishes WHERE list_id = ? AND revision = ?', id, last.revision);
  await db.run('UPDATE pick_lists SET closed_at = NULL WHERE id = ?', id);
}

export const changePick = (actor: Actor, id: number, input: PickChange) =>
  changeOnce(actor, ['pick list', id, input], async (current) => {
    const { db, now, userId } = current;
    const list = await header(db, id, input.kind === 'undo');
    const revision = list.revision + 1;
    if (['remove', 'rename', 'close'].includes(input.kind)) requireOwnList(list, userId);
    if (input.kind === 'mark' || input.kind === 'remove') {
      const entry = (await entries(db, id)).find((row) => row.id === input.id);
      if (!entry || entry.revision !== input.revision) {
        if (entry?.markedBy) throw fail(409, `${entry.markedBy} already marked ${entry.name} ${entry.gathered ? 'gathered' : 'not there'}.`);
        throw changed();
      }
      if (input.kind === 'remove') {
        if (entry.gathered) throw fail(409, 'Undo the tick first.');
        await db.run('DELETE FROM pick_entries WHERE list_id = ? AND thing_id = ?', id, input.id);
      } else {
        const amount = input.quantity;
        if (amount === null && entry.actor !== null) requireOwn(entry.actor);
        if (entry.gathered && amount !== null) {
          throw fail(409, `${entry.markedBy} already gathered ${entry.name}. Undo the tick to change it.`);
        }
        if (amount) {
          if (amount > entry.requested) throw fail(409, `Only ${entry.requested} requested.`);
          const thing = checkItem(await getThing(db, entry.id), amount);
          await checkAvailable(db, id, thing, amount);
        }
        await db.run(
          `UPDATE pick_entries SET gathered = ?, marked_by = ?, marked_at = ?, revision = ?
           WHERE list_id = ? AND thing_id = ?`,
          amount ?? 0, amount === null ? null : userId, amount === null ? null : now, revision, id, input.id,
        );
      }
    } else {
      if (input.revision !== list.revision) throw changed();
      switch (input.kind) {
        case 'finish':
          await finish(current, id, revision, input.action, input.version);
          break;
        case 'undo':
          await undo(current, id, revision);
          break;
        case 'rename':
          await db.run('UPDATE pick_lists SET name = ? WHERE id = ?', input.name, id);
          break;
        case 'close':
          if (await db.first('SELECT 1 FROM pick_entries WHERE list_id = ? AND gathered > 0', id)) {
            throw fail(409, 'Finish or undo the gathered items before closing.');
          }
          await db.run('UPDATE pick_lists SET closed_at = ? WHERE id = ?', now, id);
      }
    }
    await db.run('UPDATE pick_lists SET revision = ? WHERE id = ?', revision, id);
  });
