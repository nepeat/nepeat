import { completeCode, isPartOfCode, parsePartialCode } from './codes.js';
import type { Thing } from './types.js';
import { isUnitNumberOf } from './units.js';

export const SEARCH_LIMIT = 60;

export function namedInFull(text: string, things: readonly Thing[]): Thing[] {
  const code = completeCode(text);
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
}

export function settle(text: string, things: readonly Thing[], { scanned, prefer }: Circumstances = {}): Thing | null {
  const named = namedInFull(text, things);
  const only = (prefer && named.find(prefer)) ?? (named.length === 1 ? named[0]! : null);
  if (!only || scanned || only.code === completeCode(text)) return only;
  const part = parsePartialCode(text);
  return part && things.some((thing) => thing !== only && isPartOfCode(part, thing.code)) ? null : only;
}
