import { isSame, readAddressed } from './codes.js';
import { LISTS, type List } from './types.js';

export type ListName = List | 'history' | 'loans';

export type View =
  | { name: 'home' }
  | { name: 'search'; query: string; opened: string | null }
  | { name: 'list'; list: ListName; opened: string | null }
  | { name: 'place'; place: string | null; opened: string | null }
  | { name: 'queue'; opened: string | null }
  | { name: 'types'; vendor: string | null | undefined; opened: string | null }
  | { name: 'work'; place: string | null }
  | { name: 'page' };

export const isPlaceCode = (code: string) => /^(loc|bin)-/i.test(code);
const segments = (url: URL) => url.pathname.split('/').filter(Boolean);
const listNamed = (name: string | null): ListName | undefined =>
  name === 'history' || name === 'loans' ? name : LISTS.find((list) => list === name);

/** Empty for the types without a vendor, null for all types, and undefined where the address does not say. */
export const vendorOf = (url: URL): string | null | undefined =>
  url.searchParams.get('vendor') ?? (url.searchParams.get('list') === 'all' ? null : undefined);

/** What a wide screen shows for an address. The query says which list an opened thing came from. */
export function viewOf(url: URL): View {
  const [first = '', second = '', third = ''] = segments(url);
  const query = url.searchParams.get('q')?.trim() ?? '';
  const opened = readAddressed(first);
  if (opened) {
    const list = listNamed(url.searchParams.get('list'));
    if (query) return { name: 'search', query, opened };
    if (list) return { name: 'list', list, opened };
    const place = readAddressed(url.searchParams.get('in') ?? '');
    return { name: 'place', place: place ?? (isPlaceCode(opened) ? opened : null), opened };
  }

  const target = readAddressed(second);
  switch (first) {
    case '':
      return query ? { name: 'search', query, opened: null } : { name: 'home' };
    case 'places':
      return { name: 'place', place: null, opened: null };
    case 'loans':
    case 'history':
      return { name: 'list', list: first, opened: null };
    case 'list': {
      const list = listNamed(second);
      return list ? { name: 'list', list, opened: null } : { name: 'page' };
    }
    case 'count':
      return { name: 'queue', opened: target };
    case 'types':
      return { name: 'types', vendor: vendorOf(url), opened: second || null };
    case 'stow':
      return { name: 'work', place: target };
    case 'orders':
      if (third !== 'receive') return { name: 'page' };
      return { name: 'work', place: readAddressed(url.searchParams.get('in') ?? '') };
    case 'scan':
    case 'move':
    case 'new':
      return { name: 'work', place: null };
  }
  return { name: 'page' };
}

/** The place that is open, or that the open thing was found in. Something new starts there. */
export function placeAt(url: URL): string | null {
  const view = viewOf(url);
  if ('opened' in view && view.opened && isPlaceCode(view.opened)) return view.opened;
  return view.name === 'place' || view.name === 'work' ? view.place : null;
}

/** What to mark on the shelf that is open. */
export const markedAt = (url: URL): string | undefined => readAddressed(url.searchParams.get('at') ?? '') ?? undefined;

/** True when a wide screen shows only lists for this address, and no page of its own. */
export const isListOnly = (view: View) => view.name === 'home' || ('opened' in view && view.opened === null);

/** True when a page has a list or tree next to it where two panes fit. */
export const hasListBeside = (view: View) =>
  ('opened' in view && view.opened !== null) || (view.name === 'types' && view.vendor !== undefined);

/** True where a scan cannot be meant for the page, because it has no form and no code field. Types are found by their numbers. */
export const isBrowsing = (url: URL) =>
  (isListOnly(viewOf(url)) && !['queue', 'types'].includes(viewOf(url).name)) ||
  (readAddressed(segments(url)[0] ?? '') !== null && segments(url).length === 1);

export const listAddress = (list: ListName) => (list === 'history' || list === 'loans' ? `/${list}` : `/list/${list}`);
/** What is typed into the filter of a page stays in its address, so that Back shows the same rows again. */
export const filterAddress = (page: string, filter: string) => (filter ? `${page}?filter=${encodeURIComponent(filter)}` : page);
export const filterOf = (url: URL) => url.searchParams.get('filter') ?? '';
/** The types of a vendor, or all of them for null. */
export const vendorAddress = (vendor: string | null) => (vendor === null ? '/types?list=all' : `/types?vendor=${encodeURIComponent(vendor)}`);
/** A type next to the list it is opened from. Next to the types of its own vendor, that goes without saying. */
export const typeAddress = (id: number, from: { vendor: string | null; filter: string }) =>
  from.filter ? filterAddress(`/types/${id}`, from.filter) : `/types/${id}${from.vendor === null ? '?list=all' : ''}`;
export const searchAddress = (query: string) => (query.trim() ? `/?q=${encodeURIComponent(query.trim())}` : '/');

/** Opens a place with its own contents next to it. */
export const placeAddress = (code: string) => (isPlaceCode(code) ? `/${code}` : `/${code}?in=${code}`);

const OPENED_PAGE = /^\/([a-z]+-[a-z\d]+|types\/\d+)(\/edit)?$/i;

/** Going to the edit page of a thing or a type and back keeps the list it was opened from. */
export function keepList(from: URL, to: string): string {
  const target = new URL(to, from);
  const [, here, editing] = OPENED_PAGE.exec(from.pathname) ?? [];
  const [, there, editsNext] = OPENED_PAGE.exec(target.pathname) ?? [];
  const isSameThing = isSame(here, there) && editing !== editsNext;
  return isSameThing && !target.search ? target.pathname + from.search : to;
}
