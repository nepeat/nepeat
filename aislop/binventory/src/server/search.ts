import { clearAsin, pieceLabel, retailForms } from '../shared/amazon.js';
import { completeCode, isPrintedCode, parsePartialCode, parseScan, readAddressed, readId, readTagId } from '../shared/codes.js';
import { canSuggest, correction, SEARCH_LIMIT } from '../shared/match.js';
import { compartmentAt } from '../shared/cases.js';
import { householdTagName, placedName } from '../shared/names.js';
import type { Page } from '../shared/pages.js';
import { looksLikePairing } from '../shared/pairing.js';
import { STICKER_CODE } from '../shared/printers.js';
import type { Thing } from '../shared/types.js';
import { UNKNOWN_NUMBER, unitKeys } from '../shared/units.js';
import type { Database, Queries } from './storage.js';
import { PAIRING_KEYS, PRIVATE_KEYS, pairingMatches } from './attributes.js';
import { visible } from './empty-bins.js';
import { mayWrite } from './households.js';
import { markResults } from './rack-layout.js';
import { findThings, listPlaces, matchingThings, named, SHORT_ID } from './things.js';
import { hasSome } from './used-up.js';

const PART = '(t.tier > 0 OR t.slot IS NOT NULL)';
const GONE = "t.state IN ('sold', 'given_away', 'thrown_out')";
/** Without the word that stands for an unknown one, because that is not a number. */
const SERIAL = `CASE lower(t.serial_number) WHEN '${UNKNOWN_NUMBER.toLowerCase()}' THEN '' ELSE t.serial_number END`;
const PLAIN_SERIAL = String.raw`regexp_replace(lower(${SERIAL}), '[\s\u00a0\u2007\u202f\ufeff:-]', '', 'g')`;
const haystack = (kind: Database['kind'], withoutLogins: boolean) => `lower(COALESCE(t.old_code, '') || ' ' || t.name || ' ' || ${withoutLogins ? "CASE WHEN lower(t.description) LIKE '%ilo factory defaults,%' THEN '' ELSE t.description END" : 't.description'} || ' ' || t.elevation
  || ' ' || CASE WHEN t.serial_number = '' THEN '' ELSE ${SERIAL} || ' ' || replace(${SERIAL}, '-', '') || ' ' || ${PLAIN_SERIAL} END
  || ' ' || t.asset_tag || ' ' || t.barcode || ' ' || t.seller
  || ' ' || COALESCE(t.one_off_kind, '')
  || ' ' || COALESCE(CASE WHEN t.notes IS NOT NULL THEN (SELECT string_agg((value ->> 'text') || ' ' || COALESCE(value ->> 'model', ''), ' ')
                       FROM ${kind === 'sqlite' ? 'json_each(t.notes)' : 'json_array_elements(t.notes::json)'}) END, '')
  || ' ' || COALESCE('bin ' || t.bin_color, '')
  || CASE WHEN t.bin_look = 'ammo' THEN ' ammo case' ELSE '' END
  || CASE WHEN t.food = 1 THEN ' food' ELSE '' END
  || ' ' || COALESCE(CASE WHEN t.stock_lots IS NOT NULL THEN (SELECT string_agg((value ->> 'number') || ' ' || (value ->> 'date'), ' ')
                       FROM ${kind === 'sqlite' ? 'json_each(t.stock_lots)' : 'json_array_elements(t.stock_lots::json)'}) END, '')
  || ' ' || COALESCE(t.slot, '')
  || CASE WHEN t.drawer_owner = t.parent_id THEN CASE t.drawer_size WHEN 'case' THEN ' case ' ELSE ' drawer ' END || t.drawer ELSE '' END
  || CASE WHEN t.organizer IS NOT NULL THEN ' organizer' WHEN t.toolbox IS NOT NULL THEN ' toolbox' WHEN t.grid IS NOT NULL THEN ' case' ELSE '' END
  ${withoutLogins ? '' : "|| ' ' || COALESCE(login.hostname, '')"}
  || ' ' || COALESCE(notes.text, '')
  || ' ' || COALESCE(tags.text, '')
  || ' ' || COALESCE(v.name, '') || ' ' || COALESCE(p.name, '') || ' ' || COALESCE(p.model, '')
  || ' ' || COALESCE(parts.text, '')
  || ' ' || COALESCE(numbers.text, ''))`;
