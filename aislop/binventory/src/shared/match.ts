import { completeCode, isPartOfCode, parsePartialCode } from './codes.js';
import type { Thing } from './types.js';
import { isUnitNumberOf } from './units.js';

export const SEARCH_LIMIT = 60;

export function namedInFull(text: string, things: readonly Thing[], host?: string): Thing[] {
  const code = completeCode(text, host);
  const byCode = things.filter((thing) => thing.code === code);
  if (byCode.length > 0) return byCode;
  const wanted = text.trim().toLowerCase();
  return things.filter(
    (thing) =>
      isUnitNumberOf(text, thing) ||
      [thing.assetTag, thing.barcode].some((value) => value !== '' && value.toLowerCase() === wanted),
  );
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
  const candidates = prefer && named.length > 1 ? named.filter(prefer) : named;
  const only = candidates.length === 1 ? candidates[0]! : null;
  if (!only || scanned || only.code === completeCode(text, host)) return only;
  const part = parsePartialCode(text);
  return part && things.some((thing) => thing !== only && isPartOfCode(part, thing.code)) ? null : only;
}
