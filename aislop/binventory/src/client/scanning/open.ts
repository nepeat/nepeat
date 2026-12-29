import { searchLink } from '../router.js';
import { completeCode, isPartOfCode, parsePartialCode, readId } from '../../shared/codes.js';
import { canSuggest, settle } from '../../shared/match.js';
import type { Thing } from '../../shared/types.js';
import { multipleHomes } from '../account-storage.js';
import { api } from '../api.js';
import { openHousehold } from '../app-controls.js';

interface Destination {
  address: string;
  /** The one thing that was meant, the best that was found, the things that share a code, or what a search finds. */
  shows: 'thing' | 'best' | 'choice' | 'search';
}

/** Opens the household of a label that is not from this one. */
export async function openLabel(wanted: string) {
  if (!multipleHomes) return false;
  const printed = completeCode(wanted, location.host);
  const code = printed ?? readId(wanted);
  if (!code || (await api.scan(wanted)).length || (!printed && (await api.search(wanted)).length)) return false;
  await openHousehold(`/${code}`);
  return true;
}

const first = (matches: Thing[]): Thing | undefined => matches[0];

/** Where a code or a text leads when nothing on the page waits for it. */
export async function destinationOf(wanted: string, { scanned = false, best = first } = {}): Promise<Destination> {
  const isComplete = completeCode(wanted, location.host) !== null || readId(wanted) !== null;
  const part = isComplete ? null : parsePartialCode(wanted, { scanned });
  const exact = part?.isCertain ? [] : await api.scan(wanted);
  const address = (path?: string) => searchLink(wanted.trim(), path, scanned && canSuggest(wanted));
  if (exact.length > 1) return { address: address(), shows: 'choice' };
  const matches = exact.length ? [] : await api.search(wanted, scanned);
  const only = part?.isCertain ? settle(wanted, matches, { scanned, host: location.host }) : exact[0];
  if (only) return { address: `/${only.code}`, shows: 'thing' };
  // A part of a code never opens anything by itself.
  const isPart = part && (part.isCertain || matches.some((thing) => isPartOfCode(part, thing)));
  const found = isPart ? undefined : best(matches.filter((thing) => !thing.closeMatch));
  return found ? { address: address(`/${found.code}`), shows: 'best' } : { address: address(), shows: 'search' };
}
