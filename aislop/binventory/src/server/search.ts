import { completeCode, isPrintedCode, parsePartialCode, parseScan, readId } from '../shared/codes.js';
import { SEARCH_LIMIT } from '../shared/match.js';
import type { Page } from '../shared/pages.js';
import { STICKER_CODE } from '../shared/printers.js';
import type { Thing } from '../shared/types.js';
import { UNKNOWN_NUMBER, unitKeys } from '../shared/units.js';
import type { Database, Queries } from './storage.js';
import { findThings, listPlaces, matchingThings, named, SHORT_ID } from './things.js';

const PART = '(t.tier > 0 OR t.slot IS NOT NULL)';
const PARENT_NAME = `CASE WHEN ${PART} THEN (SELECT lower(s.name) || ', ' FROM things s WHERE s.id = t.parent_id) ELSE '' END`;
const GONE = "t.state IN ('sold', 'given_away', 'thrown_out')";
/** Without the word that stands for an unknown one, because that is not a number. */
const SERIAL = `CASE lower(t.serial_number) WHEN '${UNKNOWN_NUMBER.toLowerCase()}' THEN '' ELSE t.serial_number END`;
const PLAIN_SERIAL = String.raw`regexp_replace(lower(${SERIAL}), '[\s\u00a0\u2007\u202f\ufeff:-]', '', 'g')`;
const haystack = (kind: Database['kind'], assistant: boolean) => `lower(COALESCE(t.old_code, '') || ' ' || t.name || ' ' || ${assistant ? "CASE WHEN lower(t.description) LIKE '%ilo factory defaults,%' THEN '' ELSE t.description END" : 't.description'} || ' ' || t.elevation
  || ' ' || ${SERIAL} || ' ' || replace(${SERIAL}, '-', '') || ' ' || ${PLAIN_SERIAL}
  || ' ' || t.asset_tag || ' ' || t.barcode || ' ' || t.seller
  || ' ' || COALESCE(t.one_off_kind, '')
  || ' ' || COALESCE('bin ' || t.bin_color, '')
  || CASE WHEN t.food = 1 THEN ' food' ELSE '' END
  || ' ' || COALESCE((SELECT string_agg((value ->> 'number') || ' ' || (value ->> 'date'), ' ')
                       FROM ${kind === 'sqlite' ? 'json_each(t.stock_lots)' : 'json_array_elements(t.stock_lots::json)'}), '')
  || ' ' || COALESCE(t.slot, '')
  ${assistant ? '' : "|| ' ' || COALESCE((SELECT f.hostname FROM factory_logins f WHERE f.thing_id = t.id AND t.type = 'asset'), '')"}
  || ' ' || COALESCE((SELECT string_agg(x.value, ' ') FROM thing_attributes x JOIN attributes a ON a.id = x.attribute_id
                       WHERE x.thing_id = t.id AND a.type = 'text'), '')
  || ' ' || COALESCE(v.name, '') || ' ' || COALESCE(p.name, '') || ' ' || COALESCE(p.model, '')
  || ' ' || COALESCE((SELECT string_agg(n.value || ' ' || n.plain, ' ') FROM part_numbers n WHERE n.product = p.id), '')
  || ' ' || COALESCE((SELECT string_agg(i.value || ' ' || i.plain, ' ') FROM identifiers i WHERE i.thing_id = t.id), ''))`;
/** The name as people see it, such as "sleepy walrus#k7f3qx". */
const TAGGED = `lower(t.name) || '#' || ${SHORT_ID}`;
/** A serial number or another number of this one unit. Part numbers are shared, so they do not count. */
const hasNumber = (key: string) =>
  `(${key} <> '' AND (${PLAIN_SERIAL} = ${key} OR EXISTS (SELECT 1 FROM identifiers i WHERE i.thing_id = t.id AND i.plain = ${key})))`;
/** Takes both of the `unitKeys` of what is looked for. */
const isUnit = (key: string, alternate: string) => `(${hasNumber(key)} OR ${hasNumber(alternate)})`;

const BY_NUMBER = `(?1 IN (lower(t.asset_tag), lower(t.barcode)) OR ${isUnit('?2', '?3')})`;
const numberValues = (text: string) => [text.toLowerCase(), ...unitKeys(text)];
const SCAN_ORDER = `${GONE}, t.last_seen_at DESC, t.id`;

export async function scanNumber(db: Queries, raw: string): Promise<Thing[]> {
  const text = raw.trim();
  return text ? findThings(db, BY_NUMBER, numberValues(text), SCAN_ORDER) : [];
}

/**
 * What a barcode stands for. One without our address or a prefix is one of our IDs only if something here has that ID.
 * A maker can use the same characters, so whatever has them as its own number is found as well, and a person chooses.
 */
export async function scan(db: Queries, raw: string, host?: string): Promise<Thing[]> {
  if (STICKER_CODE.test(raw.trim())) return [];
  const parsed = parseScan(raw, host);
  if ('code' in parsed && !isPrintedCode(raw)) {
    const [where, value] = named(parsed.code);
    return findThings(db, where, [value]);
  }
  const text = raw.trim();
  const id = 'code' in parsed ? parsed.code : readId(text);
  if (!id) return scanNumber(db, text);
  const [isNamed, name] = named(id, '?4');
  return findThings(db, `(${BY_NUMBER} OR ${isNamed})`, [...numberValues(text), name], SCAN_ORDER);
}

