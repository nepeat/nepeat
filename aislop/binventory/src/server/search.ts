import { completeCode, parsePartialCode, parseScan } from '../shared/codes.js';
import { SEARCH_LIMIT } from '../shared/match.js';
import type { Thing } from '../shared/types.js';
import type { Queries } from './storage.js';
import { findThings } from './things.js';

const GONE = "t.state IN ('sold', 'given_away', 'thrown_out')";
const HAYSTACK = `lower(t.code || ' ' || t.name || ' ' || t.description || ' ' || t.elevation
  || ' ' || t.serial_number || ' ' || replace(t.serial_number, '-', '')
  || ' ' || t.asset_tag || ' ' || t.barcode || ' ' || t.seller)`;

export async function scan(db: Queries, raw: string): Promise<Thing[]> {
  const parsed = parseScan(raw);
  if ('code' in parsed) return findThings(db, 't.code = ?', [parsed.code]);
  if (!parsed.text) return [];
  return findThings(
    db,
    '? IN (lower(t.asset_tag), lower(t.serial_number), lower(t.barcode))',
    [parsed.text.toLowerCase()],
    `${GONE}, t.last_seen_at DESC, t.code LIMIT 20`,
  );
}

const NUMBER = 'substr(t.code, 5)';

export async function search(db: Queries, query: string): Promise<Thing[]> {
  const text = completeCode(query) ?? query;
  const phrase = text.replace(/["“”]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!phrase) return [];
  const words = phrase.split(' ').slice(0, 10);
  const part = parsePartialCode(phrase);

  const whole = `?${words.length + 1}`;
  const prefix = `?${words.length + 2}`;
  const digits = `?${words.length + 3}`;
  const sameNumber = `ltrim(${NUMBER}, '0') = ltrim(${digits}, '0')`;
  const isPartOfCode = `(${digits} <> '' AND substr(t.code, 1, length(${prefix})) = ${prefix}
    AND (${sameNumber} OR strpos(${NUMBER}, ${digits}) > 0))`;
  const hasWords = words.map((_, index) => `strpos(${HAYSTACK}, ?${index + 1}) > 0`).join(' AND ');
  const distance = `CASE
    WHEN ${whole} IN (lower(t.serial_number), lower(t.asset_tag), lower(t.barcode)) THEN 0
    WHEN (${isPartOfCode} AND ${sameNumber}) OR lower(t.name) = ${whole} THEN 1
    WHEN ${isPartOfCode} AND 1 IN (strpos(${NUMBER}, ${digits}), strpos(ltrim(${NUMBER}, '0'), ${digits})) THEN 2
    WHEN strpos(lower(t.name), ${whole}) = 1 THEN 3
    WHEN strpos(lower(t.name), ${whole}) > 0 THEN 4
    WHEN ${isPartOfCode} THEN 5
    ELSE 6 END`;

  return findThings(
    db,
    `(${isPartOfCode} OR (${hasWords}))`,
    [...words, phrase, part?.prefix ?? '', part?.digits ?? ''],
    `${distance} <= 1 DESC, ${GONE}, ${distance},
     CASE WHEN ${isPartOfCode} THEN t.code END NULLS FIRST, lower(t.name), t.created_at, t.code
     LIMIT ${SEARCH_LIMIT}`,
  );
}
