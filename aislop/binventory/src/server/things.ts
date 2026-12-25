import type { z } from 'zod';
import { destinationProblem, sourceProblem } from '../shared/move.js';
import { compareThings, pathTo } from '../shared/tree.js';
import type { liquidateInput, moveInput, pickInput, restockInput, thingInput, thingPatch } from '../shared/inputs.js';
import type { Level, List, State, Thing, ThingType } from '../shared/types.js';
import { isGone, isPlaceType, sightingOf } from '../shared/types.js';
import { fail, type Actor } from './context.js';
import { recordEvent } from './history.js';
import type { Database, SqlValue } from './storage.js';

interface ThingRow {
  code: string;
  type: ThingType;
  name: string;
  description: string;
  parent: string | null;
  portable: number;
  elevation: string;
  state: State;
  misses: number;
  last_seen_at: number;
  last_counted_at: number | null;
  serial_number: string;
  asset_tag: string;
  barcode: string;
  purchase_date: string | null;
  price_cents: number | null;
  seller: string;
  quantity: number | null;
  level: Level | null;
  sold_price_cents: number | null;
  disposed_on: string | null;
  created_at: number;
  content_count: number;
  countable_count: number;
}

const SELECT_THINGS = `
  SELECT t.*,
    (SELECT COUNT(*) FROM things c WHERE c.parent = t.code) AS content_count,
    (SELECT COUNT(*) FROM things c
      WHERE c.parent = t.code AND c.portable = 1 AND c.type <> 'location'
        AND c.state IN ('stored', 'for_sale') AND c.misses < 2) AS countable_count
  FROM things t
  WHERE t.removed_at IS NULL`;

const toThing = (row: ThingRow): Thing => ({
  code: row.code,
  type: row.type,
  name: row.name,
  description: row.description,
  parent: row.parent,
  path: [],
  portable: row.portable === 1,
  elevation: row.elevation,
  state: row.state,
  sighting: sightingOf(row.misses),
  lastSeenAt: row.last_seen_at,
  lastCountedAt: row.last_counted_at,
  contentCount: row.content_count,
  countableCount: row.countable_count,
  serialNumber: row.serial_number,
  assetTag: row.asset_tag,
  barcode: row.barcode,
  purchaseDate: row.purchase_date,
  priceCents: row.price_cents,
  seller: row.seller,
  quantity: row.quantity,
  level: row.level,
  soldPriceCents: row.sold_price_cents,
  disposedOn: row.disposed_on,
  createdAt: row.created_at,
});

export function listPlaces(db: Database): Thing[] {
  const rows = db.all<ThingRow>(
    `${SELECT_THINGS}
     AND (t.type IN ('location', 'bin') OR EXISTS (SELECT 1 FROM things c WHERE c.parent = t.code))`,
  );
  const places = new Map(rows.map((row) => [row.code, toThing(row)]));
  return [...places.values()]
    .map((place) => ({ ...place, path: pathTo(places, place.parent) }))
    .sort(compareThings);
}

const BY_NAME = 't.name COLLATE NOCASE, t.rowid';

export function findThings(db: Database, where: string, values: SqlValue[] = [], order = BY_NAME): Thing[] {
  const places = new Map(listPlaces(db).map((place) => [place.code, place]));
  return db
    .all<ThingRow>(`${SELECT_THINGS} AND ${where} ORDER BY ${order}`, ...values)
    .map((row) => ({ ...toThing(row), path: pathTo(places, row.parent) }));
}

export function getThing(db: Database, code: string): Thing {
  const [thing] = findThings(db, 't.code = ?', [code]);
  if (!thing) throw fail(404, `${code} does not exist`);
  return thing;
}

export const listContents = (db: Database, code: string) =>
  findThings(db, 't.parent = ?', [code]).sort(compareThings);

const LIST_FILTERS: Record<List, string> = {
  low: "t.type = 'consumable' AND t.state = 'stored' AND (t.level IN ('low', 'out') OR t.quantity = 0)",
  missing: 't.misses > 0',
  for_sale: "t.state = 'for_sale'",
  in_use: "t.state = 'in_use'",
  unplaced: "t.type IN ('asset', 'consumable') AND t.parent IS NULL AND t.state IN ('stored', 'for_sale')",
  gone: "t.state IN ('sold', 'given_away', 'thrown_out')",
};

export const listThings = (db: Database, list: List) =>
  findThings(db, LIST_FILTERS[list], [], 't.last_seen_at DESC, t.rowid DESC LIMIT 300');

export function countLists(db: Database): Record<List, number> {
  const columns = Object.entries(LIST_FILTERS).map(
    ([list, filter]) => `COUNT(*) FILTER (WHERE ${filter}) AS ${list}`,
  );
  return db.first<Record<List, number>>(
    `SELECT ${columns.join(', ')} FROM things t WHERE t.removed_at IS NULL`,
  )!;
}

