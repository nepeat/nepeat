import type { Context } from 'hono';
import type { z } from 'zod';
import { asin, containsPieceLabel, isFnsku, pieceLabel } from '../shared/amazon.js';
import { shiftEstimate } from '../shared/amount.js';
import { SCANNED, type AttributeValue } from '../shared/attributes.js';
import { codeOf, isNamedBy, lookupOf, readAddressed, shortIdOf } from '../shared/codes.js';
import { compartmentAt, DEFAULT_GRID, type Grid, type Toolbox } from '../shared/cases.js';
import { countQueue } from '../shared/count.js';
import { CASE_SIZE, fitsFrame, isFrame, looseIn, sizeAt, type DrawerRow } from '../shared/drawers.js';
import { knownKind, STARTER_KINDS } from '../shared/kinds.js';
import { lotStatus, today } from '../shared/lots.js';
import { DEFAULT_CURRENCY } from '../shared/money.js';
import { MAX_NOTES, type noteChange, type noteItemsInput } from '../shared/inputs.js';
import { canMoveTogether, destinationProblem, holderProblem, movedSince, nestedSelection, placementProblem, sourceProblem } from '../shared/move.js';
import { defaultName, isDefaultName, numberedNames, tagged } from '../shared/names.js';
import { PAGE_SIZE, type Page } from '../shared/pages.js';
import { splitPlan, type Split } from '../shared/slots.js';
import { compareThings, pathTo } from '../shared/tree.js';
import type {
  liquidateInput,
  moveInput,
  MoveItemsInput,
  organizerInput,
  pickInput,
  restockInput,
  stockCount,
  shelvesInput,
  splitInput,
  thingInput,
  thingPatch,
  undoMoveInput,
} from '../shared/inputs.js';
import type {
  BinColor,
  Door,
  EventDetail,
  EventType,
  Level,
  List,
  Overview,
  PathNode,
  RackView,
  Standing,
  State,
  Thing,
  ThingNote,
  ThingType,
} from '../shared/types.js';
import { isBin, isGone, isPart, isPlaceType, isShelf, isTier, isUsedUp, LOOKS, sightingOf } from '../shared/types.js';
import { cleanUnitNumber, readSerial, serialToStore, unitKey } from '../shared/units.js';
import { saveAttributes, thingAttributes } from './attributes.js';
import { protectSubjects } from './subject-history.js';
import { pairingName } from '../shared/pairing.js';
import { changeOnce, fail, fingerprint, type Actor } from './context.js';
import { factoryLogin as readLogin, holdsLogin, loginRevision, saveFactoryLogin } from './factory-login.js';
import { mayWrite, requireOwn, requireWriter } from './households.js';
import { visibility, visible } from './empty-bins.js';
import { recordEdits } from './edit-history.js';
import { recordEvent } from './history.js';
import { editTags } from './household-tags.js';
import { randomId } from './ids.js';
import { LOAN_COLUMNS, LOAN_JOINS, readLoan, requireAvailable, type LoanColumns } from './loan-items.js';
import { markAllPlaces, markPlaces, readLots, stockLots } from './lots.js';
import { keepDeletedFiles, queueRemovals } from './pending-files.js';
import { chooseProduct, getProduct, PART_NUMBERS, splitLines } from './products.js';
import { placeBins } from './rack-layout.js';
import type { Queries, SqlValue } from './storage.js';
import { requirePlace } from './storage-usage.js';
import { hasSome, stockOf, usedUpBy } from './used-up.js';

interface ThingRow extends LoanColumns {
  hide_when_empty: number | null;
  hidden: number;
  concealed_count: number;
  id: string;
  old_code: string | null;
  type: ThingType;
  name: string;
  description: string;
  notes: string | null;
  parent_id: string | null;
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
  currency: string;
  seller: string;
  quantity: number | null;
  estimate: string | null;
  stock_lots: string | null;
  food: number;
  level: Level | null;
  sold_price_cents: number | null;
  sold_currency: string;
  disposed_on: string | null;
  created_at: number;
  content_count: number;
  countable_count: number;
  holds_things: number;
  tier: number | null;
  level_count: number | null;
  color: BinColor | null;
  bin_look: string | null;
  split: string | null;
  slot: string | null;
  organizer: string | null;
  drawer: string | null;
  drawer_owner: string | null;
  drawer_size: string | null;
  toolbox: string | null;
  grid: string | null;
  compartment: string | null;
  case_grid: string | null;
  first_inside: string | null;
  look: string | null;
  doors: string | null;
  product: number | null;
  one_off_kind: string | null;
  product_name: string;
  product_model: string;
  product_vendor: string;
  part_numbers: string | null;
  identifiers: string | null;
  tags: string | null;
}

/** SQL for each thing in a place that a count of it asks for. */
const COUNTABLE = `c.parent_id = t.id AND c.portable = 1 AND c.type <> 'location'
        AND c.id NOT IN (SELECT id FROM hidden)
        AND c.state IN ('stored', 'for_sale') AND c.misses < 2 AND ${hasSome('c')}
        AND NOT EXISTS (SELECT 1 FROM loan_items l WHERE l.thing_id = c.id)`;

const SELECT_THINGS = `${visibility}
  SELECT t.*, ${LOAN_COLUMNS}, p.name AS product_name, p.model AS product_model, COALESCE(v.name, '') AS product_vendor,
    CASE WHEN t.id IN (SELECT id FROM hidden) THEN 1 ELSE 0 END AS hidden,
    (SELECT COUNT(*) FROM empty_bins e WHERE e.parent_id = t.id OR
      ((t.tier = 0 OR t.split IS NOT NULL) AND e.parent_id IN
        (SELECT s.id FROM things s WHERE s.parent_id = t.id AND (s.tier > 0 OR s.slot IS NOT NULL)))) AS concealed_count,
    CASE WHEN t.tier = 0 THEN (SELECT COUNT(*) FROM things l WHERE l.parent_id = t.id AND l.tier > 0 AND l.removed_at IS NULL) END AS level_count,
    CASE WHEN t.slot IS NULL THEN t.bin_color ELSE (SELECT b.bin_color FROM things b WHERE b.id = t.parent_id) END AS color,
    CASE WHEN t.compartment_owner = t.parent_id THEN (SELECT b.grid FROM things b WHERE b.id = t.parent_id) END AS case_grid,
    CASE WHEN t.drawer_owner = t.parent_id AND t.name IN ('Bin', 'Case') THEN
      (SELECT c.name FROM things c WHERE c.parent_id = t.id AND c.removed_at IS NULL AND ${hasSome('c')}
         AND c.id NOT IN (SELECT id FROM hidden) ORDER BY c.created_at, c.id LIMIT 1)
    END AS first_inside,
    ${PART_NUMBERS} AS part_numbers,
    (SELECT string_agg(h.name, '\n' ORDER BY h.name_key) FROM thing_tags x JOIN household_tags h ON h.id = x.tag_id WHERE x.thing_id = t.id) AS tags,
    (SELECT string_agg(i.value, '\n' ORDER BY i.value) FROM identifiers i WHERE i.thing_id = t.id) AS identifiers,
    (SELECT COUNT(*) FROM things c WHERE c.parent_id = t.id AND (c.tier IS NULL OR c.tier = 0) AND c.slot IS NULL AND ${hasSome('c')})
      + CASE WHEN t.tier = 0 OR t.split IS NOT NULL THEN
               (SELECT COUNT(*) FROM things c JOIN things s ON s.id = c.parent_id
                WHERE s.parent_id = t.id AND (s.tier > 0 OR s.slot IS NOT NULL) AND ${hasSome('c')})
             ELSE 0 END AS content_count,
    (SELECT COUNT(*) FROM things c WHERE ${COUNTABLE}) AS countable_count
  FROM things t
  ${LOAN_JOINS}
  LEFT JOIN products p ON p.id = t.product
  LEFT JOIN vendors v ON v.id = p.vendor
  WHERE t.removed_at IS NULL`;

/** A thing keeps the cell that it was put into, and lies in the compartment that this one is a part of now. */
const compartmentOf = ({ compartment, case_grid }: ThingRow) =>
  compartment && case_grid ? compartmentAt(JSON.parse(case_grid) as Grid, compartment) : undefined;

const toThing = (row: ThingRow, compartment = compartmentOf(row)): Thing => ({
  id: row.id,
  ...(row.loan_event !== null && { loan: readLoan(row) }),
  code: codeOf(row),
  oldCode: row.old_code,
  type: row.type,
  name: row.name,
  description: holdsLogin(row.description) && !mayWrite() ? '' : row.description,
  ...(row.notes && { notes: JSON.parse(row.notes) as ThingNote[] }),
  ...(row.tags && { tags: splitLines(row.tags) }),
  parent: row.parent_id,
  path: [],
  portable: row.portable === 1,
  elevation: row.elevation,
  tier: row.tier,
  ...(row.level_count && { levelCount: row.level_count }),
  ...(row.color && { binColor: row.color }),
  ...(row.bin_look === 'ammo' && { binLook: row.bin_look }),
  ...(row.slot && { slot: row.slot }),
  ...(row.split && { split: JSON.parse(row.split) as Split }),
  ...(row.organizer && { organizer: JSON.parse(row.organizer) as DrawerRow[] }),
  ...(row.drawer_size && { drawerSize: row.drawer_size }),
  ...(row.drawer && row.drawer_owner === row.parent_id && { drawer: row.drawer }),
  ...(row.toolbox && { toolbox: JSON.parse(row.toolbox) as Toolbox }),
  ...(row.grid && { grid: JSON.parse(row.grid) as Grid }),
  ...(compartment && { compartment }),
  ...(row.first_inside && { firstInside: row.first_inside }),
  // A look that this version does not know can come from a later one.
  look: row.tier === 0 ? (LOOKS.find((look) => look === row.look) ?? LOOKS[0]) : null,
  ...(row.look === 'built-in' && { doors: row.doors ? JSON.parse(row.doors) as Door[] : [] }),
  state: row.state,
  sighting: sightingOf(row.misses),
  lastSeenAt: row.last_seen_at,
  lastCountedAt: row.last_counted_at,
  ...(row.hide_when_empty === 1 && { hideWhenEmpty: true }),
  ...(row.hidden && { hidden: true }),
  ...(row.concealed_count && { hasHiddenContents: true }),
  contentCount: row.content_count - row.concealed_count,
  countableCount: row.countable_count,
  // The version before this setting can still put something into an asset that has it off.
  holdsThings: isPlaceType(row.type) || (row.type === 'asset' && (row.holds_things === 1 || row.content_count > 0)),
  ...(row.type === 'asset' && row.product === null && row.one_off_kind && { oneOffKind: row.one_off_kind }),
  product: row.product === null ? null : {
    id: row.product,
    vendor: row.product_vendor,
    name: row.product_name,
    model: row.product_model,
    partNumbers: splitLines(row.part_numbers),
  },
  ...readSerial(row.serial_number),
  identifiers: splitLines(row.identifiers),
  assetTag: row.asset_tag,
  barcode: row.barcode,
  purchaseDate: row.purchase_date,
  priceCents: row.price_cents,
  currency: row.currency,
  seller: row.seller,
  quantity: row.quantity,
  ...(row.estimate && { estimate: row.estimate }),
  ...readLots(row),
  level: row.level,
  soldPriceCents: row.sold_price_cents,
  soldCurrency: row.sold_currency,
  disposedOn: row.disposed_on,
  createdAt: row.created_at,
});

export async function allPlaces(db: Queries) {
  const rows = await db.all<ThingRow>(
    `${SELECT_THINGS}
     AND li.thing_id IS NULL
     AND (t.type IN ('location', 'bin') OR EXISTS (SELECT 1 FROM things c WHERE c.parent_id = t.id AND ${hasSome('c')} AND c.id NOT IN (SELECT id FROM hidden)))`,
  );
  const places = new Map(rows.map((row) => [row.id, toThing(row)]));
  for (const place of places.values()) place.path = pathTo(places, place.parent);
  await markAllPlaces(db, places);
  const ordered = [...places.values()].sort(compareThings);
  const hiddenBins = ordered.filter((p) => p.hidden && !p.slot);
  return { places: ordered.filter((p) => !p.hidden), ...(hiddenBins.length && { hiddenBins }) };
}

