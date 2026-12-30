import { field, type Card, type Field } from './reader-card.js';
import { checked, mod10, verdict } from './reader-numbers.js';

export const GS = '\x1d';

type Kind = 'text' | 'check' | 'date' | 'datetime' | 'count' | 'measure' | 'amount' | 'country-text';
interface Identifier { name: string; kind: Kind; /** Exact length, or else the most. */ size: number; fixed?: boolean; unit?: string }

const ids = new Map<string, Identifier>();
const add = (ai: string, name: string, size: number, kind: Kind = 'text', fixed = false, unit?: string) => ids.set(ai, { name, kind, size, fixed, unit });

add('00', 'SSCC', 18, 'check', true);
add('01', 'GTIN', 14, 'check', true);
add('02', 'GTIN of contents', 14, 'check', true);
add('10', 'Batch or lot', 20);
for (const [ai, name] of [['11', 'Production date'], ['12', 'Due date'], ['13', 'Packaging date'], ['15', 'Best before'], ['16', 'Sell by'], ['17', 'Expiry']]) add(ai!, name!, 6, 'date', true);
add('20', 'Variant', 2, 'text', true);
add('21', 'Serial number', 20);
add('22', 'Consumer variant', 20);
add('30', 'Count', 8, 'count');
add('37', 'Count of items', 8, 'count');
for (const [ai, name, size] of [
  ['235', 'Third party serial', 28], ['240', 'Additional product ID', 30], ['241', 'Customer part number', 30], ['242', 'Made-to-order variation', 6],
  ['243', 'Packaging component', 20], ['250', 'Secondary serial', 30], ['251', 'Source reference', 30], ['253', 'Document type ID', 30],
  ['254', 'GLN extension', 20], ['255', 'Coupon number', 25], ['400', 'Customer order', 30], ['401', 'Consignment', 30], ['403', 'Routing code', 30],
  ['420', 'Ship to postal code', 20], ['421', 'Ship to postal code with country', 12], ['7003', 'Expiry date and time', 10], ['8004', 'Individual asset ID', 30],
  ['8008', 'Production date and time', 12], ['8020', 'Payment slip reference', 25], ['8200', 'Product URL', 70],
] as const) add(ai, name, size);
ids.get('421')!.kind = 'country-text';
ids.get('7003')!.kind = 'datetime';
ids.get('8008')!.kind = 'datetime';
add('402', 'Shipment number', 17, 'check', true);
add('422', 'Country of origin', 3, 'text', true);
for (const [ai, name] of [['410', 'Ship to'], ['411', 'Bill to'], ['412', 'Purchased from'], ['413', 'Ship for'], ['414', 'Location'], ['415', 'Invoicing party'], ['416', 'Production location'], ['417', 'Party']]) add(ai!, `${name!} GLN`, 13, 'check', true);
add('8006', 'Item piece', 18, 'text', true);
add('8018', 'Service relation', 18, 'check', true);
for (let ai = 91; ai <= 99; ai++) add(String(ai), 'Company data', 90);
add('90', 'Mutually agreed data', 30);

const MEASURES: Record<string, [string, string]> = {
  310: ['Net weight', 'kg'], 311: ['Length', 'm'], 312: ['Width', 'm'], 313: ['Height', 'm'], 314: ['Area', 'm²'], 315: ['Net volume', 'l'], 316: ['Net volume', 'm³'],
  320: ['Net weight', 'lb'], 321: ['Length', 'in'], 322: ['Length', 'ft'], 323: ['Length', 'yd'], 330: ['Gross weight', 'kg'], 331: ['Logistic length', 'm'],
  335: ['Gross volume', 'l'], 340: ['Gross weight', 'lb'], 356: ['Net weight', 'troy oz'], 357: ['Net volume', 'oz'], 360: ['Net volume', 'qt'], 361: ['Net volume', 'gal'],
};

/** The identifier at the start of `text`; measures and prices carry the decimal places in their last digit. */
function identify(text: string): { ai: string; id: Identifier; places: number } | undefined {
  const measure = MEASURES[text.slice(0, 3)];
  if (measure && /^\d{4}/.test(text)) return { ai: text.slice(0, 4), id: { name: measure[0], unit: measure[1], kind: 'measure', size: 6, fixed: true }, places: Number(text[3]) };
  if (/^39[0-5]\d/.test(text)) {
    const price = text[2] === '2' || text[2] === '3';
    return { ai: text.slice(0, 4), id: { name: price ? 'Price' : text[2] === '4' || text[2] === '5' ? 'Coupon value' : 'Amount payable', kind: 'amount', size: 18 }, places: Number(text[3]) };
  }
  for (const length of [2, 3, 4]) {
    const id = ids.get(text.slice(0, length));
    if (id) return { ai: text.slice(0, length), id, places: 0 };
  }
}

