import { z } from 'zod';
import { readCode } from '../shared/codes.js';
import { isProductCode } from '../shared/label-rules.js';
import { containsPairing } from '../shared/pairing.js';
import type { LookupFact, LookupQuery, LookupResult } from '../shared/lookup.js';
import { plainNumber, readSerialIn, unitKeys } from '../shared/units.js';
import { fail } from './context.js';
import { privatePairing } from './attributes.js';
import { selectProducts } from './products.js';
import type { Queries } from './storage.js';

export const lookupInput = z.strictObject({
  query: z.string().trim().min(2).max(120).regex(/^[^\p{C}]+$/u),
  scanned: z.boolean(),
});

function gtinCheck(body: string) {
  const sum = [...body].reverse().reduce((total, digit, i) => total + Number(digit) * (i % 2 ? 1 : 3), 0);
  return String((10 - sum % 10) % 10);
}

function isbnCheck(body: string) {
  const sum = [...body].reduce((total, digit, i) => total + Number(digit) * (10 - i), 0);
  const check = (11 - sum % 11) % 11;
  return check === 10 ? 'X' : String(check);
}

export function productCode(text: string): LookupQuery | null {
  const code = text.replace(/^isbn(?:-1[03])?[: ]+/i, '').replace(/[ -]/g, '').toUpperCase();
  if (/^(\d)\1+$/.test(code)) return null;
  if (/^\d{9}[\dX]$/.test(code) && isbnCheck(code.slice(0, 9)) === code[9]) {
    const body = '978' + code.slice(0, 9);
    return { kind: 'isbn', value: body + gtinCheck(body) };
  }
  if (!isProductCode(code)) return null;
  const value = code.length === 14 && code[0] === '0' ? code.slice(1) : code;
  return { kind: /^97[89]\d{10}$/.test(value) ? 'isbn' : 'gtin', value };
}

export const lookupKey = ({ kind, value }: LookupQuery) =>
  kind === 'text' ? `text:${value.toLowerCase().replace(/\s+/g, ' ')}` : `code:${value.padStart(14, '0')}`;

function localKeys(query: LookupQuery) {
  const { value, kind } = query;
  if (kind === 'text') return [plainNumber(value)];
  const padded = value.padStart(14, '0');
  const keys = [8, 12, 13, 14].map((size) => padded.slice(-size)).filter((key) => key.padStart(14, '0') === padded);
  if (kind === 'isbn' && value.startsWith('978')) {
    const body = value.slice(3, 12);
    keys.push((body + isbnCheck(body)).toLowerCase());
  }
  return keys;
}

const privateInput = /(?:@|:\/\/|www\.|[/\\]{2}|(?:\d{1,3}\.){3}\d{1,3}|\b(?:s\/?n|serial|service\s*tag|password|asset\s*(?:tag|id)|imei|mac\s*(?:address|addr)|ssid)\b|\b(?:[\da-f]{2}[:-]){5}[\da-f]{2}\b|\b(?:[\da-f]{4}\.){2}[\da-f]{4}\b|\b(?=[\da-f]*[a-f])[\da-f]{12}\b)/i;
const privateMessage = 'Use a product barcode or a few product words, not a number of one unit.';

const wordsOf = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ');

/** A place can be called Kitchen or Cables, so one word of a longer question is not taken for its name. */
async function placeIn(db: Queries, text: string) {
  const asked = wordsOf(text);
  const places = await db.all<{ name: string }>(
    `SELECT DISTINCT name FROM things WHERE type IN ('location', 'bin')
     AND (COALESCE(tier, 0) = 0 OR name <> 'Level ' || tier) AND (slot IS NULL OR name <> slot)`,
  );
  return places.find(({ name }) => {
    const words = wordsOf(name);
    return words && (words === asked || (words.includes(' ') && ` ${asked} `.includes(` ${words} `)));
  });
}