function stockFor(type: ThingType, quantity: number | null, level: Level | null) {
  if (type !== 'consumable') return { quantity: null, level: null };
  if (quantity !== null) return { quantity, level: null };
  return { quantity: null, level: level ?? ('plenty' as const) };
}

function requireFreeTag(db: Database, tag: string, code: string | null): void {
  const taken = db.first<{ name: string }>(
    `SELECT name FROM things
     WHERE asset_tag = ?1 COLLATE NOCASE AND ?1 <> '' AND removed_at IS NULL AND code IS NOT ?2`,
    tag,
    code,
  );
  if (taken) throw fail(409, `${taken.name} already has the asset tag ${tag}`);
}

function nextCode(db: Database, type: ThingType): string {
  const [prefix, digits] = isPlaceType(type) ? ['BIN', 3] : ['ITM', 4];
  const { used } = db.first<{ used: number }>('SELECT COUNT(*) AS used FROM things WHERE code GLOB ?', `${prefix}-*`)!;
  return `${prefix}-${String(used + 1).padStart(digits as number, '0')}`;
}

export function createThing(actor: Actor, input: z.output<typeof thingInput>): string {
  const { db, now } = actor;
  return db.transaction(() => {
    if (input.parent !== null) {
      const parent = getThing(db, input.parent);
      if (parent.type === 'consumable' || isGone(parent.state)) {
        throw fail(409, `${parent.name} cannot hold anything`);
      }
    }
    const type = input.type ?? 'asset';
    const portable = isPlaceType(type) ? (input.portable ?? type === 'bin') : true;
    const stock = stockFor(type, input.quantity ?? null, input.level ?? null);
    const code = nextCode(db, type);
    requireFreeTag(db, input.assetTag ?? '', null);
    db.run(
      `INSERT INTO things (code, type, name, description, parent, portable, elevation, serial_number, asset_tag,
                           barcode, purchase_date, price_cents, seller, quantity, level, last_seen_at, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16)`,
      code,
      type,
      input.name,
      input.description ?? '',
      input.parent,
      Number(portable),
      input.elevation ?? '',
      input.serialNumber ?? '',
      input.assetTag ?? '',
      input.barcode ?? '',
      input.purchaseDate ?? null,
      input.priceCents ?? null,
      input.seller ?? '',
      stock.quantity,
      stock.level,
      now,
    );
    recordEvent(actor, { type: 'added', thing: code, to: input.parent });
    return code;
  });
}

export function updateThing(db: Database, code: string, patch: z.output<typeof thingPatch>): void {
  db.transaction(() => {
    const current = getThing(db, code);
    const next = { ...current, ...patch };
    if (isPlaceType(next.type) !== isPlaceType(current.type)) {
      throw fail(409, 'A location or bin cannot become an item, or the other way around');
    }
    if (next.type === 'consumable' && current.contentCount > 0) {
      throw fail(409, 'Move everything out of it before making it a consumable');
    }
    const portable = isPlaceType(next.type) ? next.portable : true;
    const switchedToLevel = Boolean(patch.level) && patch.quantity === undefined;
    const stock = stockFor(next.type, switchedToLevel ? null : next.quantity, next.level);
    requireFreeTag(db, next.assetTag, code);
    db.run(
      `UPDATE things SET type = ?, name = ?, description = ?, portable = ?, elevation = ?, serial_number = ?,
                         asset_tag = ?, barcode = ?, purchase_date = ?, price_cents = ?, seller = ?,
                         quantity = ?, level = ?
       WHERE code = ?`,
      next.type,
      next.name,
      next.description,
      Number(portable),
      next.elevation,
      next.serialNumber,
      next.assetTag,
      next.barcode,
      next.purchaseDate,
      next.priceCents,
      next.seller,
      stock.quantity,
      stock.level,
      code,
    );
  });
}

export function relocate(db: Database, code: string, to: string | null, now: number): void {
  db.run(
    `UPDATE things SET parent = ?, misses = 0, last_seen_at = ?, sold_price_cents = NULL, disposed_on = NULL,
                       state = CASE state WHEN 'for_sale' THEN 'for_sale' ELSE 'stored' END
     WHERE code = ?`,
    to,
    now,
    code,
  );
}