export const listPlaces = async (db: Queries) => (await allPlaces(db)).places;

export async function hasNestedPlace(db: Queries, id: string) {
  const row = await db.first<{ found: number | boolean }>(
    `${visibility}, holders(id) AS (
       SELECT id FROM things WHERE id = ? AND NOT EXISTS (SELECT 1 FROM loan_items l WHERE l.thing_id = things.id)
       UNION
       SELECT a.id FROM things a JOIN holders h ON a.parent_id = h.id
       WHERE a.type = 'asset' AND a.removed_at IS NULL AND NOT EXISTS (SELECT 1 FROM loan_items l WHERE l.thing_id = a.id)
     )
     SELECT EXISTS (
       SELECT 1 FROM things t JOIN holders h ON t.parent_id = h.id
       WHERE t.type IN ('location', 'bin') AND t.removed_at IS NULL AND t.id NOT IN (SELECT id FROM hidden)
         AND NOT EXISTS (SELECT 1 FROM loan_items l WHERE l.thing_id = t.id)
     ) AS found`, id,
  );
  return Boolean(row!.found);
}

/** As many as Home shows on the tallest screen. */
const NEXT_TO_COUNT = 18;

/** What Home shows of the places: the first of the `countQueue` of them all, and how many are in it. */
export async function nextToCount(db: Queries): Promise<Pick<Overview, 'places' | 'home'>> {
  const rows = await db.all<Pick<ThingRow, 'id' | 'type' | 'name' | 'elevation' | 'tier' | 'slot' | 'drawer' | 'created_at' | 'last_counted_at'>>(
    `${visibility} SELECT t.id, t.type, t.name, t.elevation, t.tier, t.slot, t.created_at, t.last_counted_at,
       CASE WHEN t.drawer_owner = t.parent_id THEN t.drawer END AS drawer
     FROM things t
     WHERE t.removed_at IS NULL AND t.type IN ('location', 'bin') AND NOT EXISTS (SELECT 1 FROM loan_items l WHERE l.thing_id = t.id)
       AND EXISTS (SELECT 1 FROM things c WHERE ${COUNTABLE})`,
  );
  const waiting = rows.map(({ id, type, name, elevation, tier, slot, drawer, last_counted_at, created_at }) => ({
    id, type, name, elevation, tier, ...(slot && { slot }), ...(drawer && { drawer }), countableCount: 1, lastCountedAt: last_counted_at, createdAt: created_at,
  }));
  const ids = countQueue(waiting.sort(compareThings)).slice(0, NEXT_TO_COUNT).map(({ id }) => id);
  const next = ids.length ? await findThings(db, `t.id IN (${ids.map(() => '?').join(', ')})`, ids) : [];
  const hasPlaces = rows.length > 0 || Boolean(await db.first(`SELECT 1 FROM things t WHERE removed_at IS NULL AND type IN ('location', 'bin') AND ${visible('t')} LIMIT 1`));
  return { places: ids.flatMap((id) => next.find((place) => place.id === id) ?? []), home: { toCount: rows.length, hasPlaces } };
}

const BY_NAME = 'lower(t.name), t.created_at, t.id';

export async function findThings(
  db: Queries,
  where: string,
  values: SqlValue[] = [],
  order = BY_NAME,
): Promise<Thing[]> {
  const rows = await db.all<ThingRow>(`${SELECT_THINGS} AND ${where} ORDER BY ${order}`, ...values);
  const parents = [...new Set(rows.map(({ parent_id }) => parent_id).filter((id) => id !== null))];
  const things = rows.map((row) => toThing(row));
  await markPlaces(db, things);
  if (!parents.length) return things;
  const ancestors = await db.all<ThingRow>(
    `${SELECT_THINGS} AND t.id IN (
      WITH RECURSIVE path(id, parent_id) AS (
        SELECT id, parent_id FROM things WHERE id IN (${parents.map(() => '?').join(', ')})
        UNION
        SELECT p.id, p.parent_id FROM things p JOIN path ON p.id = path.parent_id
      )
      SELECT id FROM path)`,
    ...parents,
  );
  const places = new Map(ancestors.map((row) => [row.id, toThing(row)]));
  return things.map((thing) => ({ ...thing, path: pathTo(places, thing.parent) }));
}

export async function getThing(db: Queries, id: string): Promise<Thing> {
  const [thing] = await findThings(db, 't.id = ?', [id]);
  if (!thing) throw fail(404, `#${shortIdOf(id)} does not exist`);
  return thing;
}

export const SHORT_ID = 'substr(t.id, 1, 6)';

/** SQL for the thing that a code names, with the value it needs. The prefix does not count, and an empty code names nothing. */
export function named(code: string, parameter = '?'): [where: string, value: string] {
  const lookup = lookupOf(code);
  if ('id' in lookup) return [`t.id = ${parameter}`, lookup.id];
  if ('shortId' in lookup) return [`${SHORT_ID} = ${parameter}`, lookup.shortId];
  return [`t.old_code = ${parameter}`, lookup.oldCode];
}

/** The ID and the code of today of the thing that a code names, also when its prefix changed or it is an old one. */
export async function findNamed(db: Queries, code: string): Promise<{ id: string; code: string } | undefined> {
  const [where, value] = named(code);
  const row = await db.first<Pick<ThingRow, 'id' | 'type' | 'tier'>>(
    `SELECT t.id, t.type, t.tier FROM things t WHERE ${where} AND t.removed_at IS NULL`,
    value,
  );
  return row && { id: row.id, code: codeOf(row) };
}

/** The ID of the thing that the address of a request names, in any of the ways to write it. */
export async function thingParam(c: Context, db: Queries): Promise<string> {
  return namedId(db, c.req.param('thing') ?? '');
}

export async function namedId(db: Queries, asked: string): Promise<string> {
  const code = readAddressed(asked);
  const found = code && (await findNamed(db, code));
  if (!found) throw fail(404, code ? `${code} does not exist` : 'Not found');
  return found.id;
}

export const listContents = async (db: Queries, id: string) =>
  (await findThings(db, `t.parent_id = ? AND ${hasSome('t')}`, [id])).sort(compareThings);

const usedUpSupply = `t.type = 'consumable' AND t.state IN ('stored', 'for_sale') AND NOT ${hasSome('t')}
  AND NOT EXISTS (SELECT 1 FROM loan_items l WHERE l.thing_id = t.id)`;

const LIST_FILTERS: Record<Exclude<List, 'dates'>, string> = {
  low: `((${usedUpSupply}) OR (t.type = 'consumable' AND t.state = 'stored' AND t.level = 'low'
    AND NOT EXISTS (SELECT 1 FROM loan_items l WHERE l.thing_id = t.id)))`,
  missing: `t.misses > 0 AND ${hasSome('t')}`,
  to_scan: `t.type = 'asset' AND t.one_off_kind IS NOT NULL AND t.state NOT IN ('sold', 'given_away', 'thrown_out')
    AND NOT EXISTS (SELECT 1 FROM thing_attributes v WHERE v.thing_id = t.id AND v.attribute_id = ${SCANNED} AND v.value = 'true')`,
  for_sale: `t.state = 'for_sale' AND ${hasSome('t')}`,
  in_use: "t.state = 'in_use'",
  unplaced: `t.type IN ('asset', 'consumable') AND t.parent_id IS NULL AND t.state IN ('stored', 'for_sale') AND ${hasSome('t')}
    AND NOT EXISTS (SELECT 1 FROM loan_items l WHERE l.thing_id = t.id)`,
  gone: "t.state IN ('sold', 'given_away', 'thrown_out')",
};

export async function matchingThings(
  db: Queries, where: string, values: SqlValue[], order: string, limit: number,
  include?: (matches: Set<string>) => Promise<void>, offset = 0,
  { before = '', from = 'things', suggest, tagged }: {
    before?: string; from?: string; suggest?: ((matches: Set<string>) => Promise<void>) | undefined; tagged?: Set<string> | undefined;
  } = {},
): Promise<Page<Thing>> {
  const bounded = !include && !tagged && Number.isFinite(limit);
  const found = await db.all<{ id: string; total: number }>(
    `${before} SELECT t.id, COUNT(*) OVER () AS total FROM ${from} t
     WHERE t.removed_at IS NULL AND ${from === 'things' ? `${visible('t')} AND ` : ''}${where} ORDER BY ${order}${bounded ? ` LIMIT ?${values.length + 1}` : ''}`,
    ...values, ...(bounded ? [limit] : []),
  );
  const matches = new Set(found.map(({ id }) => id));
  await include?.(matches);
  if (tagged) for (const id of matches) if (!tagged.has(id)) matches.delete(id);
  const total = include || tagged ? matches.size : (found[0]?.total ?? 0);
  if (total < 2) await suggest?.(matches);
  const ids = [...matches].slice(offset, limit);
  const byId = new Map<string, Thing>();
  for (let start = 0; start < ids.length; start += PAGE_SIZE) {
    const batch = ids.slice(start, start + PAGE_SIZE);
    const things = await findThings(db, `t.id IN (${batch.map(() => '?').join(', ')})`, batch);
    for (const thing of things) byId.set(thing.id, thing);
  }
  const rows = ids.flatMap((id) => byId.get(id) ?? []);
  return { rows, total: Math.max(total, matches.size) - (ids.length - rows.length) };
}

export async function listThings(db: Queries, list: List, day = today(), limit = PAGE_SIZE) {
  if (list === 'dates') {
    const tracked = await findThings(db, "(li.thing_id IS NULL OR li.remaining IS NOT NULL) AND t.stock_lots IS NOT NULL AND t.state NOT IN ('sold', 'given_away', 'thrown_out')");
    const rows = tracked.filter(({ lots }) => lots?.some((lot) => lotStatus(lot, day)));
    return { rows, total: rows.length };
  }
  return matchingThings(db, LIST_FILTERS[list], [], 't.last_seen_at DESC, t.created_at DESC, t.id DESC', limit);
}

/** What has this type. What was sold or thrown out comes last. */
export async function listOfType(db: Queries, product: number, limit = PAGE_SIZE) {
  await getProduct(db, product);
  return matchingThings(db, 't.product = ?1', [product], `CASE WHEN ${LIST_FILTERS.gone} THEN 1 ELSE 0 END, ${BY_NAME}`, limit);
}

export async function countLists(db: Queries, dates: number): Promise<Record<List, number>> {
  const columns = Object.entries(LIST_FILTERS).map(
    ([list, filter]) => `COUNT(*) FILTER (WHERE ${filter}) AS ${list}`,
  );
  const counts = await db.first<Record<List, number>>(
    `SELECT ${columns.join(', ')} FROM things t WHERE t.removed_at IS NULL AND ${visible('t')}`,
  );
  return { ...counts!, dates };
}

function stockFor(type: ThingType, quantity: number | null, level: Level | null, estimate?: string | null) {
  if (estimate && (type !== 'consumable' || quantity !== null || level === 'out')) {
    throw fail(409, 'Use an estimate only for a consumable without an exact count, lots or an Out level.');
  }
  if (type !== 'consumable') return { quantity: null, level: null, estimate: null };
  if (quantity !== null) return { quantity, level: null, estimate: null };
  return { quantity: null, level: level ?? ('plenty' as const), estimate: estimate ?? null };
}

async function requireFreeTag(db: Queries, tag: string, id: string): Promise<void> {
  if (!tag) return;
  const [taken] = await findThings(db, 'lower(t.asset_tag) = ? AND t.id <> ?', [tag.toLowerCase(), id]);
  if (taken) throw fail(409, `${tagged(taken)} already has the asset tag ${tag}`);
}

