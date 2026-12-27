import { completeCode, parsePartialCode, parseScan } from '../shared/codes.js';
import { SEARCH_LIMIT } from '../shared/match.js';
import type { Thing } from '../shared/types.js';
import { unitKey } from '../shared/units.js';
import type { Queries } from './storage.js';
import { findThings } from './things.js';

/** A level is found by the name of its shelf too, but only together with something of its own, such as "rack 1 level 2". */
const SHELF_NAME = `CASE WHEN t.tier > 0 THEN (SELECT lower(s.name) || ', ' FROM things s WHERE s.code = t.parent) ELSE '' END`;
const GONE = "t.state IN ('sold', 'given_away', 'thrown_out')";
const HAYSTACK = `lower(t.code || ' ' || t.name || ' ' || t.description || ' ' || t.elevation
  || ' ' || t.serial_number || ' ' || replace(t.serial_number, '-', '')
  || ' ' || t.asset_tag || ' ' || t.barcode || ' ' || t.seller
  || ' ' || COALESCE(v.name, '') || ' ' || COALESCE(p.name, '') || ' ' || COALESCE(p.model, '')
  || ' ' || COALESCE((SELECT string_agg(n.value || ' ' || n.plain, ' ') FROM part_numbers n WHERE n.product = p.id), '')
  || ' ' || COALESCE((SELECT string_agg(i.value || ' ' || i.plain, ' ') FROM identifiers i WHERE i.thing = t.code), ''))`;
const PLAIN_SERIAL = "replace(replace(replace(lower(t.serial_number), '-', ''), ':', ''), ' ', '')";
/** A serial number or another number of this one unit. Part numbers are shared, so they do not count. */
const isUnit = (key: string) =>
  `(${key} <> '' AND (${PLAIN_SERIAL} = ${key} OR EXISTS (SELECT 1 FROM identifiers i WHERE i.thing = t.code AND i.plain = ${key})))`;

export async function scan(db: Queries, raw: string, host?: string): Promise<Thing[]> {
  const parsed = parseScan(raw, host);
  if ('code' in parsed) return findThings(db, 't.code = ?', [parsed.code]);
  if (!parsed.text) return [];
  return findThings(
    db,
    `(?1 IN (lower(t.asset_tag), lower(t.barcode)) OR ${isUnit('?2')})`,
    [parsed.text.toLowerCase(), unitKey(parsed.text)],
    `${GONE}, t.last_seen_at DESC, t.code LIMIT 20`,
  );
}

const NUMBER = 'substr(t.code, 5)';

interface Circumstances {
  scanned?: boolean;
  host?: string;
}

export async function search(db: Queries, query: string, { scanned, host }: Circumstances = {}): Promise<Thing[]> {
  const text = completeCode(query, host) ?? query;
  const phrase = text.replace(/["“”]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!phrase) return [];
  const words = phrase.split(' ').slice(0, 10);
  const part = parsePartialCode(phrase, { scanned });

  const whole = `?${words.length + 1}`;
  const prefix = `?${words.length + 2}`;
  const digits = `?${words.length + 3}`;
  const unit = isUnit(`?${words.length + 4}`);
  const sameNumber = `ltrim(${NUMBER}, '0') = ltrim(${digits}, '0')`;
  const isPartOfCode = `(${digits} <> '' AND substr(t.code, 1, length(${prefix})) = ${prefix}
    AND (${sameNumber} OR strpos(${NUMBER}, ${digits}) > 0))`;
  const own = words.map((_, index) => `strpos(${HAYSTACK}, ?${index + 1}) > 0`);
  const withShelf = own.map((isOwn, index) => `(${isOwn} OR strpos(${SHELF_NAME}, ?${index + 1}) > 0)`);
  const hasWords = `((${own.join(' AND ')}) OR (t.tier > 0 AND (${own.join(' OR ')}) AND ${withShelf.join(' AND ')}))`;
  const distance = `CASE
    WHEN ${unit} OR ${whole} IN (lower(t.asset_tag), lower(t.barcode)) THEN 0
    WHEN (${isPartOfCode} AND ${sameNumber}) OR lower(t.name) = ${whole} THEN 1
    WHEN ${isPartOfCode} AND 1 IN (strpos(${NUMBER}, ${digits}), strpos(ltrim(${NUMBER}, '0'), ${digits})) THEN 2
    WHEN strpos(lower(t.name), ${whole}) = 1 THEN 3
    WHEN strpos(lower(t.name), ${whole}) > 0 THEN 4
    WHEN t.tier > 0 AND strpos(replace(${SHELF_NAME} || lower(t.name), ',', ''), replace(${whole}, ',', '')) > 0 THEN 4
    WHEN ${isPartOfCode} THEN 5
    ELSE 6 END`;

  return findThings(
    db,
    `(${isPartOfCode} OR ${unit} OR ${hasWords})`,
    [...words, phrase, part?.prefix ?? '', part?.digits ?? '', unitKey(phrase)],
    `${distance} <= 1 DESC, ${GONE}, ${distance},
     CASE WHEN ${isPartOfCode} THEN t.code END NULLS FIRST, lower(t.name), t.created_at, t.code
     LIMIT ${SEARCH_LIMIT}`,
  );
}
