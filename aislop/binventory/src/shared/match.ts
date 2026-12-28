import { retailForms } from './amazon.js';
import { completeCode, isNamedBy, isPartOfCode, isPrintedCode, parsePartialCode, readId } from './codes.js';
import type { Thing } from './types.js';
import { isUnitNumberOf, plainNumber } from './units.js';

export const SEARCH_LIMIT = 60;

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