const NUMBER = 'substr(t.old_code, 5)';

interface Circumstances {
  scanned?: boolean;
  oneOffs?: boolean;
  host?: string;
  assistant?: boolean;
  places?: boolean;
  except?: string | undefined;
  limit?: number | undefined;
}

export async function search(db: Database, query: string, { scanned, oneOffs, host, places, except, limit, assistant = false }: Circumstances = {}): Promise<Page<Thing>> {
  if (scanned && STICKER_CODE.test(query.trim())) return { rows: [], total: 0 };
  const text = completeCode(query, host) ?? query;
  const typed = text.replace(/["“”]/g, ' ').replace(/\s+/g, ' ').trim();
  const phrase = typed.toLowerCase();
  if (!phrase) return { rows: [], total: 0 };
  const words = phrase.split(' ').slice(0, 10);
  const part = parsePartialCode(phrase, { scanned });
  const [isNamed, name] = named(completeCode(query, host) ?? readId(phrase) ?? '', `?${words.length + 7}`);

  const whole = `?${words.length + 1}`;
  const prefix = `?${words.length + 2}`;
  const digits = `?${words.length + 3}`;
  const unit = isUnit(`?${words.length + 4}`, `?${words.length + 5}`);
  const id = `?${words.length + 6}`;
  const sameNumber = `ltrim(${NUMBER}, '0') = ltrim(${digits}, '0')`;
  const isPartOfNumber = `(${digits} <> '' AND t.old_code IS NOT NULL AND substr(t.old_code, 1, length(${prefix})) = ${prefix}
    AND (${sameNumber} OR strpos(${NUMBER}, ${digits}) > 0))`;
  const isPartOfId = `(${id} <> '' AND strpos(${SHORT_ID}, ${id}) > 0)`;
  const fields = haystack(db.kind, assistant);
  const own = words.map((word, index) => {
    const isIn = (texts: string) => `strpos(${texts}, ?${index + 1}) > 0`;
    return word.includes('#') ? `(${isIn(fields)} OR ${isIn(TAGGED)})` : isIn(fields);
  });
  const withParent = own.map((isOwn, index) => `(${isOwn} OR strpos(${PARENT_NAME}, ?${index + 1}) > 0)`);
  const hasWords = `((${own.join(' AND ')}) OR (${PART} AND (${own.join(' OR ')}) AND ${withParent.join(' AND ')}))`;
  const distance = `CASE
    WHEN ${unit} OR ${whole} IN (lower(t.asset_tag), lower(t.barcode)) THEN 0
    WHEN ${isNamed} OR (${isPartOfNumber} AND ${sameNumber}) OR ${whole} IN (lower(t.name), ${TAGGED}) THEN 1
    WHEN ${isPartOfNumber} AND 1 IN (strpos(${NUMBER}, ${digits}), strpos(ltrim(${NUMBER}, '0'), ${digits})) THEN 2
    WHEN strpos(lower(t.name), ${whole}) = 1 THEN 3
    WHEN strpos(lower(t.name), ${whole}) > 0 THEN 4
    WHEN ${PART} AND strpos(replace(${PARENT_NAME} || lower(t.name), ',', ''), replace(${whole}, ',', '')) > 0 THEN 4
    WHEN ${isPartOfNumber} OR ${isPartOfId} THEN 5
    ELSE 6 END`;

  const include = places ? async (matches: Set<string>) => {
    const parts = query.trim().toLowerCase().split(/\s+/);
    for (const place of await listPlaces(db)) {
      const path = [place, ...place.path].map((node) => `${node.name} ${node.elevation}`).join(' ').toLowerCase();
      if (parts.every((word) => path.includes(word))) matches.add(place.id);
    }
  } : undefined;
  const legacy = limit === undefined ? `LIMIT CASE WHEN EXISTS (SELECT 1 FROM things WHERE removed_at IS NULL AND lower(one_off_kind) = ${whole})
    THEN (SELECT count(*) FROM things) ELSE ${SEARCH_LIMIT} END` : '';
  return matchingThings(
    db,
    `${oneOffs ? 't.one_off_kind IS NOT NULL AND ' : ''}${except ? `t.id <> ?${words.length + 8} AND ` : ''}
     (${isNamed} OR ${isPartOfNumber} OR ${isPartOfId} OR ${unit} OR ${hasWords})`,
    [...words, phrase, part?.prefix ?? '', part?.digits ?? '', ...unitKeys(typed), part?.id ?? '', name, ...(except ? [except] : [])],
    `${distance} <= 1 DESC, ${GONE}, ${distance},
     CASE WHEN ${isPartOfNumber} THEN t.old_code END NULLS FIRST, lower(t.name), t.created_at, t.id ${legacy}`,
    limit ?? Infinity, include,
  );
}