async function isPrivate(db: Queries, text: string) {
  const key = plainNumber(text);
  if (privateInput.test(text) || readSerialIn(text) || text.split(/\s+/).some((part) => readSerialIn(part) || readCode(part))) return true;
  return !!await db.first(
    `SELECT 1 FROM (
       SELECT serial_number AS value FROM things WHERE serial_number <> '' AND lower(serial_number) <> 'unknown'
       UNION ALL SELECT asset_tag FROM things WHERE asset_tag <> ''
       UNION ALL SELECT plain FROM identifiers
       UNION ALL SELECT id FROM things
       UNION ALL SELECT substr(id, 1, 6) FROM things
     ) private_values
     WHERE lower(value) IN (?, ?, ?) OR (length(value) >= 5 AND
       strpos(?, replace(replace(replace(lower(value), '-', ''), ':', ''), ' ', '')) > 0)
     LIMIT 1`, text.toLowerCase(), ...unitKeys(text), key,
  );
}

async function savedBarcode(db: Queries, query: LookupQuery): Promise<LookupResult | null> {
  const keys = localKeys(query);
  const choices = keys.map(() => '?').join(', ');
  const products = await selectProducts(db, `p.id IN (SELECT product FROM part_numbers WHERE plain IN (${choices}))`, ...keys);
  const stock = await db.all<{ name: string; food: number; barcode: string; one_off_kind: string | null }>(
    `SELECT DISTINCT name, food, barcode, one_off_kind FROM (
       SELECT name, food, barcode, one_off_kind FROM things WHERE type = 'consumable' AND removed_at IS NULL
       UNION ALL
       SELECT t.name, t.food, v.value, t.one_off_kind FROM things t JOIN thing_attributes v ON v.thing_id = t.id
         JOIN attributes a ON a.id = v.attribute_id
       WHERE t.one_off_kind IS NOT NULL AND t.removed_at IS NULL AND a.name_key = 'barcode'
     ) known WHERE replace(replace(lower(barcode), '-', ''), ' ', '') IN (${choices})
     ORDER BY name, food, barcode, one_off_kind`, ...keys,
  );
  if (!products.length && !stock.length) return null;
  const facts: LookupFact[] = [];
  for (const product of products) {
    facts.push({ field: 'kind', value: 'asset' }, { field: 'name', value: product.name });
    if (product.vendor) facts.push({ field: 'vendor', value: product.vendor });
    if (product.model) facts.push({ field: 'model', value: product.model });
    for (const value of product.partNumbers) facts.push({ field: 'partNumber', value });
  }
  for (const { name, food, barcode, one_off_kind: kind } of stock) {
    facts.push({ field: 'name', value: name }, { field: 'kind', value: kind ? 'one-off' : food ? 'food' : 'consumable' }, { field: 'barcode', value: barcode });
    if (kind) facts.push({ field: 'oneOffKind', value: kind });
  }
  const unique = new Map(facts.map((fact) => [JSON.stringify(fact), { ...fact, sources: ['Inventory'] }]));
  return { products, offers: [...unique.values()], sources: [{ name: 'Inventory', status: 'found' }], refine: false };
}

export async function readLookup(db: Queries, { query: text, scanned }: z.output<typeof lookupInput>) {
  if (containsPairing(text) || await privatePairing(db, [text])) throw fail(400, privateMessage);
  const code = productCode(text);
  const query = code ?? { kind: 'text' as const, value: text };
  if (scanned || code) {
    const local = await savedBarcode(db, query);
    if (local) return { local };
  }
  if (!code && (scanned || /^[\d\s-]+X?$/i.test(text) || /^isbn[: -]/i.test(text))) {
    throw fail(400, 'Check the product barcode or ISBN, or type a few product words.');
  }
  if (await isPrivate(db, text)) throw fail(400, privateMessage);
  const place = !code && await placeIn(db, text);
  if (place) throw fail(400, `“${place.name}” is one of your places, and those are never sent. Use other product words.`);
  return { query };
}