/** Everything with the texts to look through, made once and not again for each word. */
const withTexts = (kind: Database['kind'], withoutLogins: boolean) => `WITH texts AS MATERIALIZED (
  SELECT t.id, t.old_code, t.name, t.asset_tag, t.barcode, t.product, t.one_off_kind, t.state, t.created_at, t.removed_at,
    CASE WHEN t.serial_number = '' THEN '' ELSE ${PLAIN_SERIAL} END AS plain_serial, ${haystack(kind, withoutLogins)} AS fields,
    CASE WHEN ${PART} THEN lower(around.name) || ', ' ELSE '' END AS around
  FROM things t LEFT JOIN products p ON p.id = t.product LEFT JOIN vendors v ON v.id = p.vendor
  LEFT JOIN things around ON around.id = t.parent_id
  LEFT JOIN factory_logins login ON login.thing_id = t.id AND t.type = 'asset'
  LEFT JOIN (SELECT product, string_agg(value || ' ' || plain, ' ') AS text FROM part_numbers GROUP BY product) parts ON parts.product = t.product
  LEFT JOIN (SELECT thing_id, string_agg(value || ' ' || plain, ' ') AS text FROM identifiers GROUP BY thing_id) numbers ON numbers.thing_id = t.id
  LEFT JOIN (SELECT x.thing_id, string_agg(h.name_key, ' ') AS text FROM thing_tags x JOIN household_tags h ON h.id = x.tag_id GROUP BY x.thing_id) tags ON tags.thing_id = t.id
  LEFT JOIN (SELECT x.thing_id, string_agg(x.value, ' ') AS text FROM thing_attributes x JOIN attributes a ON a.id = x.attribute_id
             WHERE a.type = 'text' AND a.name_key NOT IN (${PRIVATE_KEYS}) GROUP BY x.thing_id) notes ON notes.thing_id = t.id
  WHERE t.removed_at IS NULL)`;
/** The name as people see it, such as "sleepy walrus#k7f3qx". */
const TAGGED = `lower(t.name) || '#' || ${SHORT_ID}`;
/** A serial number or another number of this one unit. Part numbers are shared, so they do not count. */
const hasNumber = (key: string, serial: string) =>
  `(${key} <> '' AND (${serial} = ${key} OR t.id IN (SELECT i.thing_id FROM identifiers i WHERE i.plain = ${key})))`;
/** Takes both of the `unitKeys` of what is looked for. */
const isUnit = (key: string, alternate: string, serial = PLAIN_SERIAL) => `(${hasNumber(key, serial)} OR ${hasNumber(alternate, serial)})`;

const BY_NUMBER = `(?1 IN (lower(t.asset_tag), lower(t.barcode)) OR ${isUnit('?2', '?3')})`;
const exactPairing = (key: string) => `t.id IN (SELECT a_value.thing_id FROM thing_attributes a_value JOIN attributes a_key ON a_key.id = a_value.attribute_id
  WHERE a_key.name_key IN (${PAIRING_KEYS}) AND lower(a_value.value) = ${key})`;
const numberValues = (text: string) => [text.toLowerCase(), ...unitKeys(text)];
const SCAN_ORDER = `${GONE}, t.last_seen_at DESC, t.id`;

function retailMatch(text: string, values: string[]) {
  const forms = retailForms(text);
  if (!forms.length) return 'FALSE';
  const keys = forms.map((form) => `?${values.push(form.toLowerCase())}`).join(', ');
  return `(t.product IN (SELECT product FROM part_numbers WHERE plain IN (${keys}))
    OR t.id IN (SELECT x.thing_id FROM thing_attributes x JOIN attributes a ON a.id = x.attribute_id
      WHERE a.name_key = 'barcode' AND lower(x.value) IN (${keys})))`;
}

/** Looks through everything for the IDs first, because reading a thing whole takes much longer. */
async function scanFor(db: Queries, where: string, values: string[]): Promise<Thing[]> {
  const found = await db.all<{ id: string }>(`SELECT t.id FROM things t WHERE t.removed_at IS NULL AND ${where}`, ...values);
  if (!found.length) return [];
  return findThings(db, `t.id IN (${found.map(() => '?').join(', ')})`, found.map(({ id }) => id), SCAN_ORDER);
}