/** Things that were deleted keep their row, so the start of an ID is never given out twice. */
async function newId(db: Queries): Promise<string> {
  await requirePlace(db);
  for (;;) {
    const id = randomId();
    if (!(await db.first('SELECT 1 FROM codes WHERE short_id = ?', shortIdOf(id)))) return id;
  }
}

export const listNames = async (db: Queries): Promise<string[]> =>
  (await db.all<{ name: string }>(`SELECT DISTINCT name FROM things t WHERE removed_at IS NULL AND ${visible('t')} ORDER BY name`)).map(({ name }) => name);

export async function listKinds(db: Queries, except = ''): Promise<string[]> {
  const rows = await db.all<{ kind: string }>(
    `SELECT DISTINCT one_off_kind AS kind FROM things
     WHERE type = 'asset' AND product IS NULL AND one_off_kind IS NOT NULL AND removed_at IS NULL AND id <> ? ORDER BY kind`,
    except,
  );
  return [...new Set([...STARTER_KINDS, ...rows.map(({ kind }) => kind)])];
}

/** The spelling of a kind that something else has already. The only thing of its kind can change the spelling. */
async function kindToSave(db: Queries, kind: string | null | undefined, name: string, type: ThingType, product: number | null, id: string) {
  if (!kind) return null;
  if (type !== 'asset' || product !== null) throw fail(409, 'Only an asset without a type can be a one-off.');
  if (!name) throw fail(400, 'Give the one-off a name.');
  return knownKind(kind, await listKinds(db, id)) ?? kind;
}

function checkNumbers({ barcode = '', serialNumber = '', assetTag = '', identifiers = [] }: Pick<z.output<typeof thingInput>, 'barcode' | 'serialNumber' | 'assetTag' | 'identifiers'>) {
  if ([barcode, serialNumber, assetTag].some(containsPieceLabel)) {
    throw fail(409, 'Put the unit label in Other numbers of this unit.');
  }
  if ([barcode, serialNumber, assetTag, ...identifiers].some(isFnsku)) {
    throw fail(409, 'That is an Amazon stock label (FNSKU). Use the product barcode or ASIN.');
  }
  if ([serialNumber, assetTag, ...identifiers].some((value) => asin(value)?.startsWith('B'))) {
    throw fail(409, 'Put the ASIN in Part numbers on the type.');
  }
}

async function saveIdentifiers(db: Queries, id: string, serialNumber: string, values: string[]): Promise<void> {
  await db.run('DELETE FROM identifiers WHERE thing_id = ?', id);
  for (const value of values.map(cleanUnitNumber)) {
    const plain = unitKey(value);
    if (!plain || plain === unitKey(serialNumber)) continue;
    if (pieceLabel(value)) {
      const taken = await db.first<Pick<Thing, 'id' | 'name' | 'type'>>(
        `SELECT t.id, t.name, t.type FROM identifiers i JOIN things t ON i.thing_id = t.id
         WHERE i.plain = ? AND t.id <> ? AND t.removed_at IS NULL ORDER BY t.id LIMIT 1`, plain, id,
      );
      if (taken) throw fail(409, `This is the same piece as ${tagged({ ...taken, code: codeOf(taken) })}. Its label is already saved.`);
    }
    await db.run(
      'INSERT INTO identifiers (thing_id, value, plain) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
      id,
      value,
      plain,
    );
  }
}

const nameFor = async (db: Queries, type: ThingType, product: number | null, tier: number | null = null, { toolbox, grid }: { toolbox?: object | undefined; grid?: object | undefined } = {}) =>
  defaultName({ type, product: product === null ? null : await getProduct(db, product), tier, toolbox, grid });

export const createThing = (actor: Actor, input: z.output<typeof thingInput>): Promise<string> =>
  changeOnce(actor, ['add', input], (actor) => addThing(actor, input));

export async function addThing(actor: Actor<Queries>, input: z.output<typeof thingInput>): Promise<string> {
  const { db, now } = actor;
  checkNumbers(input);
  const type = input.type ?? 'asset';
  const kinds = [input.split, input.organizer, input.toolbox, input.grid].filter(Boolean).length;
  if (input.hideWhenEmpty !== undefined && (type !== 'bin' || input.organizer || input.toolbox || input.grid)) {
    throw fail(409, 'Only an ordinary or split bin can hide when empty.');
  }
  if (input.binLook && (type !== 'bin' || kinds)) throw fail(409, 'Only an undivided bin can be an ammo case.');
  if (kinds > 1 || (kinds > 0 && type !== 'bin')) throw fail(409, 'A bin is split, an organizer, a toolbox or a case, and nothing else is.');
  if (input.drawer && (type !== 'bin' || !input.parent)) throw fail(409, 'A drawer must be a bin in an organizer.');
  if (input.compartment && !input.parent) throw fail(409, 'Choose the case with this compartment.');
  if (input.binColor && type !== 'bin') throw fail(409, 'Only a bin can have a color.');
  if (input.parent !== null) {
    const problem = placementProblem({ type, name: input.name || 'This' }, await getThing(db, input.parent));
    if (problem) throw fail(409, problem.text);
  }
  const portable = isPlaceType(type) ? (input.portable ?? type === 'bin') : true;
  const tracked = stockLots(type, input);
  const stock = stockFor(type, tracked.quantity ?? input.quantity ?? null, input.level ?? null, input.estimate);
  const id = await newId(db);
  await requireFreeTag(db, input.assetTag ?? '', id);
  const product = input.product ? await chooseProduct(actor, input.product, input) : null;
  const serialNumber = cleanUnitNumber(input.serialNumber ?? '');
  await db.run(
    `INSERT INTO things (id, type, name, description, parent_id, portable, elevation, serial_number, asset_tag,
                         barcode, purchase_date, price_cents, seller, quantity, level, last_seen_at, created_at, product, currency,
                         holds_things, one_off_kind, bin_color, stock_lots, food, bin_look, hide_when_empty, estimate)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26)`,
    id,
    type,
    input.name || (await nameFor(db, type, product, null, input)),
    input.description ?? '',
    input.parent,
    Number(portable),
    input.elevation ?? '',
    serialNumber,
    input.assetTag ?? '',
    input.barcode ?? '',
    input.purchaseDate ?? null,
    input.priceCents ?? null,
    input.seller ?? '',
    stock.quantity,
    stock.level,
    now,
    product,
    input.currency ?? DEFAULT_CURRENCY,
    Number(type === 'asset' && (input.holdsThings ?? false)),
    await kindToSave(db, input.oneOffKind, input.name, type, product, id),
    input.binColor ?? null,
    tracked.json,
    tracked.food,
    input.binLook ?? null,
    input.hideWhenEmpty ? 1 : null,
    stock.estimate,
  );
  await saveIdentifiers(db, id, serialNumber, input.identifiers ?? []);
  if (input.organizer) await db.run('UPDATE things SET organizer = ? WHERE id = ?', JSON.stringify(input.organizer), id);
  if (input.toolbox) await db.run('UPDATE things SET toolbox = ? WHERE id = ?', JSON.stringify({ slots: input.toolbox.slots }), id);
  if (input.grid) await db.run('UPDATE things SET grid = ? WHERE id = ?', JSON.stringify(input.grid), id);
  if (input.drawer) await placeDrawer(db, await getThing(db, id), input.parent!, input.drawer);
  const compartment = input.compartment && await placeInCase(db, id, input.parent!, input.compartment);
  if (input.factoryLogin) await saveFactoryLogin(db, id, type, input.factoryLogin);
  await recordEvent(actor, {
    type: 'added', thing: id, to: input.parent,
    detail: { ...(stock.estimate && { estimate: stock.estimate, level: stock.level! }), ...(input.binColor && { binColor: input.binColor }), ...(tracked.lots && { lots: tracked.lots }), ...(input.drawer && { toDrawer: input.drawer }), ...(compartment && { toCompartment: compartment }) },
  });
  if (input.toolbox) await addCases(actor, id, input.toolbox);
  if (input.attributes) await saveAttributes(actor, { id, type }, input.attributes);
  if (input.split) await applySplit(actor, { id }, [], [], input.split);
  if (input.notes?.length) await addNotes(actor, id, input.notes);
  if (input.tags?.length) await editTags(actor, id, input.tags);
  return id;
}

async function storeNotes(db: Queries, id: string, notes: ThingNote[]) {
  await db.run('UPDATE things SET notes = ? WHERE id = ?', notes.length ? JSON.stringify(notes) : null, id);
}

async function addNotes(actor: Actor<Queries>, id: string, initial: Omit<ThingNote, 'id'>[]) {
  const notes = [];
  for (const note of initial) {
    const event = await recordEvent(actor, { type: 'edited', thing: id, detail: { noteChange: 'added' } });
    notes.push({ ...note, id: event });
  }
  await storeNotes(actor.db, id, notes);
}

type Change = z.output<typeof noteChange>;

export function changeNote(actor: Actor, id: string, input: Change) {
  return changeOnce(actor, ['note', id, input], async (current) => applyNote(current, await getThing(current.db, id), input));
}

export function noteItems(actor: Actor, input: z.output<typeof noteItemsInput>) {
  return changeOnce(actor, ['note-items', input], async (current) => {
    const ids = 'items' in input ? input.items : input.undo.map(({ id }) => id);
    const things = await findThings(current.db, `t.id IN (${ids.map(() => '?').join(', ')})`, ids);
    if (things.length !== ids.length) throw fail(409, 'Something was removed. Check the list and try again.');
    const undo = [];
    const events = new Map('undo' in input ? input.undo.map(({ id, event }) => [id, event]) : []);
    for (const thing of things) {
      const change = 'note' in input ? input.note : { undo: events.get(thing.id)! };
      const event = await applyNote(current, thing, change);
      undo.push({ id: thing.id, event });
    }
    return { undo };
  });
}

async function applyNote(current: Actor<Queries>, thing: Thing, input: Change) {
  const { db } = current;
  const { id } = thing;
  requireAvailable(thing);
  const notes = thing.notes ?? [];
  if ('undo' in input) {
    const last = await db.first<{ id: number; detail: string }>(
      'SELECT id, detail FROM events WHERE thing_id = ? ORDER BY id DESC LIMIT 1', id,
    );
    const { noteChange, previousNote } = JSON.parse(last?.detail ?? '{}') as EventDetail;
    if (last?.id !== input.undo || !noteChange || noteChange === 'undone') {
      throw fail(409, 'Something else happened since that note changed.');
    }
    const event = await recordEvent(current, { type: 'edited', thing: id, detail: { noteChange: 'undone' }, restores: last.id });
    const restored = notes.filter((note) => note.id !== last.id);
    if (previousNote) restored.splice(previousNote.index, 0, { ...previousNote.note, id: event });
    await storeNotes(db, id, restored);
    return event;
  }
  const index = notes.findIndex((note) => note.id === input.id);
  const previous = notes[index];
  if (input.id && !previous) throw fail(409, 'This note changed. Open it again to see the latest version.');
  if (!previous && notes.length >= MAX_NOTES) throw fail(409, `A thing can have up to ${MAX_NOTES} notes.`);
  const event = await recordEvent(current, {
    type: 'edited', thing: id,
    detail: {
      noteChange: 'remove' in input ? 'removed' : previous ? 'edited' : 'added',
      ...(previous && { previousNote: { index, note: previous } }),
    },
  });
  if ('remove' in input) notes.splice(index, 1);
  else notes.splice(previous ? index : notes.length, previous ? 1 : 0, { ...input, id: event });
  await storeNotes(db, id, notes);
  return event;
}

async function addCases(actor: Actor<Queries>, parent: string, { slots, grid = DEFAULT_GRID, cases }: NonNullable<z.output<typeof thingInput>['toolbox']>) {
  for (const [index, each] of (cases ?? Array.from({ length: slots }, () => ({ name: '', grid }))).entries()) {
    if (each) await addThing(actor, { type: 'bin', name: each.name, parent, grid: each.grid ?? grid, drawer: String(index + 1) });
  }
}

