import { completeCode, parsePartialCode, parseScan } from '../shared/codes.js';
import { SEARCH_LIMIT } from '../shared/match.js';
import type { Thing } from '../shared/types.js';
import type { Database } from './storage.js';
import { findThings } from './things.js';

const GONE = "t.state IN ('sold', 'given_away', 'thrown_out')";
const HAYSTACK = `lower(t.code || ' ' || t.name || ' ' || t.description || ' ' || t.elevation
  || ' ' || t.serial_number || ' ' || replace(t.serial_number, '-', '')
  || ' ' || t.asset_tag || ' ' || t.barcode || ' ' || t.seller)`;

export function scan(db: Database, raw: string): Thing[] {
  const parsed = parseScan(raw);
  if ('code' in parsed) return findThings(db, 't.code = ?', [parsed.code]);
  if (!parsed.text) return [];
  return findThings(
    db,
    `(t.asset_tag = ?1 COLLATE NOCASE OR t.serial_number = ?1 COLLATE NOCASE OR t.barcode = ?1 COLLATE NOCASE)`,
    [parsed.text],
    `${GONE}, t.last_seen_at DESC LIMIT 20`,
  );
}

const NUMBER = 'substr(t.code, 5)';

export function search(db: Database, query: string): Thing[] {
  const phrase = (completeCode(query) ?? query).replace(/["“”]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!phrase) return [];
  const words = phrase.split(' ').slice(0, 10);
  const part = parsePartialCode(phrase);

  const whole = `lower(?${words.length + 1})`;
  const prefix = `?${words.length + 2}`;
  const digits = `?${words.length + 3}`;
  const sameNumber = `CAST(${NUMBER} AS INTEGER) = CAST(${digits} AS INTEGER)`;
  const isPartOfCode = `(${digits} <> '' AND substr(t.code, 1, length(${prefix})) = ${prefix}
    AND (${sameNumber} OR instr(${NUMBER}, ${digits}) > 0))`;
  const hasWords = words.map((_, index) => `instr(${HAYSTACK}, lower(?${index + 1})) > 0`).join(' AND ');
  const distance = `CASE
    WHEN ${whole} IN (lower(t.serial_number), lower(t.asset_tag), lower(t.barcode)) THEN 0
    WHEN (${isPartOfCode} AND ${sameNumber}) OR lower(t.name) = ${whole} THEN 1
    WHEN ${isPartOfCode} AND 1 IN (instr(${NUMBER}, ${digits}), instr(ltrim(${NUMBER}, '0'), ${digits})) THEN 2
    WHEN instr(lower(t.name), ${whole}) = 1 THEN 3
    WHEN instr(lower(t.name), ${whole}) > 0 THEN 4
    WHEN ${isPartOfCode} THEN 5
    ELSE 6 END`;

  return findThings(
    db,
    `(${isPartOfCode} OR (${hasWords}))`,
    [...words, phrase, part?.prefix ?? '', part?.digits ?? ''],
    `${distance} <= 1 DESC, ${GONE}, ${distance},
     CASE WHEN ${isPartOfCode} THEN t.code END, t.name COLLATE NOCASE, t.rowid
     LIMIT ${SEARCH_LIMIT}`,
  );
}
