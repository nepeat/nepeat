import type { z } from 'zod';
import { DEFAULT_CURRENCY } from '../shared/money.js';
import { destinationProblem, placementProblem, sourceProblem } from '../shared/move.js';
import { defaultName, isDefaultName, numberedNames } from '../shared/names.js';
import { compareThings, pathTo } from '../shared/tree.js';
import type {
  liquidateInput,
  moveInput,
  pickInput,
  restockInput,
  shelvesInput,
  thingInput,
  thingPatch,
  undoMoveInput,
} from '../shared/inputs.js';
import type {
  EventDetail,
  EventType,
  Level,
  List,
  NextCodes,
  RackView,
  Standing,
  State,
  Thing,
  ThingType,
} from '../shared/types.js';
import { isGone, isPlaceType, isShelf, isTier, LOOKS, sightingOf } from '../shared/types.js';
import { cleanUnitNumber, plainNumber, unitKey } from '../shared/units.js';
import { change, changeOnce, fail, fingerprint, type Actor } from './context.js';
import { recordEvent } from './history.js';
import { chooseProduct, getProduct, PART_NUMBERS, splitLines } from './products.js';
import type { Database, Queries, SqlValue } from './storage.js';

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
  currency: string;
  seller: string;
  quantity: number | null;
  level: Level | null;
  sold_price_cents: number | null;
  sold_currency: string;
  disposed_on: string | null;
  created_at: number;
  content_count: number;
  countable_count: number;
  holds_things: number;
  tier: number | null;
  look: string | null;
  product: number | null;
  product_name: string;
  product_model: string;
  product_vendor: string;
  part_numbers: string | null;
  identifiers: string | null;
}