function doorLayout(doors: Door[] = [], look: Thing['look'], levels: number) {
  if (!doors.length) return null;
  if (look !== 'built-in') throw fail(409, 'Only a built-in shelf can have doors.');
  const ordered = doors.toSorted((a, b) => a.from - b.from);
  if (ordered.some(({ from, to }, i) => from > to || to > levels || (i > 0 && from <= ordered[i - 1]!.to))) {
    throw fail(409, `Choose separate door ranges within levels 1 to ${levels}.`);
  }
  return JSON.stringify(ordered);
}

type NewPart = Pick<Thing, 'name' | 'description' | 'parent' | 'portable' | 'look' | 'tier' | 'slot'> & { doors?: string | null };

async function addPart({ db, now }: Actor<Queries>, part: NewPart): Promise<string> {
  const id = await newId(db);
  await db.run(
    `INSERT INTO things (id, type, name, description, parent_id, portable, tier, look, slot, doors, last_seen_at, created_at)
     VALUES (?1, 'bin', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)`,
    id,
    part.name || (await nameFor(db, 'bin', null, part.tier)),
    part.description,
    part.parent,
    Number(part.portable),
    part.tier,
    part.look,
    part.slot ?? null,
    part.doors ?? null,
    now,
  );
  return id;
}

const addTier = (actor: Actor<Queries>, shelf: string, tier: number) =>
  addPart(actor, { name: '', description: '', parent: shelf, portable: false, look: null, tier });

/** Adds shelves that are the same, with all of their tiers, and returns the IDs of the shelves. */
export const createShelves = (actor: Actor, input: z.output<typeof shelvesInput>): Promise<string[]> =>
  changeOnce(actor, ['add shelves', input], async (actor) => {
    const { db } = actor;
    const { name, description, parent, portable, look, tiers, count } = input;
    if (look === 'built-in' && portable) throw fail(409, 'A built-in shelf is stationary.');
    const doors = doorLayout(input.doors, look, tiers);
    if (parent !== null) {
      const problem = placementProblem({ type: 'bin', name: name || 'This' }, await getThing(db, parent));
      if (problem) throw fail(409, problem.text);
    }
    const taken = await db.all<{ name: string }>("SELECT name FROM things WHERE type IN ('location', 'bin') AND removed_at IS NULL");
    const ids: string[] = [];
    for (const each of numberedNames(name, count, taken.map(({ name }) => name))) {
      const shelf = await addPart(actor, { name: each, description, parent, portable, look, doors, tier: 0 });
      for (let tier = 1; tier <= tiers; tier++) await addTier(actor, shelf, tier);
      await recordEvent(actor, { type: 'added', thing: shelf, to: parent });
      if (input.notes?.length) await addNotes(actor, shelf, input.notes);
      if (input.tags?.length) await editTags(actor, shelf, input.tags);
      ids.push(shelf);
    }
    return ids;
  });

/** Each shelf, followed by its tiers from the top down. */
export async function listShelves(db: Queries, ids: string[], tiers: number): Promise<Thing[]> {
  const list = ids.map(() => '?').join(', ');
  const parts = await findThings(db, `(t.id IN (${list}) OR (t.tier > 0 AND t.parent_id IN (${list})))`, [...ids, ...ids]);
  return ids.flatMap((id) => {
    const shelf = parts.find((part) => part.id === id);
    const levels = parts.filter((part) => part.parent === id && isTier(part));
    if (!shelf || levels.length !== tiers) throw fail(409, 'These shelves were saved and then changed. Check them before printing.');
    return [shelf, ...levels.sort(compareThings)];
  });
}

const standing = ({
  id, code, type, name, elevation, portable, sighting, tier, state, contentCount, split, binColor, binLook, firstDate, directDates, organizer, drawer, toolbox, grid,
}: Thing): Standing => ({
  id, code, type, name, elevation, portable, sighting, tier, state, contentCount,
  ...(split && { split }), ...(binColor && { binColor }), ...(firstDate && { firstDate }),
  ...(binLook && { binLook }),
  ...(directDates && { directDates }),
  ...(organizer && { organizer }), ...(drawer && { drawer }), ...(toolbox && { toolbox }), ...(grid && { grid }),
});

export async function nearbyDrawers(db: Queries, thing: Thing) {
  if (isUsedUp(thing)) return {};
  const path = [...thing.path, thing];
  const index = path.findLastIndex((node) => node.drawer);
  const owner = thing.path[index - 1];
  if (!owner || !isFrame(owner)) return {};
  const drawers = await findThings(db, 't.parent_id = ? AND t.drawer_owner = t.parent_id AND t.drawer IS NOT NULL', [owner.id]);
  const nearby = drawers.filter((bin) => !bin.hidden || bin.id === path[index]!.id);
  const reservedNearby = drawers.filter((bin) => bin.hidden && bin.id !== path[index]!.id).map((bin) => bin.drawer!);
  return { nearbyDrawers: nearby.map(standing), ...(reservedNearby.length && { reservedNearby }) };
}

/** SQL for shelves with their tiers and what is on them, down through every shelf that stands on one of those. */
const standingOn = (shelves: string[]) => `t.id IN (
  WITH RECURSIVE drawn (id, tier) AS (
    SELECT id, tier FROM things WHERE id IN (${shelves.map(() => '?').join(', ')})
    UNION
    SELECT c.id, c.tier FROM things c JOIN drawn d ON d.id = c.parent_id WHERE d.tier IS NOT NULL AND ${hasSome('c')}
  )
  SELECT id FROM drawn)`;

/** The shelf around something. If that one stands on a level itself, the shelf below it, down to the one on the floor. */
function shelfAround(path: PathNode[]): PathNode[] {
  let at = path.findLastIndex(isShelf);
  while (at >= 2 && isTier(path[at - 1]!)) at -= 2;
  return path.slice(at, at + 1);
}

/** What there is to draw for a thing: itself, the shelves right in it, or the shelf around it. */
export async function listRacks(db: Queries, thing: Thing, contents: Thing[]): Promise<RackView[]> {
  if (isUsedUp(thing)) return [];
  const inside = isShelf(thing) ? [thing] : contents.filter(isShelf);
  const shown = (inside.length > 0 ? inside : shelfAround(thing.path)).map(({ id }) => id);
  return drawRacks(db, shown);
}

export async function datedThings(db: Queries, day: string) {
  const { rows: things } = await listThings(db, 'dates', day);
  const shelves = new Set(things.flatMap((thing) => shelfAround(thing.path).map(({ id }) => id)));
  return { things, racks: await drawRacks(db, [...shelves]) };
}

async function drawRacks(db: Queries, shown: string[]): Promise<RackView[]> {
  if (shown.length === 0) return [];
  const parts = await findThings(db, standingOn(shown), shown);
  const groups = Map.groupBy(parts.filter((part) => !part.hidden), ({ parent }) => parent);
  const on = ({ id }: Thing) => (groups.get(id) ?? []).sort(compareThings);
  const rackOf = (shelf: Thing): RackView => ({
    shelf: { ...standing(shelf), look: shelf.look!, ...(shelf.doors && { doors: shelf.doors }) },
    levels: on(shelf).filter(isTier).map((level) => ({
      level: standing(level),
      things: on(level).map((each) => (isShelf(each) ? { ...standing(each), rack: rackOf(each) } : standing(each))),
    })),
  });
  const racks = parts.filter(({ id }) => shown.includes(id)).sort(compareThings).map(rackOf);
  await placeBins(db, racks);
  return racks;
}

async function removeHints(db: Queries, places: { id: string }[]) {
  if (!places.length) return [];
  const rows = await db.all<{ photo_id: string | null }>(
    `DELETE FROM place_hints WHERE thing_id IN (${places.map(() => '?').join(', ')}) RETURNING photo_id`,
    ...places.map(({ id }) => id),
  );
  const files = rows.flatMap(({ photo_id }) => photo_id ? [{ id: photo_id }] : []);
  await queueRemovals(db, files);
  return files;
}

/** What was used up in a place that goes away was last in the place around that. */
const keepLastPlace = (db: Queries, leaving: { id: string }[], around: string | null) => db.run(
  `UPDATE things SET parent_id = ? WHERE removed_at IS NULL AND parent_id IN (${leaving.map(() => '?').join(', ')})`,
  around, ...leaving.map(({ id }) => id),
);

/** Tiers come and go at the top, so those that stay keep their number and their ID. */
async function setTiers(actor: Actor<Queries>, shelf: Thing, wanted: number) {
  const { db, now } = actor;
  const tiers = (await listContents(db, shelf.id)).filter(isTier);
  const leaving = tiers.filter(({ tier }) => tier! > wanted);
  const full = leaving.filter(hasContents).map(tagged);
  if (full.length > 0) throw fail(409, `Move everything off ${new Intl.ListFormat('en').format(full.reverse())} first.`);
  for (const { id, tier } of leaving) {
    await db.run('UPDATE things SET removed_at = ?, parent_id = NULL WHERE id = ?', now, id);
    await recordEvent(actor, { type: 'removed', thing: id, from: shelf.id, detail: { tier: tier! } });
  }
  if (leaving.length) await keepLastPlace(db, leaving, shelf.id);
  for (let tier = tiers.length + 1; tier <= wanted; tier++) {
    const id = (await bringBackPart(actor, shelf.id, tier)) ?? (await addTier(actor, shelf.id, tier));
    await recordEvent(actor, { type: 'added', thing: id, to: shelf.id, detail: { tier } });
  }
  return removeHints(db, leaving);
}

async function bringBackPart({ db, now }: Actor<Queries>, owner: string, position: number | string): Promise<string | undefined> {
  const old = await db.first<{ id: string }>(
    `SELECT t.id FROM things t JOIN events e ON e.thing_id = t.id
     WHERE t.${typeof position === 'number' ? 'tier' : 'slot'} = ? AND t.removed_at IS NOT NULL AND e.type = 'removed' AND e.from_id = ?
     ORDER BY e.id DESC LIMIT 1`,
    position,
    owner,
  );
  if (old) await db.run('UPDATE things SET removed_at = NULL, parent_id = ?, last_seen_at = ? WHERE id = ?', owner, now, old.id);
  return old?.id;
}

export async function splitDetails(db: Queries, bin: Thing, contents: Thing[]) {
  const slotContents = bin.split
    ? await findThings(db, `t.parent_id IN (SELECT id FROM things WHERE parent_id = ? AND slot IS NOT NULL) AND ${hasSome('t')}`, [bin.id])
    : [];
  const places = [...contents, ...slotContents].map(({ id, parent, name, slot, drawer, compartment }) => [id, parent, name, slot, drawer, compartment]);
  return { slotContents, splitVersion: fingerprint([bin.id, bin.split, bin.organizer, bin.toolbox, bin.grid, places, ...(bin.binLook ? [bin.binLook] : [])]) };
}

export async function placeDrawer(db: Queries, bin: Thing, parent: string, drawer: string) {
  const owner = await getThing(db, parent);
  requireAvailable(owner);
  const size = sizeAt(owner, drawer);
  if (!isBin(bin) || !size) throw fail(409, owner.toolbox ? `Choose a case and a slot in ${tagged(owner)}.` : `Choose a bin and a drawer position in ${tagged(owner)}.`);
  if (!fitsFrame(bin, owner, drawer)) throw fail(409, owner.toolbox ? `${tagged(bin)} is not a case.` : `${tagged(bin)} does not fit at ${drawer}.`);
  if (await db.first('SELECT id FROM things WHERE parent_id = ? AND drawer_owner = parent_id AND drawer = ? AND id <> ?', parent, drawer, bin.id)) {
    throw fail(409, owner.toolbox ? `There is already a case in slot ${drawer}.` : `There is already a drawer at ${drawer}.`);
  }
  await db.run('UPDATE things SET drawer = ?, drawer_owner = ?, drawer_size = ? WHERE id = ?', drawer, parent, size, bin.id);
}