export async function scanNumber(db: Queries, raw: string): Promise<Thing[]> {
  const text = raw.trim();
  return text ? scanFor(db, BY_NUMBER, numberValues(text)) : [];
}

/** Something that has one of these numbers already. However many there are, everything is looked through once. */
export async function findNumbered(db: Queries, numbers: string[]): Promise<Thing | undefined> {
  const texts = [...new Set(numbers.map((text) => text.trim().toLowerCase()))];
  const keys = [...new Set(numbers.flatMap(unitKeys))].filter(Boolean);
  if (!keys.length) return undefined;
  const list = (values: string[], before: number) => values.map((_, index) => `?${before + index + 1}`).join(', ');
  const [found] = await scanFor(db, `(lower(t.asset_tag) IN (${list(texts, 0)}) OR lower(t.barcode) IN (${list(texts, 0)})
    OR ${PLAIN_SERIAL} IN (${list(keys, texts.length)})
    OR t.id IN (SELECT thing_id FROM identifiers WHERE plain IN (${list(keys, texts.length)})))`, [...texts, ...keys]);
  return found;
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
  const text = clearAsin(raw) ?? raw.trim();
  const id = 'code' in parsed ? parsed.code : readId(text);
  if (looksLikePairing(text)) {
    const ids = await pairingMatches(db, text);
    if (ids.length) return scanFor(db, `(${BY_NUMBER} OR t.id IN (${ids.map((_, i) => `?${4 + i}`).join(', ')}))`, [...numberValues(text), ...ids]);
  }
  if (!id) {
    const values = numberValues(text);
    return text ? scanFor(db, `(${BY_NUMBER} OR ${retailMatch(text, values)} OR ${exactPairing('?1')})`, values) : [];
  }
  const [isNamed, name] = named(id, '?4');
  return scanFor(db, `(${BY_NUMBER} OR ${isNamed})`, [...numberValues(text), name]);
}

const NUMBER = 'substr(t.old_code, 5)';

interface Circumstances {
  tag?: string | undefined;
  scanned?: boolean;
  oneOffs?: boolean;
  host?: string;
  assistant?: boolean;
  places?: boolean;
  except?: string | undefined;
  limit?: number | undefined;
  offset?: number;
}