const SELECT_THINGS = `
  SELECT t.*, p.name AS product_name, p.model AS product_model, COALESCE(v.name, '') AS product_vendor,
    ${PART_NUMBERS} AS part_numbers,
    (SELECT string_agg(i.value, '\n' ORDER BY i.value) FROM identifiers i WHERE i.thing = t.code) AS identifiers,
    (SELECT COUNT(*) FROM things c WHERE c.parent = t.code AND (c.tier IS NULL OR c.tier = 0))
      + CASE WHEN t.tier = 0 THEN (SELECT COUNT(*) FROM things c JOIN things s ON s.code = c.parent WHERE s.parent = t.code)
             ELSE 0 END AS content_count,
    (SELECT COUNT(*) FROM things c
      WHERE c.parent = t.code AND c.portable = 1 AND c.type <> 'location'
        AND c.state IN ('stored', 'for_sale') AND c.misses < 2) AS countable_count
  FROM things t
  LEFT JOIN products p ON p.id = t.product
  LEFT JOIN vendors v ON v.id = p.vendor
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
  tier: row.tier,
  // A look that this version does not know can come from a later one.
  look: row.tier === 0 ? (LOOKS.find((look) => look === row.look) ?? LOOKS[0]) : null,
  state: row.state,
  sighting: sightingOf(row.misses),
  lastSeenAt: row.last_seen_at,
  lastCountedAt: row.last_counted_at,
  contentCount: row.content_count,
  countableCount: row.countable_count,
  // The version before this setting can still put something into an asset that has it off.
  holdsThings: isPlaceType(row.type) || (row.type === 'asset' && (row.holds_things === 1 || row.content_count > 0)),
  product: row.product === null ? null : {
    id: row.product,
    vendor: row.product_vendor,
    name: row.product_name,
    model: row.product_model,
    partNumbers: splitLines(row.part_numbers),
  },
  serialNumber: row.serial_number,
  identifiers: splitLines(row.identifiers),
  assetTag: row.asset_tag,
  barcode: row.barcode,
  purchaseDate: row.purchase_date,
  priceCents: row.price_cents,
  currency: row.currency,
  seller: row.seller,
  quantity: row.quantity,
  level: row.level,
  soldPriceCents: row.sold_price_cents,
  soldCurrency: row.sold_currency,
  disposedOn: row.disposed_on,
  createdAt: row.created_at,
});

export async function listPlaces(db: Queries): Promise<Thing[]> {
  const rows = await db.all<ThingRow>(
    `${SELECT_THINGS}
     AND (t.type IN ('location', 'bin') OR EXISTS (SELECT 1 FROM things c WHERE c.parent = t.code))`,
  );
  const places = new Map(rows.map((row) => [row.code, toThing(row)]));
  return [...places.values()]
    .map((place) => ({ ...place, path: pathTo(places, place.parent) }))
    .sort(compareThings);
}

const BY_NAME = 'lower(t.name), t.created_at, t.code';

export async function findThings(
  db: Queries,
  where: string,
  values: SqlValue[] = [],
  order = BY_NAME,
): Promise<Thing[]> {
  const places = new Map((await listPlaces(db)).map((place) => [place.code, place]));
  const rows = await db.all<ThingRow>(`${SELECT_THINGS} AND ${where} ORDER BY ${order}`, ...values);
  return rows.map((row) => ({ ...toThing(row), path: pathTo(places, row.parent) }));
}

export async function getThing(db: Queries, code: string): Promise<Thing> {
  const [thing] = await findThings(db, 't.code = ?', [code]);
  if (!thing) throw fail(404, `${code} does not exist`);
  return thing;
}

export const listContents = async (db: Queries, code: string) =>
  (await findThings(db, 't.parent = ?', [code])).sort(compareThings);

const LIST_FILTERS: Record<List, string> = {
  low: "t.type = 'consumable' AND t.state = 'stored' AND (t.level IN ('low', 'out') OR t.quantity = 0)",
  missing: 't.misses > 0',
  for_sale: "t.state = 'for_sale'",
  in_use: "t.state = 'in_use'",
  unplaced: "t.type IN ('asset', 'consumable') AND t.parent IS NULL AND t.state IN ('stored', 'for_sale')",
  gone: "t.state IN ('sold', 'given_away', 'thrown_out')",
};

export const listThings = (db: Queries, list: List) =>
  findThings(db, LIST_FILTERS[list], [], 't.last_seen_at DESC, t.created_at DESC, t.code DESC LIMIT 300');

export async function countLists(db: Queries): Promise<Record<List, number>> {
  const columns = Object.entries(LIST_FILTERS).map(
    ([list, filter]) => `COUNT(*) FILTER (WHERE ${filter}) AS ${list}`,
  );
  const counts = await db.first<Record<List, number>>(
    `SELECT ${columns.join(', ')} FROM things t WHERE t.removed_at IS NULL`,
  );
  return counts!;
}

function stockFor(type: ThingType, quantity: number | null, level: Level | null) {
  if (type !== 'consumable') return { quantity: null, level: null };
  if (quantity !== null) return { quantity, level: null };
  return { quantity: null, level: level ?? ('plenty' as const) };
}

async function requireFreeTag(db: Queries, tag: string, code: string): Promise<void> {
  if (!tag) return;
  const taken = await db.first<{ name: string }>(
    'SELECT name FROM things WHERE lower(asset_tag) = ? AND removed_at IS NULL AND code <> ?',
    tag.toLowerCase(),
    code,
  );
  if (taken) throw fail(409, `${taken.name} already has the asset tag ${tag}`);
}

async function nextCode(db: Queries, type: ThingType): Promise<string> {
  const [prefix, digits] = isPlaceType(type) ? (['BIN-', 3] as const) : (['ITM-', 4] as const);
  const counted = await db.first<{ used: number }>(
    'SELECT COUNT(*) AS used FROM things WHERE substr(code, 1, 4) = ?',
    prefix,
  );
  return prefix + String(counted!.used + 1).padStart(digits, '0');
}

export const listNames = async (db: Queries): Promise<string[]> =>
  (await db.all<{ name: string }>('SELECT DISTINCT name FROM things WHERE removed_at IS NULL ORDER BY name')).map(({ name }) => name);

/** Reserves nothing, so someone else can still get these codes first. */
export const nextCodes = async (db: Queries): Promise<NextCodes> => ({
  place: await nextCode(db, 'bin'),
  item: await nextCode(db, 'asset'),
});

async function saveIdentifiers(db: Queries, code: string, serialNumber: string, values: string[]): Promise<void> {
  await db.run('DELETE FROM identifiers WHERE thing = ?', code);
  for (const value of values.map(cleanUnitNumber)) {
    const plain = plainNumber(value);
    if (!plain || plain === unitKey(serialNumber)) continue;
    await db.run(
      'INSERT INTO identifiers (thing, value, plain) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
      code,
      value,
      plain,
    );
  }
}

const nameFor = async (db: Queries, type: ThingType, code: string, product: number | null, tier: number | null = null) =>
  defaultName({ type, code, product: product === null ? null : await getProduct(db, product), tier });

export const createThing = (actor: Actor, input: z.output<typeof thingInput>): Promise<string> =>
  changeOnce(actor, ['add', input], (actor) => addThing(actor, input));

export async function addThing(actor: Actor<Queries>, input: z.output<typeof thingInput>): Promise<string> {
  const { db, now } = actor;
  const type = input.type ?? 'asset';
  if (input.parent !== null) {
    const problem = placementProblem({ type, name: input.name || 'This' }, await getThing(db, input.parent));
    if (problem) throw fail(409, problem.text);
  }
  const portable = isPlaceType(type) ? (input.portable ?? type === 'bin') : true;
  const stock = stockFor(type, input.quantity ?? null, input.level ?? null);
  const code = await nextCode(db, type);
  await requireFreeTag(db, input.assetTag ?? '', code);
  const product = input.product ? await chooseProduct(db, input.product, now) : null;
  const serialNumber = cleanUnitNumber(input.serialNumber ?? '');
  await db.run(
    `INSERT INTO things (code, type, name, description, parent, portable, elevation, serial_number, asset_tag,
                         barcode, purchase_date, price_cents, seller, quantity, level, last_seen_at, created_at, product, currency,
                         holds_things)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16, ?17, ?18, ?19)`,
    code,
    type,
    input.name || (await nameFor(db, type, code, product)),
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
  );
  await saveIdentifiers(db, code, serialNumber, input.identifiers ?? []);
  await recordEvent(actor, { type: 'added', thing: code, to: input.parent });
  return code;
}

type NewPart = Pick<Thing, 'name' | 'description' | 'parent' | 'portable' | 'look'> & { tier: number };

/** Adds a shelf, which has the number 0, or one of its tiers. */
async function addPart({ db, now }: Actor<Queries>, part: NewPart): Promise<string> {
  const code = await nextCode(db, 'bin');
  await db.run(
    `INSERT INTO things (code, type, name, description, parent, portable, tier, look, last_seen_at, created_at)
     VALUES (?1, 'bin', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)`,
    code,
    part.name || (await nameFor(db, 'bin', code, null, part.tier)),
    part.description,
    part.parent,
    Number(part.portable),
    part.tier,
    part.look,
    now,
  );
  return code;
}

const addTier = (actor: Actor<Queries>, shelf: string, tier: number) =>
  addPart(actor, { name: '', description: '', parent: shelf, portable: false, look: null, tier });

/** Adds shelves that are the same, with all of their tiers, and returns the codes of the shelves. */
export const createShelves = (actor: Actor, input: z.output<typeof shelvesInput>): Promise<string[]> =>
  changeOnce(actor, ['add shelves', input], async (actor) => {
    const { db } = actor;
    const { name, description, parent, portable, look, tiers, count } = input;
    if (parent !== null) {
      const problem = placementProblem({ type: 'bin', name: name || 'This' }, await getThing(db, parent));
      if (problem) throw fail(409, problem.text);
    }
    const taken = await db.all<{ name: string }>("SELECT name FROM things WHERE type IN ('location', 'bin') AND removed_at IS NULL");
    const codes: string[] = [];
    for (const each of numberedNames(name, count, taken.map(({ name }) => name))) {
      const shelf = await addPart(actor, { name: each, description, parent, portable, look, tier: 0 });
      for (let tier = 1; tier <= tiers; tier++) await addTier(actor, shelf, tier);
      await recordEvent(actor, { type: 'added', thing: shelf, to: parent });
      codes.push(shelf);
    }
    return codes;
  });

/** Each shelf, followed by its tiers from the top down. */
export async function listShelves(db: Queries, codes: string[]): Promise<Thing[]> {
  const list = codes.map(() => '?').join(', ');
  const parts = await findThings(db, `(t.code IN (${list}) OR (t.tier > 0 AND t.parent IN (${list})))`, [...codes, ...codes]);
  return codes.flatMap((code) => [
    ...parts.filter((part) => part.code === code),
    ...parts.filter((part) => part.parent === code).sort(compareThings),
  ]);
}

const standing = ({ code, type, name, elevation, portable, sighting, tier, state, contentCount }: Thing): Standing => ({
  code, type, name, elevation, portable, sighting, tier, state, contentCount,
});

/** What there is to draw for a thing: itself, the shelves right in it, or the shelf around it. */
export async function listRacks(db: Queries, thing: Thing, contents: Thing[]): Promise<RackView[]> {
  const inside = isShelf(thing) ? [thing] : contents.filter(isShelf);
  const shown = inside.length > 0 ? inside : thing.path.filter(isShelf).slice(-1);
  if (shown.length === 0) return [];
  const parts = await listShelves(db, shown.map(({ code }) => code));
  const tiers = parts.filter(isTier);
  const things = await findThings(db, `t.parent IN (${tiers.map(() => '?').join(', ')})`, tiers.map(({ code }) => code));
  things.sort(compareThings);
  return parts.filter(isShelf).map((shelf) => ({
    shelf: { ...standing(shelf), look: shelf.look! },
    levels: tiers
      .filter(({ parent }) => parent === shelf.code)
      .map((level) => ({ level: standing(level), things: things.filter(({ parent }) => parent === level.code).map(standing) })),
  }));
}

/** Tiers come and go at the top, so those that stay keep their number and their code. */
async function setTiers(actor: Actor<Queries>, shelf: Thing, wanted: number): Promise<void> {
  const { db, now } = actor;
  const tiers = (await listContents(db, shelf.code)).filter(isTier);
  const leaving = tiers.filter(({ tier }) => tier! > wanted);
  const full = leaving.filter(({ contentCount }) => contentCount > 0).map(({ name }) => name);
  if (full.length > 0) throw fail(409, `Move everything off ${new Intl.ListFormat('en').format(full.reverse())} first.`);
  for (const { code, tier } of leaving) {
    await db.run('UPDATE things SET removed_at = ?, parent = NULL WHERE code = ?', now, code);
    await recordEvent(actor, { type: 'removed', thing: code, from: shelf.code, detail: { tier: tier! } });
  }
  for (let tier = tiers.length + 1; tier <= wanted; tier++) {
    const code = (await bringBackTier(actor, shelf.code, tier)) ?? (await addTier(actor, shelf.code, tier));
    await recordEvent(actor, { type: 'added', thing: code, to: shelf.code, detail: { tier } });
  }
}

/** A tier that this shelf had before gets its old code again, so that a label that is still on it is right. */
async function bringBackTier({ db, now }: Actor<Queries>, shelf: string, tier: number): Promise<string | undefined> {
  const old = await db.first<{ code: string }>(
    `SELECT t.code FROM things t JOIN events e ON e.thing = t.code
     WHERE t.tier = ? AND t.removed_at IS NOT NULL AND e.type = 'removed' AND e.from_place = ?
     ORDER BY e.id DESC LIMIT 1`,
    tier,
    shelf,
  );
  if (old) await db.run('UPDATE things SET removed_at = NULL, parent = ?, last_seen_at = ? WHERE code = ?', shelf, now, old.code);
  return old?.code;
}

export const editVersion = (thing: Thing, contents: Thing[]) => fingerprint([
  thing.type, thing.name, thing.description, thing.portable, thing.elevation, thing.product?.id,
  thing.serialNumber, thing.identifiers, thing.assetTag, thing.barcode, thing.purchaseDate, thing.priceCents,
  thing.currency, thing.seller, thing.quantity, thing.level,
  ...(isShelf(thing) ? [thing.look, contents.filter(isTier).length] : []),
]);

export const deleteVersion = (thing: Thing, files: { id: string }[]) =>
  fingerprint([thing, files.map(({ id }) => id).sort()]);

export function updateThing(actor: Actor, code: string, patch: z.output<typeof thingPatch>): Promise<void> {
  return change(actor, async (actor) => {
    const { db } = actor;
    const current = await getThing(db, code);
    const { version, product: choice, tiers, ...rest } = patch;
    if (version !== undefined && version !== editVersion(current, await listContents(db, code))) {
      throw fail(409, 'This changed while you were editing it. Open it again to see the latest version.');
    }
    const next = {
      ...current,
      ...rest,
      name: patch.name || current.name,
      serialNumber: cleanUnitNumber(patch.serialNumber ?? current.serialNumber),
    };
    if (isPlaceType(next.type) !== isPlaceType(current.type)) {
      throw fail(409, 'A location or bin cannot become an item, or the other way around');
    }
    if (next.type !== current.type && current.tier !== null) {
      throw fail(409, 'A shelf and its levels cannot become anything else');
    }
    if ((tiers !== undefined || patch.look !== undefined) && !isShelf(current)) throw fail(409, `${current.name} is not a shelf`);
    if (next.type === 'location' && current.type === 'bin' && current.parent !== null) {
      const problem = placementProblem(next, await getThing(db, current.parent));
      if (problem) throw fail(409, problem.text);
    }
    if (next.type === 'bin' && current.type === 'location') {
      const inside = await db.first("SELECT code FROM things WHERE parent = ? AND type = 'location' LIMIT 1", code);
      if (inside) throw fail(409, 'Move the locations out before making this a bin');
    }
    if (next.type === 'consumable' && current.contentCount > 0) {
      throw fail(409, 'Move everything out of it before making it a consumable');
    }
    if (patch.holdsThings === false && current.type === 'asset' && current.contentCount > 0) {
      throw fail(409, `Something is inside ${current.name}. Move everything out before you turn off that things can go in it.`);
    }
    const portable = isPlaceType(next.type) ? next.portable && !isTier(current) : true;
    const switchedToLevel = Boolean(patch.level) && patch.quantity === undefined;
    const stock = stockFor(next.type, switchedToLevel ? null : next.quantity, next.level);
    if (next.type !== current.type || (stock.quantity === null) !== (current.quantity === null)) {
      if (await db.first('SELECT 1 FROM arrivals WHERE thing = ? LIMIT 1', code)) {
        throw fail(409, 'Unlink this item from its orders before changing how it is counted.');
      }
    }
    await requireFreeTag(db, next.assetTag, code);
    const product = choice ? await chooseProduct(db, choice, Date.now()) : choice === null ? null : (current.product?.id ?? null);
    const isRetyped = product !== null && product !== current.product?.id;
    const isUnnamed = patch.name === '' || (patch.name === undefined && isRetyped && next.type === 'asset' && isDefaultName(current));
    await db.run(
      `UPDATE things SET product = ?, type = ?, name = ?, description = ?, portable = ?, elevation = ?, serial_number = ?,
                         asset_tag = ?, barcode = ?, purchase_date = ?, price_cents = ?, currency = ?, seller = ?,
                         quantity = ?, level = ?, holds_things = ?, look = ?
       WHERE code = ?`,
      product,
      next.type,
      isUnnamed ? await nameFor(db, next.type, code, product, current.tier) : next.name,
      next.description,
      Number(portable),
      next.elevation,
      next.serialNumber,
      next.assetTag,
      next.barcode,
      next.purchaseDate,
      next.priceCents,
      next.currency,
      next.seller,
      stock.quantity,
      stock.level,
      Number(next.type === 'asset' && next.holdsThings),
      next.look,
      code,
    );
    await saveIdentifiers(db, code, next.serialNumber, next.identifiers);
    if (tiers !== undefined) await setTiers(actor, current, tiers);
  });
}

export async function relocate(db: Queries, code: string, to: string | null, now: number): Promise<void> {
  await db.run(
    `UPDATE things SET parent = ?, misses = 0, last_seen_at = ?, sold_price_cents = NULL, disposed_on = NULL,
                       state = CASE state WHEN 'for_sale' THEN 'for_sale' ELSE 'stored' END
     WHERE code = ?`,
    to,
    now,
    code,
  );
}

export function moveThing(actor: Actor, code: string, input: z.output<typeof moveInput>): Promise<Thing> {
  return change(actor, async (actor) => {
    const { db } = actor;
    const source = await getThing(db, code);
    if (input.from !== undefined && input.from !== source.parent) {
      throw fail(409, `${source.name} has moved since then. Check where it is and try again.`);
    }
    const destination = input.to === null ? null : await getThing(db, input.to);
    const problem = (input.moveStationary ? null : sourceProblem(source)) ?? destinationProblem(source, destination);
    if (problem) throw fail(409, problem.text);

    const now = Math.max(actor.now, source.lastSeenAt + 1);
    await relocate(db, code, input.to, now);
    const wasAway = source.parent === null || source.state === 'in_use' || source.sighting !== 'seen';
    await recordEvent({ ...actor, now }, {
      type: !isPlaceType(source.type) && wasAway ? 'stowed' : 'moved',
      thing: code,
      from: source.parent,
      to: input.to,
      detail: isPlaceType(source.type) ? { before: { sighting: source.sighting, lastSeenAt: source.lastSeenAt } } : {},
    });
    return getThing(db, code);
  });
}

const MISSES = { seen: 0, unverified: 1, lost: 2 } as const;

/** Puts a location or bin back as if it had not been moved. Refused once anything else has happened to it. */
export function undoMove(actor: Actor, code: string, input: z.output<typeof undoMoveInput>): Promise<void> {
  return change(actor, async (actor) => {
    const { db } = actor;
    const thing = await getThing(db, code);
    const last = await db.first<{ at: number; type: EventType; from_place: string | null; detail: string }>(
      'SELECT at, type, from_place, detail FROM events WHERE thing = ? ORDER BY id DESC LIMIT 1',
      code,
    );
    const { before } = JSON.parse(last?.detail ?? '{}') as EventDetail;
    if (!before || last?.type !== 'moved' || last.at !== input.movedAt || thing.lastSeenAt !== last.at) {
      throw fail(409, `${thing.name} was moved or counted again since then.`);
    }
    if (last.from_place !== thing.parent) {
      const destination = last.from_place === null ? null : await getThing(db, last.from_place);
      const problem = destinationProblem(thing, destination);
      // It was in there already, so an asset that allows nothing new takes it back.
      if (problem && !problem.allow) throw fail(409, problem.text);
    }

    await db.run(
      'UPDATE things SET parent = ?, misses = ?, last_seen_at = ? WHERE code = ?',
      last.from_place,
      MISSES[before.sighting],
      before.lastSeenAt,
      code,
    );
    await recordEvent(actor, { type: 'moved', thing: code, from: thing.parent, to: last.from_place });
  });
}

async function requireItem(db: Queries, code: string): Promise<Thing> {
  const thing = await getThing(db, code);
  if (isPlaceType(thing.type)) throw fail(409, `${thing.name} is a ${isShelf(thing) ? 'shelf' : thing.type}, not an item`);
  return thing;
}

export async function requirePresentItem(db: Queries, code: string): Promise<Thing> {
  const thing = await requireItem(db, code);
  if (isGone(thing.state)) throw fail(409, `${thing.name} is already gone`);
  return thing;
}

type Adjustment = { by: number } | { level: Level };

export async function adjustStock(db: Queries, thing: Thing, change: Adjustment, now: number): Promise<number | null> {
  if ('level' in change) {
    if (thing.level === null) throw fail(409, `${thing.name} does not have a stock level`);
    await db.run(
      'UPDATE things SET level = ?, misses = 0, last_seen_at = ? WHERE code = ?',
      change.level,
      now,
      thing.code,
    );
    return null;
  }
  if (thing.quantity === null) throw fail(409, `${thing.name} does not have a quantity`);
  const left = Math.max(0, thing.quantity + change.by);
  await db.run('UPDATE things SET quantity = ?, misses = 0, last_seen_at = ? WHERE code = ?', left, now, thing.code);
  return left;
}

export function pickThing(actor: Actor, code: string, input: z.output<typeof pickInput>): Promise<void> {
  return changeOnce(actor, ['pick', code, input], async (actor) => {
    const { db, now } = actor;
    const thing = await requirePresentItem(db, code);
    const picked = { type: 'picked', thing: code, from: thing.parent } as const;
    if ('take' in input) {
      const left = (await adjustStock(db, thing, { by: -input.take }, now))!;
      await recordEvent(actor, { ...picked, detail: { take: input.take, left } });
    } else if ('level' in input) {
      await adjustStock(db, thing, input, now);
      await recordEvent(actor, { ...picked, detail: { level: input.level } });
    } else {
      await db.run("UPDATE things SET state = 'in_use', misses = 0, last_seen_at = ? WHERE code = ?", now, code);
      await recordEvent(actor, { ...picked, detail: { state: 'in_use' } });
    }
  });
}

export const restockThing = (actor: Actor, code: string, input: z.output<typeof restockInput>): Promise<void> =>
  changeOnce(actor, ['restock', code, input], (actor) => addStock(actor, code, input));

export async function addStock(actor: Actor<Queries>, code: string, input: z.output<typeof restockInput>): Promise<void> {
  const { db, now } = actor;
  const thing = await requirePresentItem(db, code);
  const restocked = { type: 'restocked', thing: code, to: thing.parent } as const;
  if ('add' in input) {
    const left = (await adjustStock(db, thing, { by: input.add }, now))!;
    await recordEvent(actor, { ...restocked, detail: { add: input.add, left } });
  } else {
    await adjustStock(db, thing, input, now);
    await recordEvent(actor, { ...restocked, detail: { level: input.level } });
  }
}

export function liquidateThing(
  actor: Actor,
  code: string,
  input: z.output<typeof liquidateInput>,
): Promise<void> {
  return change(actor, async (actor) => {
    const { db, now } = actor;
    const thing = await requirePresentItem(db, code);
    const gone = isGone(input.state);
    if (input.state === 'stored' && thing.state !== 'for_sale') {
      throw fail(409, 'Move the item to a bin to bring it back');
    }
    if (gone && thing.contentCount > 0) throw fail(409, `Move everything out of ${thing.name} first`);

    const price = input.state === 'sold' ? input.priceCents : null;
    await db.run(
      `UPDATE things SET state = ?, sold_price_cents = ?, sold_currency = ?, disposed_on = ?, parent = ?, misses = ? WHERE code = ?`,
      input.state,
      price,
      input.currency,
      gone ? (input.on ?? new Date(now).toISOString().slice(0, 10)) : null,
      gone ? null : thing.parent,
      gone || thing.sighting === 'seen' ? 0 : thing.sighting === 'unverified' ? 1 : 2,
      code,
    );
    await recordEvent(actor, {
      type: 'liquidated',
      thing: code,
      from: thing.parent,
      detail: { state: input.state, ...(price !== null && { priceCents: price, currency: input.currency }) },
    });
  });
}

export function removeThing(actor: Actor, code: string, version?: string): Promise<{ id: string }[]> {
  return change(actor, async (actor) => {
    const { db, now } = actor;
    const thing = await getThing(db, code);
    if (isTier(thing)) {
      throw fail(409, `${thing.name} is a part of ${thing.path.at(-1)!.name}. Change how many levels the shelf has instead.`);
    }
    if (thing.contentCount > 0) throw fail(409, `Move everything out of ${thing.name} first`);
    const files = await db.all<{ id: string }>('DELETE FROM files WHERE thing = ? RETURNING id', code);
    if (version !== undefined && version !== deleteVersion(thing, files)) throw fail(409, 'This changed. Check it before deleting it.');
    await db.run('UPDATE things SET removed_at = ?1, parent = NULL WHERE code = ?2 OR (parent = ?2 AND tier > 0)', now, code);
    await recordEvent(actor, { type: 'removed', thing: code, from: thing.parent });
    return files;
  });
}