/** The compartment that the cell is a part of, where the thing lies from now on. */
async function placeInCase(db: Queries, id: string, parent: string, cell: string): Promise<string> {
  const owner = await getThing(db, parent);
  requireAvailable(owner);
  const compartment = compartmentAt(owner.grid, cell);
  if (!compartment) throw fail(409, owner.grid ? `${tagged(owner)} has no compartment ${cell}.` : `${tagged(owner)} is not a case.`);
  await db.run('UPDATE things SET compartment = ?, compartment_owner = ? WHERE id = ?', compartment, parent, id);
  return compartment;
}

/** For something that is back in its case. If the compartment is gone by now, it is loose in there. */
export async function putBackInCase(db: Queries, id: string, parent: string | null, cell: string | undefined): Promise<void> {
  if (parent && cell && compartmentAt((await getThing(db, parent)).grid, cell)) await placeInCase(db, id, parent, cell);
}

type Arrangement = Pick<z.output<typeof organizerInput>, 'organizer' | 'toolbox' | 'grid'>;

/** Makes a bin an organizer, a toolbox or a case, changes the places in it, or makes it an ordinary bin again. */
export function arrangeBin(actor: Actor, id: string, input: Arrangement & { version: string }) {
  return changeOnce(actor, ['organizer', id, input], async (actor) => {
    const { db } = actor;
    const bin = await getThing(db, id);
    requireAvailable(bin);
    const { organizer, toolbox, grid } = input;
    const next = organizer !== undefined ? { organizer } : toolbox !== undefined ? { toolbox } : { grid };
    const [[kind, layout]] = Object.entries(next) as [[keyof Arrangement, object | null]];
    const others = (['organizer', 'toolbox', 'grid'] as const).filter((each) => each !== kind);
    if (!isBin(bin) || bin.split || others.some((each) => bin[each])) throw fail(409, 'Only an ordinary bin can become an organizer, a toolbox or a case.');
    if (layout && bin.hideWhenEmpty) throw fail(409, 'Turn off Hide when empty before changing this bin’s layout.');
    const contents = await listContents(db, id);
    if (input.version !== (await splitDetails(db, bin, contents)).splitVersion) {
      throw fail(409, `This bin changed. Open it again before changing the ${toolbox !== undefined ? 'slots' : grid !== undefined ? 'compartments' : 'rows'}.`);
    }
    if (kind === 'grid' && !layout) {
      if (bin.drawer && bin.drawerSize === CASE_SIZE) throw fail(409, 'Take this case out of its toolbox first.');
      await db.run('UPDATE things SET compartment = NULL, compartment_owner = NULL WHERE compartment_owner = ?', id);
    }
    for (const child of kind === 'grid' ? [] : looseIn(contents, { [kind]: layout ?? undefined })) {
      requireAvailable(child);
      await db.run('UPDATE things SET drawer = NULL, drawer_owner = NULL, drawer_size = NULL WHERE id = ?', child.id);
      await recordEvent(actor, { type: 'moved', thing: child.id, from: id, to: id, detail: { fromDrawer: child.drawer! } });
    }
    const plain = { type: bin.type, product: null };
    const renamed = bin.name === defaultName({ ...plain, [kind]: bin[kind] }) ? defaultName({ ...plain, [kind]: layout }) : bin.name;
    await db.run(`UPDATE things SET ${kind} = ?, name = ?, bin_look = ? WHERE id = ?`, layout && JSON.stringify(layout), renamed, layout ? null : bin.binLook ?? null, id);
    await recordEvent(actor, { type: 'edited', thing: id, detail: next });
  });
}

async function applySplit(
  actor: Actor<Queries>, bin: Pick<Thing, 'id' | 'split' | 'binLook'>, contents: Thing[], inside: Thing[], split: Split | null, into?: string,
) {
  const { db, now } = actor;
  const { wanted, loose, leaving, keeping } = splitPlan(bin, contents, split);
  if (into !== undefined && !wanted.includes(into)) throw fail(400, 'Choose a slot in the new split.');
  const rehome = async (thing: Thing, to: string) => {
    requireAvailable(thing);
    await db.run('UPDATE things SET parent_id = ? WHERE id = ?', to, thing.id);
    await recordEvent(actor, { type: 'moved', thing: thing.id, from: thing.parent, to });
  };
  for (const { id } of leaving) {
    for (const thing of inside) if (thing.parent === id) await rehome(thing, bin.id);
    await db.run('UPDATE things SET removed_at = ?, parent_id = NULL WHERE id = ?', now, id);
    await recordEvent(actor, { type: 'removed', thing: id, from: bin.id });
  }
  if (leaving.length) await keepLastPlace(db, leaving, bin.id);
  const renumbered = keeping.filter(({ slot, position }) => slot.slot !== position);
  // All of them give up their number first, because two slots of a bin never have the same one.
  for (const { slot } of renumbered) await db.run('UPDATE things SET slot = NULL WHERE id = ?', slot.id);
  for (const { slot, position } of renumbered) {
    await db.run('UPDATE things SET slot = ?, name = ? WHERE id = ?', position, slot.name === slot.slot ? position : slot.name, slot.id);
  }
  const places = new Map(keeping.map(({ slot, position }) => [position, slot.id]));
  for (const slot of wanted) {
    if (places.has(slot)) continue;
    const id = (await bringBackPart(actor, bin.id, slot)) ?? (await addPart(actor, {
      name: slot, slot, parent: bin.id, portable: false, tier: null, look: null, description: '',
    }));
    places.set(slot, id);
    await recordEvent(actor, { type: 'added', thing: id, to: bin.id });
  }
  if (into) for (const thing of loose) await rehome(thing, places.get(into)!);
  await db.run('UPDATE things SET split = ?, bin_look = ? WHERE id = ?', split ? JSON.stringify(split) : null, split ? null : bin.binLook ?? null, bin.id);
  return removeHints(db, leaving);
}

export async function splitBin(actor: Actor, id: string, input: z.output<typeof splitInput>) {
  let removed: { id: string }[] = [];
  await changeOnce(actor, ['split', id, input], async (actor) => {
    const bin = await getThing(actor.db, id);
    requireAvailable(bin);
    if (!isBin(bin)) throw fail(409, 'Only a bin can be split.');
    if (bin.organizer) throw fail(409, 'Remove the organizer rows before splitting this bin.');
    if (bin.toolbox || bin.grid) throw fail(409, 'A toolbox or a case cannot be split.');
    const contents = await listContents(actor.db, id);
    const { slotContents, splitVersion } = await splitDetails(actor.db, bin, contents);
    if (input.version !== splitVersion) throw fail(409, 'This bin changed. Close the split and open it again to see what is inside.');
    removed = await applySplit(actor, bin, contents, slotContents, input.split, input.into);
  });
  return removed;
}

type Edit = z.output<typeof thingPatch>;

const itemFields = (thing: Thing | EditedThing) => [
  thing.assetTag, thing.barcode, thing.purchaseDate, thing.priceCents, thing.currency, thing.seller,
];

function binFields(thing: Thing, patch: Edit = {}) {
  const { binColor = thing.binColor, binLook = thing.binLook, hideWhenEmpty = thing.hideWhenEmpty } = patch;
  return { binColor: thing.slot ? undefined : binColor, binLook, hideWhenEmpty };
}

export const editVersion = (thing: Thing, contents: Thing[], attributes: AttributeValue[], login?: string) => fingerprint([
  thing.type, thing.name, thing.description, thing.portable, thing.elevation, thing.product?.id,
  serialToStore(thing), thing.identifiers, ...itemFields(thing), thing.quantity, thing.level, ...(thing.estimate ? [thing.estimate] : []),
  ...(isShelf(thing) ? [thing.look, contents.filter(isTier).length] : []),
  ...(thing.doors ? [thing.doors] : []),
  ...(thing.type === 'location' ? contents.filter((place) => place.type === 'location').map(({ id, name, portable }) => [id, name, portable]) : []),
  ...Object.values(binFields(thing)).filter(Boolean),
  ...(thing.oneOffKind ? [thing.oneOffKind] : []),
  ...(thing.type === 'asset' && thing.holdsThings ? [{ holdsThings: true }] : []),
  ...(thing.tags ? [thing.tags] : []),
  ...(thing.lots ? [thing.food, thing.lots] : []),
  ...attributes,
  ...(login ? [login] : []),
]);

export async function deleteVersion(db: Queries, thing: Thing, files: { id: string }[], attributes: AttributeValue[], login?: string) {
  const dependents = isShelf(thing) || thing.split
    ? await db.all('SELECT id, tier, slot, name, description, notes, elevation, last_counted_at FROM things WHERE parent_id = ? AND (tier > 0 OR slot IS NOT NULL) ORDER BY id', thing.id)
    : isPlaceType(thing.type) ? [] : await db.all('SELECT id, line, quantity FROM arrivals WHERE thing_id = ? ORDER BY id', thing.id);
  return fingerprint([thing, files.map(({ id }) => id).sort(), ...attributes, ...(login ? [login] : []), ...dependents]);
}

async function makeLevels(actor: Actor<Queries>, location: Thing, contents: Thing[], codes: string[]) {
  const { db } = actor;
  const remaining = new Set(contents);
  const ordered = codes.map((code) => {
    const address = readAddressed(code)!;
    const child = contents.find((place) => isNamedBy(address, place));
    if (!child || child.type !== 'location' || !remaining.delete(child)) {
      throw fail(409, 'Choose each location directly inside the shelf once, from the bottom up.');
    }
    requireAvailable(child);
    return child;
  });
  if (remaining.size) throw fail(409, 'Every place inside must become a level. Move anything else out first.');
  const nested = await db.first(
    `SELECT 1 FROM things c JOIN things p ON p.id = c.parent_id
     WHERE p.parent_id = ? AND c.type = 'location' AND c.removed_at IS NULL LIMIT 1`,
    location.id,
  );
  if (nested) throw fail(409, 'Move the locations inside the new levels out first. A level can hold bins and items, not locations.');
  for (const [index, child] of ordered.entries()) {
    await db.run("UPDATE things SET type = 'bin', tier = ?, portable = 0 WHERE id = ?", index + 1, child.id);
    await recordEvent(actor, { type: 'edited', thing: child.id });
  }
}

/** The way back from `makeLevels`, for a shelf that was made by mistake or in the wrong order. */
async function makeLocations(actor: Actor<Queries>, levels: Thing[]) {
  for (const { id } of levels) {
    await actor.db.run("UPDATE things SET type = 'location', tier = NULL WHERE id = ?", id);
    await recordEvent(actor, { type: 'edited', thing: id });
  }
}

const hasContents = (thing: Thing) => thing.contentCount > 0 || thing.hasHiddenContents;

async function checkEdit(db: Queries, current: Thing, patch: Edit) {
  const { id } = current;
  const { version, tiers } = patch;
  const login = current.type === 'asset' ? await loginRevision(db, id) : undefined;
  const contents = version !== undefined || (isShelf(current) && tiers === undefined) ? await listContents(db, id) : [];
  if (version !== undefined) {
    const attributes = await thingAttributes(db, current);
    const willHold = (patch.type ?? current.type) === 'asset' && (patch.holdsThings ?? current.holdsThings);
    const keepsHolding = current.type === 'asset' && willHold === current.holdsThings;
    if (version !== editVersion(current, contents, attributes, login) &&
        !(keepsHolding && version === editVersion({ ...current, holdsThings: !current.holdsThings }, contents, attributes, login))) {
      throw fail(409, 'This changed while you were editing it. Open it again to see the latest version.');
    }
  }
  return { login, contents };
}