export async function search(db: Database, query: string, { scanned, oneOffs, host, places, except, limit, offset, assistant = false, tag }: Circumstances = {}): Promise<Page<Thing>> {
  if (scanned && STICKER_CODE.test(query.trim())) return { rows: [], total: 0 };
  const tagKey = tag === undefined ? undefined : householdTagName(tag).toLowerCase();
  const members = 'SELECT x.thing_id FROM thing_tags x JOIN household_tags h ON h.id = x.tag_id WHERE h.name_key = ?';
  if (tagKey !== undefined && !query.trim()) {
    const page = await matchingThings(db, `${oneOffs ? 't.one_off_kind IS NOT NULL AND ' : ''}t.id <> ? AND t.id IN (${members})`,
      [except ?? '', tagKey], `${GONE}, lower(t.name), t.id`, limit ?? Infinity, undefined, offset);
    if (!assistant) await markResults(db, page.rows);
    return page;
  }
  const tagged = tagKey === undefined ? undefined : new Set((await db.all<{ thing_id: string }>(
    `${members} ORDER BY x.thing_id`, tagKey,
  )).map(({ thing_id }) => thing_id));
  if (tagged && !tagged.size) return { rows: [], total: 0 };
  if (looksLikePairing(query)) {
    const ids = (await pairingMatches(db, query)).filter((id) => id !== except);
    if (ids.length) return matchingThings(db,
      `${oneOffs ? 't.one_off_kind IS NOT NULL AND ' : ''}t.id IN (${ids.map(() => '?').join(', ')})`,
      ids, SCAN_ORDER, limit ?? Infinity, undefined, offset, { tagged });
  }
  const piece = pieceLabel(query);
  if (piece) {
    const values = unitKeys(piece.identifier);
    return matchingThings(db, `${oneOffs ? 't.one_off_kind IS NOT NULL AND ' : ''}${except ? 't.id <> ?3 AND ' : ''}${isUnit('?1', '?2')}`,
      [...values, ...(except ? [except] : [])], SCAN_ORDER, limit ?? Infinity, undefined, offset, { tagged });
  }
  const text = completeCode(query, host) ?? clearAsin(query) ?? query;
  const typed = text.replace(/["“”]/g, ' ').replace(/\s+/g, ' ').trim();
  const phrase = typed.toLowerCase();
  if (!phrase) return { rows: [], total: 0 };
  const words = phrase.split(' ').slice(0, 10);
  const part = parsePartialCode(phrase, { scanned });
  const code = completeCode(query, host) ?? (scanned ? readId(phrase) : readTagId(phrase) ?? readAddressed(phrase));
  const [isNamed, name] = named(code ?? '', `?${words.length + 7}`);

  const whole = `?${words.length + 1}`;
  const values = [...words, phrase, part?.prefix ?? '', part?.digits ?? '', ...unitKeys(typed), part?.id ?? '', name, ...(except ? [except] : [])];
  const retail = retailMatch(typed, values);
  const prefix = `?${words.length + 2}`;
  const digits = `?${words.length + 3}`;
  const unit = isUnit(`?${words.length + 4}`, `?${words.length + 5}`, 't.plain_serial');
  const id = `?${words.length + 6}`;
  const sameNumber = `ltrim(${NUMBER}, '0') = ltrim(${digits}, '0')`;
  const isPartOfNumber = `(${digits} <> '' AND t.old_code IS NOT NULL AND substr(t.old_code, 1, length(${prefix})) = ${prefix}
    AND (${sameNumber} OR strpos(${NUMBER}, ${digits}) > 0))`;
  const isPartOfId = `(${id} <> '' AND strpos(${SHORT_ID}, ${id}) > 0)`;
  const own = words.map((word, index) => {
    const isIn = (texts: string) => `strpos(${texts}, ?${index + 1}) > 0`;
    return word.includes('#') ? `(${isIn('t.fields')} OR ${isIn(TAGGED)})` : isIn('t.fields');
  });
  const withParent = own.map((isOwn, index) => `(${isOwn} OR strpos(t.around, ?${index + 1}) > 0)`);
  const hasWords = `((${own.join(' OR ')}) AND ${withParent.join(' AND ')})`;
  const distance = `CASE
    WHEN ${unit} OR ${retail} OR ${whole} IN (lower(t.asset_tag), lower(t.barcode)) THEN 0
    WHEN ${isNamed} OR (${isPartOfNumber} AND ${sameNumber}) OR ${whole} IN (lower(t.name), ${TAGGED}) THEN 1
    WHEN ${isPartOfNumber} AND 1 IN (strpos(${NUMBER}, ${digits}), strpos(ltrim(${NUMBER}, '0'), ${digits})) THEN 2
    WHEN strpos(lower(t.name), ${whole}) = 1 THEN 3
    WHEN strpos(lower(t.name), ${whole}) > 0 THEN 4
    WHEN t.around <> '' AND strpos(replace(t.around || lower(t.name), ',', ''), replace(${whole}, ',', '')) > 0 THEN 4
    WHEN ${isPartOfNumber} OR ${isPartOfId} THEN 5
    ELSE 6 END`;

  const parts = phrase.split(/[\s,]+/).filter(Boolean);
  const address = parts.some((word) => /^[a-z][1-9]\d?$/.test(word));
  const close = new Map<string, string>();
  const suggest = !scanned && !part?.isCertain && phrase.length <= 200 && parts.length <= words.length && canSuggest(query);
  const placeNames = new Map<string, string>();
  const include = !oneOffs && (places || address) ? async (matches: Set<string>) => {
    const all = await listPlaces(db);
    const pathOf = (place: Thing) => [place, ...place.path].map((node) => `${placedName(node)} ${node.elevation} ${node.compartment ?? ''}`).join(' ').toLowerCase();
    for (const place of all) {
      if (place.id === except) continue;
      if (!places && (!place.drawer || !parts.includes(place.drawer.toLowerCase()))) continue;
      const path = pathOf(place);
      if (parts.every((word) => path.includes(word))) matches.add(place.id);
      else if (suggest && places) placeNames.set(place.id, [...place.path, place].map((node) => node.name).join(' '));
    }
    if (places) return;
    // A compartment has no row of its own, so what lies in it is found by its cell and by the names of the places around it.
    const cases = new Map(all.filter(({ grid }) => grid).map((place) => [place.id, place]));
    const cells = cases.size ? await db.all<{ id: string; name: string; parent_id: string; compartment: string }>(
      `SELECT t.id, t.name, t.parent_id, t.compartment FROM things t
       WHERE t.removed_at IS NULL AND t.compartment IS NOT NULL AND t.compartment_owner = t.parent_id AND ${hasSome('t')} AND ${visible('t')} ORDER BY lower(t.name), t.id`,
    ) : [];
    for (const { id, name, parent_id, compartment } of cells) {
      const around = cases.get(parent_id);
      const lies = around && compartmentAt(around.grid, compartment);
      if (!lies || id === except) continue;
      const wanted = parts.filter((word) => compartmentAt(around.grid, word.toUpperCase()) === lies);
      const path = `${name.toLowerCase()} ${pathOf(around)}`;
      if (wanted.length > 0 && parts.every((word) => wanted.includes(word) || path.includes(word))) matches.add(id);
    }
  } : undefined;
  const legacy = limit === undefined && !tagged ? `LIMIT CASE WHEN EXISTS (SELECT 1 FROM things WHERE removed_at IS NULL AND lower(one_off_kind) = ${whole})
    THEN (SELECT count(*) FROM things) ELSE ${SEARCH_LIMIT} END` : '';
  const addClose = async (matches: Set<string>) => {
    const [only] = matches;
    if (only && await db.first(
      `SELECT t.id FROM things t WHERE t.id = ?1 AND (?2 IN (lower(t.name), lower(t.asset_tag), lower(t.barcode), ${PLAIN_SERIAL})
        OR EXISTS (SELECT 1 FROM identifiers i WHERE i.thing_id = t.id AND i.plain = ?2)
        OR EXISTS (SELECT 1 FROM part_numbers n WHERE n.product = t.product AND n.plain = ?2))`, only, phrase,
    )) return;
    const candidates = await db.all<{ id: string; names: string }>(
      `SELECT t.id, t.name || ' ' || COALESCE(p.name, '') || ' ' || COALESCE(v.name, '') || ' ' || COALESCE(t.one_off_kind, '') AS names
       FROM things t LEFT JOIN products p ON p.id = t.product LEFT JOIN vendors v ON v.id = p.vendor
       WHERE t.removed_at IS NULL AND ${visible('t')} ${oneOffs ? 'AND t.one_off_kind IS NOT NULL' : ''}
       ORDER BY ${GONE}, lower(t.name), t.created_at, t.id`,
    );
    for (const { id, names } of candidates) {
      if (id === except || matches.has(id) || (tagged && !tagged.has(id))) continue;
      const corrected = correction(words, placeNames.get(id) ?? names);
      if (!corrected) continue;
      close.set(id, corrected);
      matches.add(id);
      if (limit === undefined && matches.size >= SEARCH_LIMIT) break;
    }
  };
  const page = await matchingThings(
    db,
    `${oneOffs ? 't.one_off_kind IS NOT NULL AND ' : ''}${except ? `t.id <> ?${words.length + 8} AND ` : ''}
     (${isNamed} OR (${visible('t')} AND (${isPartOfNumber} OR ${isPartOfId} OR ${unit} OR ${retail} OR ${hasWords} OR ${exactPairing(whole)})))`,
    values,
    `${distance} <= 1 DESC, ${GONE}, ${distance},
     CASE WHEN ${isPartOfNumber} THEN t.old_code END NULLS FIRST, lower(t.name), t.created_at, t.id ${legacy}`,
    limit ?? Infinity, include, offset, { before: withTexts(db.kind, assistant || !mayWrite()), from: 'texts', suggest: suggest ? addClose : undefined, tagged },
  );
  if (!assistant) await markResults(db, page.rows);
  for (const row of page.rows) {
    const corrected = close.get(row.id);
    if (corrected) row.closeMatch = corrected;
  }
  return page;
}