export function moveThing(actor: Actor, code: string, input: z.output<typeof moveInput>): void {
  const { db, now } = actor;
  db.transaction(() => {
    const source = getThing(db, code);
    const destination = input.to === null ? null : getThing(db, input.to);
    const problem = (input.moveStationary ? null : sourceProblem(source)) ?? destinationProblem(source, destination);
    if (problem) throw fail(409, problem.text);

    relocate(db, code, input.to, now);
    const wasAway = source.parent === null || source.state === 'in_use' || source.sighting !== 'seen';
    recordEvent(actor, {
      type: !isPlaceType(source.type) && wasAway ? 'stowed' : 'moved',
      thing: code,
      from: source.parent,
      to: input.to,
    });
  });
}

function requireItem(db: Database, code: string): Thing {
  const thing = getThing(db, code);
  if (isPlaceType(thing.type)) throw fail(409, `${thing.name} is a ${thing.type}, not an item`);
  return thing;
}

function requirePresentItem(db: Database, code: string): Thing {
  const thing = requireItem(db, code);
  if (isGone(thing.state)) throw fail(409, `${thing.name} is already gone`);
  return thing;
}

type Adjustment = { by: number } | { level: Level };

function adjustStock(db: Database, thing: Thing, change: Adjustment, now: number): number | null {
  if ('level' in change) {
    if (thing.level === null) throw fail(409, `${thing.name} does not have a stock level`);
    db.run('UPDATE things SET level = ?, misses = 0, last_seen_at = ? WHERE code = ?', change.level, now, thing.code);
    return null;
  }
  if (thing.quantity === null) throw fail(409, `${thing.name} does not have a quantity`);
  const left = Math.max(0, thing.quantity + change.by);
  db.run('UPDATE things SET quantity = ?, misses = 0, last_seen_at = ? WHERE code = ?', left, now, thing.code);
  return left;
}

export function pickThing(actor: Actor, code: string, input: z.output<typeof pickInput>): void {
  const { db, now } = actor;
  db.transaction(() => {
    const thing = requirePresentItem(db, code);
    const picked = { type: 'picked', thing: code, from: thing.parent } as const;
    if ('take' in input) {
      const left = adjustStock(db, thing, { by: -input.take }, now)!;
      recordEvent(actor, { ...picked, detail: { take: input.take, left } });
    } else if ('level' in input) {
      adjustStock(db, thing, input, now);
      recordEvent(actor, { ...picked, detail: { level: input.level } });
    } else {
      db.run("UPDATE things SET state = 'in_use', misses = 0, last_seen_at = ? WHERE code = ?", now, code);
      recordEvent(actor, { ...picked, detail: { state: 'in_use' } });
    }
  });
}

export function restockThing(actor: Actor, code: string, input: z.output<typeof restockInput>): void {
  const { db, now } = actor;
  db.transaction(() => {
    const thing = requirePresentItem(db, code);
    const restocked = { type: 'restocked', thing: code, to: thing.parent } as const;
    if ('add' in input) {
      const left = adjustStock(db, thing, { by: input.add }, now)!;
      recordEvent(actor, { ...restocked, detail: { add: input.add, left } });
    } else {
      adjustStock(db, thing, input, now);
      recordEvent(actor, { ...restocked, detail: { level: input.level } });
    }
  });
}

export function liquidateThing(actor: Actor, code: string, input: z.output<typeof liquidateInput>): void {
  const { db, now } = actor;
  db.transaction(() => {
    const thing = requireItem(db, code);
    const gone = isGone(input.state);
    if (input.state === 'stored' && thing.state !== 'for_sale') {
      throw fail(409, 'Move the item to a bin to bring it back');
    }
    if (gone && thing.contentCount > 0) throw fail(409, `Move everything out of ${thing.name} first`);

    const price = input.state === 'sold' ? input.priceCents : null;
    db.run(
      `UPDATE things SET state = ?, sold_price_cents = ?, disposed_on = ?, parent = ?, misses = ? WHERE code = ?`,
      input.state,
      price,
      gone ? (input.on ?? new Date(now).toISOString().slice(0, 10)) : null,
      gone ? null : thing.parent,
      gone || thing.sighting === 'seen' ? 0 : thing.sighting === 'unverified' ? 1 : 2,
      code,
    );
    recordEvent(actor, {
      type: 'liquidated',
      thing: code,
      from: thing.parent,
      detail: { state: input.state, ...(price !== null && { priceCents: price }) },
    });
  });
}

export function requireEmpty(db: Database, code: string): Thing {
  const thing = getThing(db, code);
  if (thing.contentCount > 0) throw fail(409, `Move everything out of ${thing.name} first`);
  return thing;
}

export function removeThing(actor: Actor, code: string): void {
  const { db, now } = actor;
  db.transaction(() => {
    const thing = requireEmpty(db, code);
    db.run('UPDATE things SET removed_at = ?, parent = NULL WHERE code = ?', now, code);
    recordEvent(actor, { type: 'removed', thing: code, from: thing.parent });
  });
}