async function editedThing(actor: Actor<Queries>, current: Thing, patch: Edit, contents: Thing[]) {
  const { version, product, tiers, levels, factoryLogin, attributes, binColor, binLook, lots, food, estimate, addTags, removeTags, ...rest } = patch;
  if (levels) {
    if (current.type !== 'location' || tiers !== undefined || (patch.type && patch.type !== 'bin')) {
      throw fail(409, 'Only a location can become a shelf from existing levels.');
    }
    if (!version) throw fail(409, 'Reopen this location to check the order of its levels.');
    await makeLevels(actor, current, contents, levels);
  }
  const opened = isShelf(current) && patch.type === 'location';
  if (opened) {
    if (tiers !== undefined || patch.look || patch.doors) throw fail(409, 'A location has no levels, look or doors.');
    if (!version) throw fail(409, 'Reopen this shelf to check its levels.');
    await makeLocations(actor, contents.filter(isTier));
  }
  const next = {
    ...current,
    ...rest,
    ...(levels && { type: 'bin' as const, tier: 0, look: patch.look ?? LOOKS[0] }),
    ...(opened && { tier: null, look: null }),
    name: patch.name || current.name,
    serialNumber: cleanUnitNumber(patch.serialNumber ?? serialToStore(current)),
  };
  if (isPlaceType(next.type) !== isPlaceType(current.type)) {
    throw fail(409, 'A location or bin cannot become an item, or the other way around');
  }
  if (next.type !== current.type && current.tier !== null && !opened) {
    throw fail(409, 'A shelf and its levels cannot become anything else');
  }
  if (next.type !== current.type && (current.slot || current.split)) throw fail(409, 'A split bin and its slots cannot become anything else.');
  if (next.type !== current.type && (isFrame(current) || current.grid || current.drawerSize)) throw fail(409, 'An organizer, toolbox, drawer or case must stay a bin.');
  return next;
}

type EditedThing = Awaited<ReturnType<typeof editedThing>>;

function editLayout(current: Thing, next: EditedThing, patch: Edit, contents: Thing[]) {
  const { tiers, levels, binColor, binLook } = patch;
  if (binColor !== undefined && !isBin(next)) throw fail(409, 'Only a bin can have its own color.');
  if (patch.hideWhenEmpty !== undefined && (!isBin(next) || isFrame(next) || next.grid)) {
    throw fail(409, 'Only an ordinary or split bin can hide when empty.');
  }
  if (binLook !== undefined && (!isBin(next) || next.split || isFrame(next) || next.grid)) {
    throw fail(409, 'Only an undivided bin can be an ammo case.');
  }
  if ((tiers !== undefined || patch.look !== undefined || patch.doors !== undefined) && !isShelf(next)) throw fail(409, `${tagged(current)} is not a shelf`);
  if (next.look === 'built-in' && patch.portable) throw fail(409, 'A built-in shelf is stationary.');
  const doors = patch.doors ?? (next.look === 'built-in' ? current.doors : undefined);
  const layout = doorLayout(doors, next.look, levels?.length ?? tiers ?? contents.filter(isTier).length);
  const portable = isPlaceType(next.type) ? next.look !== 'built-in' && next.portable && !isPart(current) : true;
  return { layout, portable };
}

async function checkConversion(db: Queries, current: Thing, next: EditedThing, patch: Edit, login: string | undefined) {
  const { id } = current;
  const { levels, factoryLogin } = patch;
  if (next.type === 'location' && current.type === 'bin' && current.parent !== null) {
    const problem = placementProblem(next, await getThing(db, current.parent));
    if (problem) throw fail(409, problem.text);
  }
  if (!levels && next.type === 'bin' && current.type === 'location') {
    const inside = await db.first("SELECT id FROM things WHERE parent_id = ? AND type = 'location' LIMIT 1", id);
    if (inside) throw fail(409, 'Move the locations out before making this a bin');
  }
  if (next.type === 'consumable' && hasContents(current)) {
    throw fail(409, 'Move everything out of it before making it a consumable');
  }
  if (current.type === 'asset' && next.type === 'consumable' && current.state === 'in_use') {
    throw fail(409, `Put ${tagged(current)} back before making it a consumable.`);
  }
  if (next.type !== 'asset' && login && factoryLogin !== null) {
    throw fail(409, 'Remove the factory login before making this a consumable.');
  }
  if (current.oneOffKind && !next.oneOffKind && await db.first(
    `SELECT 1 FROM thing_manuals m JOIN things t ON m.thing_id = t.id WHERE m.manual_id = ? AND t.removed_at IS NULL
     UNION ALL SELECT 1 FROM product_manuals WHERE manual_id = ? LIMIT 1`, id, id,
  )) throw fail(409, 'Unlink what this manual belongs to before changing it from a one-off.');
  if (patch.holdsThings === false && current.type === 'asset' && hasContents(current)) {
    throw fail(409, `Something is inside ${tagged(current)}. Move everything out before you turn off that things can go in it.`);
  }
}

async function editStock(db: Queries, current: Thing, next: EditedThing, patch: Edit) {
  const { id } = current;
  const { lots, food, version, estimate } = patch;
  const switchedToLevel = (patch.level || estimate) && patch.quantity === undefined;
  if ((lots !== undefined || food !== undefined) && !version) throw fail(409, 'Reopen this item before editing its lots.');
  const tracked = stockLots(next.type, patch, current);
  const quantity = tracked.quantity ?? (switchedToLevel ? null : next.quantity);
  const keepEstimate = next.type === 'consumable' && patch.quantity == null && !tracked.lots && next.level !== 'out';
  const level = estimate && !patch.level && next.level === 'out' ? 'plenty' : next.level;
  const stock = stockFor(next.type, quantity, level, estimate === undefined && keepEstimate ? current.estimate : estimate);
  const levelOnly = (item: { quantity: number | null; estimate?: string | null }) => item.quantity === null && !item.estimate;
  if (next.type !== current.type || levelOnly(stock) !== levelOnly(current)) {
    if (await db.first('SELECT 1 FROM arrivals WHERE thing_id = ? LIMIT 1', id)) {
      throw fail(409, 'Unlink this item from its orders before changing how it is counted.');
    }
  }
  return { stock, tracked };
}

async function recordStockEdit(actor: Actor<Queries>, current: Thing, next: EditedThing, { stock, tracked }: Awaited<ReturnType<typeof editStock>>) {
  const { id } = current;
  if (tracked.lots && tracked.json !== JSON.stringify(current.lots)) {
    await recordEvent(actor, { type: 'counted', thing: id, from: next.parent, detail: { lots: tracked.lots, left: stock.quantity! } });
  } else if (next.type === 'consumable' && (stock.estimate || current.estimate) &&
      (stock.estimate !== current.estimate || stock.level !== current.level)) {
    await recordEvent(actor, { type: 'counted', thing: id, from: next.parent, detail: {
      ...(stock.estimate && { estimate: stock.estimate }), ...(stock.level ? { level: stock.level } : { left: stock.quantity! }),
    } });
  } else if (!current.lots && current.quantity !== null && stock.quantity !== null && current.quantity !== stock.quantity) {
    await recordEvent(actor, { type: 'counted', thing: id, from: next.parent, detail: { previousQuantity: current.quantity, left: stock.quantity } });
  }
}

export async function updateThing(actor: Actor, id: string, patch: Edit) {
  const { kind } = actor.db;
  let removed: { id: string }[] = [];
  await changeOnce(actor, ['edit', id, patch], async (actor) => {
    actor.changedThings?.add(id);
    const { db } = actor;
    const current = await getThing(db, id);
    requireAvailable(current);
    checkNumbers(patch);
    const { login, contents } = await checkEdit(db, current, patch);
    const { product: choice, factoryLogin, attributes, tiers, addTags, removeTags } = patch;
    if ((addTags || removeTags) && Object.keys(patch).every((key) => ['version', 'addTags', 'removeTags'].includes(key))) {
      return editTags(actor, id, addTags, removeTags);
    }

    const next = await editedThing(actor, current, patch, contents);
    const { layout, portable } = editLayout(current, next, patch, contents);
    await checkConversion(db, current, next, patch, login);
    const { stock, tracked } = await editStock(db, current, next, patch);
    await requireFreeTag(db, next.assetTag, id);
    const product = choice ? await chooseProduct(actor, choice, patch) : choice === null ? null : (current.product?.id ?? null);
    const isRetyped = product !== null && product !== current.product?.id;
    const oldLogin = login ? await readLogin(db, id) : undefined;
    const isUnnamed = patch.name === '' || (patch.name === undefined && isRetyped && next.type === 'asset' && isDefaultName(current));
    const previousBinColor = isBin(current) ? current.binColor : undefined;
    const bin = isBin(next) ? binFields(current, patch) : undefined;
    const color = bin?.binColor ?? null;
    await db.run(
      `UPDATE things SET product = ?, type = ?, name = ?, description = ?, portable = ?, elevation = ?, serial_number = ?,
                         asset_tag = ?, barcode = ?, purchase_date = ?, price_cents = ?, currency = ?, seller = ?,
                         quantity = ?, level = ?, estimate = ?, holds_things = ?, tier = ?, look = ?, doors = ?, one_off_kind = ?, bin_color = ?, stock_lots = ?, food = ?, bin_look = ?, hide_when_empty = ?
       WHERE id = ?`,
      product,
      next.type,
      isUnnamed ? current.slot ?? await nameFor(db, next.type, product, next.tier, current) : next.name,
      next.description,
      Number(portable),
      next.elevation,
      next.serialNumber,
      ...itemFields(next),
      stock.quantity,
      stock.level,
      stock.estimate,
      Number(next.type === 'asset' && next.holdsThings),
      next.tier,
      next.look,
      layout,
      await kindToSave(db, next.oneOffKind, patch.name ?? current.name, next.type, product, id),
      color,
      tracked.json,
      tracked.food,
      bin?.binLook ?? null,
      bin?.hideWhenEmpty ? 1 : null,
      id,
    );
    if ((stock.quantity ?? 1) > 0 && stock.level !== 'out') await comeBack(db, current);
    if (color !== (previousBinColor ?? null)) {
      await recordEvent(actor, { type: 'bin_color', thing: id, detail: { binColor: color, ...(previousBinColor && { previousBinColor }) } });
    }
    await saveIdentifiers(db, id, next.serialNumber, next.identifiers);
    const removedCodes = attributes ? await saveAttributes(actor, next, attributes) : [];
    const saved = await db.first<ThingRow>(`${SELECT_THINGS} AND t.id = ?`, id);
    await recordEdits(actor, current, toThing(saved!), {
      kind, removedCodes, login: [...Object.values(oldLogin ?? {}), ...Object.values(factoryLogin ?? {})],
    });
    await protectSubjects(actor, removedCodes, factoryLogin !== undefined ? oldLogin : undefined);
    if (factoryLogin !== undefined) await saveFactoryLogin(db, id, next.type, factoryLogin);
    if (tiers !== undefined) removed = await setTiers(actor, current, tiers);
    if (addTags || removeTags) await editTags(actor, id, addTags, removeTags);
    await recordStockEdit(actor, current, next, { stock, tracked });
  });
  return removed;
}

/** Something that goes back to where it was stays in its compartment. */
export async function relocate(db: Queries, id: string, to: string | null, now: number): Promise<void> {
  await db.run(
    `UPDATE things SET parent_id = ?1, drawer = NULL, drawer_owner = NULL, misses = 0, last_seen_at = ?2, sold_price_cents = NULL, disposed_on = NULL,
                       compartment = CASE WHEN parent_id = ?1 THEN compartment END,
                       compartment_owner = CASE WHEN parent_id = ?1 THEN compartment_owner END,
                       state = CASE state WHEN 'for_sale' THEN 'for_sale' ELSE 'stored' END
     WHERE id = ?3`,
    to,
    now,
    id,
  );
}

export interface Spot {
  drawer?: string | null | undefined;
  compartment?: string | null | undefined;
}

function beforeMove({ sighting, lastSeenAt, drawerSize, type, state, soldPriceCents, soldCurrency, disposedOn }: Thing) {
  return {
    sighting, lastSeenAt, ...(drawerSize && { drawerSize }),
    ...(!isPlaceType(type) && { state, soldCurrency }),
    ...(isGone(state) && { soldPriceCents, disposedOn }),
  };
}

