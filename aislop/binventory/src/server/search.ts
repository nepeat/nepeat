import { parseScan } from '../shared/codes.js';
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

export function search(db: Database, query: string): Thing[] {
  const parsed = parseScan(query);
  if ('code' in parsed) return scan(db, query);

  const phrase = parsed.text.replace(/["“”]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!phrase) return [];
  const words = phrase.split(' ').slice(0, 10);
  const whole = `lower(?${words.length + 1})`;
  return findThings(
    db,
    words.map((_, index) => `instr(${HAYSTACK}, lower(?${index + 1})) > 0`).join(' AND '),
    [...words, phrase],
    `${whole} IN (lower(t.serial_number), lower(t.asset_tag), lower(t.barcode)) DESC,
     ${GONE},
     instr(lower(t.name), ${whole}) = 1 DESC,
     instr(lower(t.name), ${whole}) > 0 DESC,
     t.name COLLATE NOCASE, t.rowid
     LIMIT 60`,
  );
}
