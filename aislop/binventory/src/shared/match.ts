import { retailForms } from './amazon.js';
import { completeCode, isNamedBy, isPartOfCode, isPrintedCode, parsePartialCode, readId } from './codes.js';
import type { Thing } from './types.js';
import { isUnitNumberOf, plainNumber } from './units.js';

export const SEARCH_LIMIT = 60;

export const canSuggest = (text: string) => /^[\p{L}\s]+$/u.test(text) && /\p{L}{4}/u.test(text);

function oneEdit(a: string, b: string): boolean {
  if (a.length < 4 || b.length < 4 || Math.abs(a.length - b.length) > 1) return false;
  if (a.length > b.length) return oneEdit(b, a);
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length < b.length) return a.slice(i) === b.slice(i + 1);
  return a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

export function correction(words: string[], fields: string) {
  const text = fields.toLowerCase();
  const missing = words.filter((word) => !text.includes(word));
  if (missing.length !== 1) return;
  const change = text.match(/[\p{L}\p{N}]+/gu)?.find((word) => /^\p{L}+$/u.test(word) && oneEdit(missing[0]!, word));
  if (change) return words.map((word) => word === missing[0] ? change : word).join(' ');
}

export function closeNames<T>(rows: T[], query: string, names: (row: T) => string) {
  if (!canSuggest(query) || parsePartialCode(query)?.isCertain) return [];
  const words = query.trim().toLowerCase().split(/\s+/);
  return rows.flatMap((row) => {
    const closeMatch = correction(words, names(row));
    return closeMatch ? [{ ...row, closeMatch }] : [];
  });
}

function hasNumber(thing: Thing, text: string) {
  const wanted = text.trim().toLowerCase();
  const retail = retailForms(text.trim());
  if (retail.length && thing.product?.partNumbers.some((value) => retail.includes(plainNumber(value).toUpperCase()))) return true;
  return isUnitNumberOf(text, thing) || [thing.assetTag, thing.barcode].some((value) => value !== '' && value.toLowerCase() === wanted);
}

/** An ID without its prefix can also be the number that a maker gave to something, so that counts as much. */
export function namedInFull(text: string, things: readonly Thing[], host?: string): Thing[] {
  const code = completeCode(text, host);
  const byCode = things.filter((thing) => code !== null && isNamedBy(code, thing));
  if (byCode.length > 0) return byCode;
  const id = readId(text);
  return things.filter((thing) => (id !== null && isNamedBy(id, thing)) || hasNumber(thing, text));
}

interface Circumstances {
  scanned?: boolean;
  prefer?: ((thing: Thing) => boolean) | undefined;
  /** Where the app is, so that it knows its own addresses. */
  host?: string;
}

export function settle(
  text: string,
  things: readonly Thing[],
  { scanned, prefer, host }: Circumstances = {},
): Thing | null {
  const named = namedInFull(text, things, host);
  if (scanned && isPrintedCode(text) && things.some((thing) => !named.includes(thing) && hasNumber(thing, text))) return null;
  const candidates = prefer && named.length > 1 ? named.filter(prefer) : named;
  const only = candidates.length === 1 ? candidates[0]! : null;
  const code = completeCode(text, host);
  if (!only || scanned || (code !== null && isNamedBy(code, only))) return only;
  const part = parsePartialCode(text);
  return part && things.some((thing) => thing !== only && isPartOfCode(part, thing)) ? null : only;
}