export async function moveTo(actor: Actor<Queries>, source: Thing, to: string | null, { drawer, compartment }: Spot = {}, traded?: Thing) {
  // That brings back what was sold or thrown out, and moves furniture.
  if (isGone(source.state) || !source.portable) requireWriter();
  const now = Math.max(actor.now, source.lastSeenAt + 1, (traded?.lastSeenAt ?? 0) + 1);
  if (drawer === undefined && source.parent === to) drawer = source.drawer;
  await relocate(actor.db, source.id, to, now);
  if (drawer && to) await placeDrawer(actor.db, source, to, drawer);
  else if (drawer === null && source.parent === to) await actor.db.run('UPDATE things SET drawer_size = NULL WHERE id = ?', source.id);
  if (compartment && to) compartment = await placeInCase(actor.db, source.id, to, compartment);
  else if (compartment === null) await actor.db.run('UPDATE things SET compartment = NULL, compartment_owner = NULL WHERE id = ?', source.id);
  else if (source.parent === to) compartment = source.compartment;
  const wasAway = source.parent === null || source.state === 'in_use' || source.sighting !== 'seen';
  await recordEvent({ ...actor, now }, {
    type: !isPlaceType(source.type) && wasAway ? 'stowed' : 'moved',
    thing: source.id,
    from: source.parent,
    to,
    detail: {
      ...(source.compartment && { fromCompartment: source.compartment }), ...(compartment && { toCompartment: compartment }),
      before: beforeMove(source),
      ...(source.drawer && { fromDrawer: source.drawer }), ...(drawer && { toDrawer: drawer }), ...(traded && { traded: traded.id }),
    },
  });
  return now;
}

export function moveItems(actor: Actor, input: MoveItemsInput) {
  return changeOnce(actor, ['move-items', input], async (current) => {
    const { items, to, compartment } = input;
    const ids = [to.id, ...items.map(({ id }) => id)];
    const found = await findThings(current.db, `t.id IN (${ids.map(() => '?').join(', ')})`, ids);
    const byId = new Map(found.map((thing) => [thing.id, thing]));
    const checked = ({ id, path }: MoveItemsInput['to']) => {
      const thing = byId.get(id);
      if (!thing) throw fail(409, 'Something was removed. Check the list and try again.');
      requireAvailable(thing);
      if (thing.path.length !== path.length || thing.path.some((node, i) => node.id !== path[i])) throw fail(409, movedSince(thing));
      return thing;
    };
    const destination = checked(to);
    const sources = items.map((before) => {
      const item = checked(before);
      if (!canMoveTogether(item) || item.lastSeenAt !== before.lastSeenAt || item.state !== before.state || item.sighting !== before.sighting) {
        throw fail(409, `${tagged(item)} has changed. Check the list and try again.`);
      }
      const problem = destinationProblem(item, destination);
      if (problem && !(problem.alreadyThere && compartment !== undefined)) throw fail(409, problem.text);
      return item;
    });
    const nested = nestedSelection(sources);
    if (nested) throw fail(409, nested);
    for (const source of sources) await moveTo(current, source, to.id, { compartment });
  });
}

export function moveThing(actor: Actor, id: string, input: z.output<typeof moveInput>): Promise<Thing> {
  return changeOnce(actor, ['move', id, input], async (actor) => {
    const { db } = actor;
    const source = await getThing(db, id);
    requireAvailable(source);
    if ((input.from !== undefined && input.from !== source.parent) ||
        (input.fromDrawer !== undefined && input.fromDrawer !== (source.drawer ?? null)) ||
        (input.fromCompartment !== undefined && input.fromCompartment !== (source.compartment ?? null))) {
      throw fail(409, movedSince(source));
    }
    if (input.fromState !== undefined && input.fromState !== source.state) {
      throw fail(409, `${tagged(source)} has changed since then. Check its history before moving it.`);
    }
    const destination = input.to === null ? null : await getThing(db, input.to);
    const problem = (input.moveStationary ? null : sourceProblem(source)) ?? destinationProblem(source, destination);
    const reposition = (input.drawer !== undefined && input.drawer !== (source.drawer ?? null) && destination && isFrame(destination)) ||
      (input.compartment !== undefined && input.compartment !== (source.compartment ?? null) && destination?.grid);
    if (problem && !(problem.alreadyThere && reposition)) throw fail(409, problem.text);
    if (input.drawer && !destination) throw fail(409, 'Choose an organizer.');
    if (input.compartment && !destination) throw fail(409, 'Choose a case.');
    if (input.swap) {
      const other = await getThing(db, input.swap);
      requireAvailable(other);
      if (!source.drawer || !input.drawer || !other.drawer || other.id === id || other.drawer !== input.drawer ||
          source.parent !== input.to || other.parent !== input.to) throw fail(409, 'Check both drawers before trading places.');
      await db.run('UPDATE things SET drawer = NULL WHERE id = ?', id);
      await moveTo(actor, other, input.to, { drawer: source.drawer }, source);
      await moveTo(actor, source, input.to, { drawer: input.drawer }, other);
    } else {
      await moveTo(actor, source, input.to, input);
    }
    return { ...await getThing(db, id) };
  });
}

export const MISSES = { seen: 0, unverified: 1, lost: 2 } as const;

export function undoMove(actor: Actor, id: string, input: z.output<typeof undoMoveInput>): Promise<void> {
  return changeOnce(actor, ['undo move', id, input], (current) => restoreMove(current, id, input.movedAt));
}

export type ItemBeforeMove = NonNullable<EventDetail['before']> & { state: State };

export function undoLiquidation(actor: Actor, id: string, event: number) {
  return changeOnce(actor, ['undo liquidation', id, event], (current) => restoreMove(current, id, { event }));
}

export async function restoreMove(actor: Actor<Queries>, id: string, expected: number | { event: number }, itemBeforeMove?: ItemBeforeMove) {
    const { db } = actor;
    const check = async (id: string) => {
      const thing = await getThing(db, id);
      requireAvailable(thing);
      const last = await db.first<{ id: number; at: number; actor: number; type: EventType; from_id: string | null; detail: string }>(
        'SELECT id, at, actor, type, from_id, detail FROM events WHERE thing_id = ? ORDER BY id DESC LIMIT 1', id);
      requireOwn(last?.actor);
      const { before = itemBeforeMove, fromDrawer, toDrawer, fromCompartment, toCompartment, traded, state } = JSON.parse(last?.detail ?? '{}') as EventDetail;
      if (typeof expected !== 'number') {
        if (!before?.state || last?.id !== expected.event || last.type !== 'liquidated' || !isGone(thing.state) ||
            state !== thing.state || thing.parent !== null || thing.lastSeenAt !== before.lastSeenAt) {
          throw fail(409, `${tagged(thing)} has changed since then. Check its history.`);
        }
      } else if (!before || !last || (last.type !== 'moved' && !(before.state && last.type === 'stowed')) ||
          last.at !== expected || thing.lastSeenAt !== last.at || thing.drawer !== toDrawer || thing.compartment !== toCompartment) {
        throw fail(409, `${tagged(thing)} was moved or counted again since then.`);
      }
      if (!thing.portable || (before.state && isGone(before.state))) requireWriter();
      if (before.state && isGone(before.state) && hasContents(thing)) throw fail(409, `Move everything out of ${tagged(thing)} first`);
      if (last.from_id !== thing.parent && !(before.state && last.from_id === null)) {
        const destination = last.from_id === null ? null : await getThing(db, last.from_id);
        const problem = destinationProblem(thing, destination);
        if (problem && (before.state || !problem.allow)) throw fail(409, problem.text);
      }
      return { thing, before, to: last.from_id, fromDrawer, fromCompartment, traded };
    };
    const first = await check(id);
    const moves = [first];
    if (first.traded) {
      const other = await check(first.traded);
      if (other.traded !== id) throw fail(409, 'The other drawer has moved.');
      moves.push(other);
    }
    for (const { thing } of moves) {
      await db.run('UPDATE things SET drawer = NULL, drawer_owner = NULL, compartment = NULL, compartment_owner = NULL WHERE id = ?', thing.id);
    }
    for (const { thing, before, to, fromDrawer, fromCompartment } of moves) {
      await db.run(
        `UPDATE things SET parent_id = ?, state = ?, misses = ?, last_seen_at = ?, drawer_size = ?,
          sold_price_cents = ?, sold_currency = ?, disposed_on = ? WHERE id = ?`,
        to, before.state ?? thing.state, MISSES[before.sighting], before.lastSeenAt, before.drawerSize ?? null,
        before.soldPriceCents ?? null, before.soldCurrency ?? thing.soldCurrency, before.disposedOn ?? null, thing.id,
      );
      if (fromDrawer && to) await placeDrawer(db, await getThing(db, thing.id), to, fromDrawer);
      await putBackInCase(db, thing.id, to, fromCompartment);
      await recordEvent(actor, { type: typeof expected === 'number' ? 'moved' : 'liquidated', thing: thing.id, from: thing.parent, to, restores: 'previous',
        detail: {
          ...(typeof expected !== 'number' && { state: before.state! }),
          ...(thing.drawer && { fromDrawer: thing.drawer }), ...(fromDrawer && { toDrawer: fromDrawer }),
          ...(thing.compartment && { fromCompartment: thing.compartment }), ...(fromCompartment && { toCompartment: fromCompartment }),
        } });
    }
}

async function requireItem(db: Queries, id: string): Promise<Thing> {
  const thing = await getThing(db, id);
  if (isPlaceType(thing.type)) throw fail(409, `${tagged(thing)} is a ${isShelf(thing) ? 'shelf' : thing.type}, not an item`);
  return thing;
}

export async function requirePresentItem(db: Queries, id: string): Promise<Thing> {
  const thing = await requireItem(db, id);
  requireAvailable(thing);
  if (isGone(thing.state)) throw fail(409, `${tagged(thing)} is already gone`);
  return thing;
}

export const someAgain = (thing: Thing) => fail(409, `There is some of ${tagged(thing)} again. Check where it is before stowing more.`);

/** Puts something that was used up where somebody says, or back into its last place if that still takes things. */
export async function comeBack(db: Queries, thing: Thing, to?: string): Promise<string | null> {
  if (!isUsedUp(thing)) {
    if (to !== undefined) throw someAgain(thing);
    return thing.parent;
  }
  const wanted = to ?? thing.parent;
  const problem = wanted === null ? null : holderProblem(await getThing(db, wanted));
  if (to !== undefined && problem) throw fail(409, problem.text);
  const place = problem ? null : wanted;
  if (place !== thing.parent) await db.run('UPDATE things SET parent_id = ? WHERE id = ?', place, thing.id);
  return place;
}

interface Likeness {
  name?: string | undefined;
  barcodes?: string[];
  /** Whatever came with this line, or with another one for the same, is the same too. */
  line?: { description: string; product: { id: number } | null } | undefined;
}

/** Something that is used up and that a new entry would only repeat. */
export async function usedUpLike(db: Queries, { name, barcodes = [], line }: Likeness): Promise<Thing | undefined> {
  const values: SqlValue[] = [];
  const add = (sql: string, ...more: SqlValue[]) => {
    values.push(...more);
    return sql;
  };
  const known = barcodes.filter(Boolean);
  const ways = [
    ...(name ? [add('lower(t.name) = lower(?)', name)] : []),
    ...(known.length ? [add(`lower(t.barcode) IN (${known.map(() => 'lower(?)').join(', ')})`, ...known)] : []),
    ...(line ? [add(`EXISTS (SELECT 1 FROM arrivals a JOIN order_lines l ON l.id = a.line
      WHERE a.thing_id = t.id AND (lower(l.description) = lower(?)${line.product ? ' OR l.product = ?' : ''}))`,
      line.description, ...(line.product ? [line.product.id] : []))] : []),
  ];
  if (!ways.length) return undefined;
  const [found] = await findThings(db,
    `${usedUpSupply} AND (${ways.join(' OR ')})`,
    values, 't.last_seen_at DESC, t.id');
  return found;
}

type Adjustment = { by: number } | { level: Level; estimate?: string | undefined };