/** YYMMDD; day 00 is the end of the month. The century is the one within 50 years of now. */
export function gs1Date(digits: string, now = new Date()): string | undefined {
  if (!/^\d{6}$/.test(digits)) return;
  const [yy, month, day] = [0, 2, 4].map(at => Number(digits.slice(at, at + 2))) as [number, number, number];
  const difference = yy - now.getFullYear() % 100;
  const century = Math.floor(now.getFullYear() / 100) + (difference > 50 ? -1 : difference < -49 ? 1 : 0);
  const year = century * 100 + yy;
  if (month < 1 || month > 12) return;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > last) return;
  return `${year}-${String(month).padStart(2, '0')}-${String(day || last).padStart(2, '0')}`;
}

const decimal = (digits: string, places: number) =>
  places ? `${Number(digits.slice(0, -places) || 0)}.${digits.slice(-places).padStart(places, '0')}` : String(Number(digits));

function fields(ai: string, id: Identifier, places: number, value: string): Field[] {
  const name = `(${ai}) ${id.name}`;
  const bad = [field(name, value, { bad: true })];
  if (!value || (id.fixed ? value.length !== id.size : value.length > id.size)) return bad;
  switch (id.kind) {
    case 'check': return /^\d+$/.test(value) ? [field(name, value), verdict(checked(value), mod10(value.slice(0, -1)))] : bad;
    case 'date': { const date = gs1Date(value); return date ? [field(name, date)] : bad; }
    case 'datetime': {
      const date = gs1Date(value.slice(0, 6));
      const time = value.slice(6).match(/\d\d/g)?.join(':');
      return date ? [field(name, time ? `${date} ${time}` : date)] : bad;
    }
    case 'count': return /^\d+$/.test(value) ? [field(name, String(Number(value)))] : bad;
    case 'measure': return /^\d+$/.test(value) ? [field(name, `${decimal(value, places)} ${id.unit}`)] : bad;
    case 'amount': {
      // 391n, 393n and 395n put an ISO 4217 currency number ahead of the amount.
      const coded = Number(ai[2]) % 2 === 1 && ai.slice(0, 3) !== '395';
      const digits = coded ? value.slice(3) : value;
      return /^\d+$/.test(digits) ? [field(name, decimal(digits, places) + (coded ? ` (currency ${value.slice(0, 3)})` : ''))] : bad;
    }
    case 'country-text': return value.length > 3 ? [field(name, `${value.slice(3)} (country ${value.slice(0, 3)})`)] : bad;
    default: return [field(name, value)];
  }
}

/** An element string with FNC1 as 0x1d, or the bracketed form printed under codes. Undefined when it is not one. */
export function elements(text: string): Field[] | undefined {
  const found: Field[] = [];
  if (/^\(\d{2,4}\)/.test(text)) {
    const parts = [...text.matchAll(/\((\d{2,4})\)((?:(?!\(\d{2,4}\)).)*)/g)];
    for (const [, ai, value] of parts) {
      const match = identify(ai!);
      if (!match || match.ai !== ai) return;
      found.push(...fields(ai, match.id, match.places, value!.replaceAll(GS, '')));
    }
    return found;
  }
  let at = 0;
  while (at < text.length) {
    if (text[at] === GS) { at++; continue; }
    const match = identify(text.slice(at));
    if (!match) return;
    at += match.ai.length;
    let end = text.indexOf(GS, at);
    if (end < 0) end = text.length;
    if (match.id.fixed) end = Math.min(end, at + match.id.size);
    found.push(...fields(match.ai, match.id, match.places, text.slice(at, end)));
    at = end;
  }
  return found.length ? found : undefined;
}

const LINK_KEYS = ['01', '00', '414', '417', '8004', '8006', '8018', '253', '255', '401', '402'];

/** Percent escapes undone, or the text as it is when they are broken. */
export function decoded(text: string): string {
  try { return decodeURIComponent(text); } catch { return text; }
}

/** A GS1 digital link: identifiers and values as parts of the path, more of them in the query. */
export function digitalLink(url: URL): Card | undefined {
  const parts = url.pathname.split('/').filter(Boolean).map(decoded);
  const start = parts.findIndex((part, index) => LINK_KEYS.includes(part) && (parts.length - index) % 2 === 0 && /^\d{6,}/.test(parts[index + 1] ?? ''));
  if (start < 0) return;
  const pairs: [string, string][] = [];
  for (let at = start; at < parts.length; at += 2) pairs.push([parts[at]!, parts[at + 1]!]);
  for (const [key, value] of url.searchParams) if (/^\d{2,4}$/.test(key)) pairs.push([key, value]);
  const found: Field[] = [];
  for (const [ai, value] of pairs) {
    const match = identify(ai);
    if (!match || match.ai !== ai) return;
    found.push(...fields(ai, match.id, match.places, ai === '01' && /^\d{8,13}$/.test(value) ? value.padStart(14, '0') : value));
  }
  return { title: 'GS1 digital link', fields: found };
}