async function adjustStock(db: Queries, thing: Thing, change: Adjustment, now: number) {
  if (thing.lots) throw fail(409, 'Open this item and choose a lot to change its count.');
  const seenAt = Math.max(now, thing.lastSeenAt + 1);
  if ('level' in change) {
    const { level } = change;
    if (change.estimate && (!isUsedUp(thing) || level === 'out')) throw fail(409, 'Open Edit to change the estimate.');
    if (!change.estimate && thing.level === null) throw fail(409, `${tagged(thing)} does not have a stock level`);
    const estimate = level === 'out' ? null : change.estimate ?? thing.estimate ?? null;
    await db.run(
      'UPDATE things SET quantity = NULL, level = ?, estimate = ?, misses = 0, last_seen_at = ? WHERE id = ?',
      level, estimate, seenAt, thing.id,
    );
    return { level, ...(estimate && { estimate }) };
  }
  if (thing.estimate) {
    const estimate = shiftEstimate(thing.estimate, change.by);
    if (!estimate) throw fail(409, 'Check how much is left. Set a new quantity in Edit or choose Out.');
    await db.run('UPDATE things SET estimate = ?, misses = 0, last_seen_at = ? WHERE id = ?', estimate, seenAt, thing.id);
    return { estimate };
  }
  if (thing.quantity === null) throw fail(409, `${tagged(thing)} does not have a quantity`);
  const left = Math.max(0, thing.quantity + change.by);
  if (!Number.isSafeInteger(left)) throw fail(409, 'The new quantity would be too large.');
  await db.run('UPDATE things SET quantity = ?, misses = 0, last_seen_at = ? WHERE id = ?', left, seenAt, thing.id);
  return { left };
}

export function pickThing(actor: Actor, id: string, input: z.output<typeof pickInput>) {
  return changeOnce(actor, ['pick', id, input], async (actor) => {
    const thing = await requirePresentItem(actor.db, id);
    if ('take' in input && input.exact && (thing.quantity === null || input.take > thing.quantity)) {
      throw fail(409, 'Not enough left. Check the count before taking more.');
    }
    const empty = 'take' in input ? thing.quantity === 0 : 'level' in input && input.level === 'out' && thing.level === 'out';
    if (empty && !thing.lots) return 0;
    await applyPick(actor, thing, input);
    const used = 'take' in input ? thing.quantity !== null && input.take >= thing.quantity : 'level' in input && input.level === 'out';
    return used ? Math.max(actor.now, thing.lastSeenAt + 1) : 0;
  });
}

/** How the history says what an undone count went back to. */
export const countOf = ({ quantity, estimate, level }: NonNullable<EventDetail['used']>): EventDetail =>
  estimate ? { estimate, ...(level && { level }) } : { left: quantity! };

/** Answers with the time that `undoUse` wants if there is none left. */
export function countStock(actor: Actor, id: string, { count, was }: z.output<typeof stockCount>) {
  return changeOnce(actor, ['count stock', id, count, was], async (actor) => {
    const { db, now } = actor;
    const thing = await requirePresentItem(db, id);
    if (thing.lots) throw fail(409, 'Open this item and choose a lot to change its count.');
    const { quantity, estimate } = thing;
    const shown = estimate ?? quantity;
    if (shown === null) throw fail(409, `${tagged(thing)} does not have a quantity`);
    if (shown !== was) throw fail(409, `There are ${shown} now, because somebody changed it. Check your count.`);
    if (!count && isUsedUp(thing)) return 0;
    if (count) await comeBack(db, thing);
    const seenAt = Math.max(now, thing.lastSeenAt + 1);
    await db.run('UPDATE things SET quantity = ?, level = NULL, estimate = NULL, misses = 0, last_seen_at = ? WHERE id = ?', count, seenAt, id);
    await recordEvent(actor, {
      type: 'counted', thing: id, from: thing.parent,
      detail: {
        ...(estimate ? { previousEstimate: estimate } : quantity !== count && { previousQuantity: quantity! }), left: count,
        ...(count ? shown !== count && { was: { ...stockOf(thing), at: seenAt } } : usedUpBy(thing)),
      },
    });
    return count ? 0 : seenAt;
  });
}

export function undoCorrection(actor: Actor, id: string, correction: number) {
  return changeOnce(actor, ['undo correction', id, correction], async (actor) => {
    const { db, now } = actor;
    const thing = await requirePresentItem(db, id);
    const last = await db.first<{ id: number; actor: number; type: EventType; from_id: string | null; detail: string }>(
      'SELECT id, actor, type, from_id, detail FROM events WHERE thing_id = ? ORDER BY id DESC LIMIT 1', id);
    requireOwn(last?.actor);
    const { previousQuantity, previousLot, left, lot, correctionUndone, used, was } = JSON.parse(last?.detail ?? '{}') as EventDetail;
    // An edit says only the number before.
    const before = was ?? used ?? (previousQuantity === undefined ? undefined : { quantity: previousQuantity, level: null, sighting: thing.sighting });
    if (last?.id !== correction || last.type !== 'counted' || correctionUndone || !before || thing.quantity !== left ||
        !before.lots !== !thing.lots || (lot && previousLot === undefined) ||
        (was && thing.lastSeenAt !== was.at) || (used && thing.parent !== last.from_id)) {
      throw fail(409, `${tagged(thing)} has changed since then. Check its history.`);
    }
    if (before.quantity !== 0) await comeBack(db, thing, used && thing.parent ? thing.parent : undefined);
    await db.run('UPDATE things SET quantity = ?, level = ?, estimate = ?, stock_lots = ?, misses = ?, last_seen_at = ? WHERE id = ?',
      before.quantity, before.level, before.estimate ?? null, before.lots ? JSON.stringify(before.lots) : null, MISSES[before.sighting],
      Math.max(now, thing.lastSeenAt + 1), id);
    await recordEvent(actor, {
      type: 'counted', thing: id, from: thing.parent, restores: correction,
      detail: {
        ...(lot ? { lot: { ...lot, quantity: previousLot! }, lotLeft: previousLot!, left: before.quantity! } : { previousQuantity: left!, ...countOf(before) }),
        correctionUndone: true,
      },
    });
  });
}

export async function applyPick(actor: Actor<Queries>, thing: Thing, input: z.output<typeof pickInput>) {
  const { db, now } = actor;
  const picked = { type: 'picked', thing: thing.id, from: thing.parent } as const;
  if ('take' in input) {
    const after = await adjustStock(db, thing, { by: -input.take }, now);
    await recordEvent(actor, { ...picked, detail: { take: input.take, ...after, ...(after.left === 0 && usedUpBy(thing)) } });
  } else if ('level' in input) {
    const after = await adjustStock(db, thing, input, now);
    if (input.level !== 'out') await comeBack(db, thing);
    await recordEvent(actor, { ...picked, detail: { ...after, ...(input.level === 'out' && usedUpBy(thing)) } });
  } else {
    if (thing.type !== 'asset') throw fail(409, `Only assets can be marked in use. ${tagged(thing)} is a consumable.`);
    await db.run("UPDATE things SET state = 'in_use', misses = 0, last_seen_at = ? WHERE id = ?", now, thing.id);
    await recordEvent(actor, { ...picked, detail: { state: 'in_use' } });
  }
}

export const restockThing = (actor: Actor, id: string, input: z.output<typeof restockInput>): Promise<void> =>
  changeOnce(actor, ['restock', id, input], (actor) => addStock(actor, id, input));

export async function addStock(actor: Actor<Queries>, id: string, input: z.output<typeof restockInput>): Promise<void> {
  const { db, now } = actor;
  let thing = await requirePresentItem(db, id);
  if ('add' in input && input.counted && thing.level && isUsedUp(thing)) {
    await db.run('UPDATE things SET quantity = 0, level = NULL WHERE id = ?', id);
    thing = { ...thing, quantity: 0, level: null };
  }
  const to = 'level' in input && input.level === 'out' ? thing.parent : await comeBack(db, thing, input.to);
  const restocked = { type: 'restocked', thing: id, ...(to !== thing.parent && { from: thing.parent }), to } as const;
  if ('add' in input) {
    const after = await adjustStock(db, thing, { by: input.add }, now);
    await recordEvent(actor, { ...restocked, detail: { add: input.add, ...after } });
  } else {
    const detail = await adjustStock(db, thing, input, now);
    await recordEvent(actor, { ...restocked, detail });
  }
}

export function liquidateThing(
  actor: Actor,
  id: string,
  input: z.output<typeof liquidateInput>,
): Promise<void> {
  return changeOnce(actor, ['liquidate', id, input], async (actor) => applyLiquidation(actor, await requirePresentItem(actor.db, id), input));
}

export async function applyLiquidation(actor: Actor<Queries>, thing: Thing, input: z.output<typeof liquidateInput>) {
  const { db, now } = actor;
  const gone = isGone(input.state);
  if (input.state === 'stored' && thing.state !== 'for_sale') {
    throw fail(409, 'Move the item to a bin to bring it back');
  }
  if (gone && hasContents(thing)) throw fail(409, `Move everything out of ${tagged(thing)} first`);

  const price = input.state === 'sold' ? input.priceCents : null;
  await db.run(
    `UPDATE things SET state = ?, sold_price_cents = ?, sold_currency = ?, disposed_on = ?, parent_id = ?, misses = ? WHERE id = ?`,
    input.state,
    price,
    input.currency,
    gone ? (input.on ?? new Date(now).toISOString().slice(0, 10)) : null,
    gone ? null : thing.parent,
    gone ? 0 : MISSES[thing.sighting],
    thing.id,
  );
  await recordEvent(actor, {
    type: 'liquidated',
    thing: thing.id,
    from: thing.parent,
    detail: {
      state: input.state, ...(price !== null && { priceCents: price, currency: input.currency }),
      ...(gone && { before: beforeMove(thing) }), ...(thing.compartment && { fromCompartment: thing.compartment }),
    },
  });
}

export async function markRemoved(actor: Actor<Queries>, thing: Thing, restores?: 'previous') {
  requireAvailable(thing);
  const removed = await actor.db.all<{ id: string }>(
    'UPDATE things SET removed_at = ?1, parent_id = NULL WHERE id = ?2 OR (parent_id = ?2 AND (tier > 0 OR slot IS NOT NULL)) RETURNING id',
    actor.now, thing.id,
  );
  await keepLastPlace(actor.db, removed, null);
  await recordEvent(actor, { type: 'removed', thing: thing.id, from: thing.parent, ...(restores && { restores }) });
  return isPlaceType(thing.type) ? removeHints(actor.db, removed) : [];
}

export async function removeThing(actor: Actor, code: string, version?: string) {
  let removed: { id: string }[] = [];
  await changeOnce(actor, ['delete thing', code, version], async (actor) => {
    const { db } = actor;
    const id = await namedId(db, code);
    const thing = await getThing(db, id);
    requireAvailable(thing);
    if (thing.slot) throw fail(409, 'Change the split on the bin instead of deleting a slot.');
    if (isTier(thing)) {
      throw fail(409, `${tagged(thing)} is a part of ${tagged(thing.path.at(-1)!)}. Change how many levels the shelf has instead.`);
    }
    if (hasContents(thing)) throw fail(409, `Move everything out of ${tagged(thing)} first`);
    const files = await db.all<{ id: string; size: number }>('DELETE FROM files WHERE thing_id = ? RETURNING id, size', id);
    const login = thing.type === 'asset' ? await loginRevision(db, id) : undefined;
    const attributes = await thingAttributes(db, thing);
    if (version !== undefined && version !== (await deleteVersion(db, thing, files, attributes, login))) {
      throw fail(409, 'This changed. Check it before deleting it.');
    }
    await keepDeletedFiles(db, files, actor.now);
    await protectSubjects(actor, attributes.flatMap(({ name, value }) => pairingName(name) ? [value] : []), login ? await readLogin(db, id) : undefined);
    if (login) await saveFactoryLogin(db, id, thing.type, null);
    await db.run('DELETE FROM thing_attributes WHERE thing_id = ?', id);
    removed = await markRemoved(actor, thing);
  });
  return removed;
}
