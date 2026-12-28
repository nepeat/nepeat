import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useMemo, useState } from 'preact/hooks';
import { loanLabel } from '../../shared/loans.js';
import { isGone, isPlaceType, isUsedUp, type List, type Thing } from '../../shared/types.js';
import { forAccount } from '../account-storage.js';
import { STATE_NAMES } from '../format.js';
import { useWide } from './use-wide.js';

type ListOrder = 'search' | 'inside' | List;
const columns = ['Name', 'Serial', 'Asset tag', 'Where', 'Qty', 'Status', 'Last seen'] as const;
type Column = (typeof columns)[number];
export type Heading = (name: Column) => ComponentChildren;
interface Order {
  by: Column;
  descending: boolean;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const key = (list: ListOrder) => forAccount(`order:${list}`);

function read(list: ListOrder): Order | null {
  try {
    const order = JSON.parse(localStorage.getItem(key(list)) ?? 'null') as Order | null;
    if (order && columns.includes(order.by)) return order;
  } catch {
    return null;
  }
  return null;
}

function value(thing: Thing, by: Column) {
  switch (by) {
    case 'Name': return thing.name;
    case 'Serial': return thing.serialNumber;
    case 'Asset tag': return thing.assetTag;
    case 'Where': return thing.loan ? loanLabel(thing.loan) : thing.path.map(({ name }) => name).join(' › ');
    case 'Qty':
      if (isPlaceType(thing.type)) return thing.contentCount || '';
      if (thing.type === 'asset') return 1;
      return thing.quantity ?? (thing.level === 'out' ? 0 : thing.level === 'low' ? 1 : Infinity);
    case 'Status':
      if (thing.loan) return 'Lent';
      if (isUsedUp(thing)) return '';
      if (thing.sighting !== 'seen') return thing.sighting;
      return isPlaceType(thing.type) ? '' : STATE_NAMES[thing.state];
    case 'Last seen': return thing.lastSeenAt;
  }
}

/** `held` has what each thing was sorted by before, by ID, and takes what is new. */
function ordered(things: Thing[], order: Order | null, held = new Map<string, ReturnType<typeof value>>()) {
  if (!order) return things;
  const keys = things.map((thing) => {
    const sort = held.get(thing.id) ?? value(thing, order.by);
    held.set(thing.id, sort);
    return { thing, sort };
  });
  return keys.sort(({ sort: a }, { sort: b }) => {
    if (a === b) return 0;
    if (a === '' || b === '') return a === '' ? 1 : -1;
    const compared = typeof a === 'number' && typeof b === 'number' ? a - b : collator.compare(String(a), String(b));
    return order.descending ? -compared : compared;
  }).map(({ thing }) => thing);
}

/** The best match comes first in the answer. The order of the list only decides between things that are called the same. */
export function bestMatch(matches: Thing[]): Thing | undefined {
  const isAsGood = ({ name, state }: Thing) =>
    name.toLowerCase() === matches[0]!.name.toLowerCase() && isGone(state) === isGone(matches[0]!.state);
  return ordered(matches.filter(isAsGood), read('search'))[0];
}

export function useRowOrder(list: ListOrder, things: Thing[] | undefined) {
  const wide = useWide();
  const [order, setOrder] = useState(() => wide ? read(list) : null);
  // Take, Stow and other devices change what a list is sorted by, and a row must not move away under the pointer.
  const held = useMemo(() => new Map(), [order]);
  // A narrow list leaves columns out. Without its heading, nothing would say what the rows are sorted by.
  const [sorting, setSorting] = useState<HTMLButtonElement | null>(null);
  const [isShown, setShown] = useState(false);
  useLayoutEffect(() => {
    const look = () => setShown(!!sorting?.offsetWidth);
    look();
    if (!sorting) return;
    const observer = new ResizeObserver(look);
    observer.observe(sorting);
    return () => observer.disconnect();
  }, [sorting]);
  const heading: Heading = (name) => {
    const active = order?.by === name;
    const next = !active ? { by: name, descending: false } : !order.descending ? { by: name, descending: true } : null;
    const choose = () => {
      setOrder(next);
      try {
        if (next) localStorage.setItem(key(list), JSON.stringify(next));
        else localStorage.removeItem(key(list));
      } catch {
        return;
      }
    };
    const label = active ? `${name}, ${order.descending ? 'descending' : 'ascending'}` : `Sort by ${name}`;
    return (
      <button
        ref={active ? setSorting : undefined}
        type="button"
        aria-label={label}
        title={next ? `Sort by ${name}, ${next.descending ? 'descending' : 'ascending'}` : 'Restore original order'}
        onClick={choose}
      >
        {name}{active && <span aria-hidden="true">{order.descending ? ' ↓' : ' ↑'}</span>}
      </button>
    );
  };
  return { heading, rows: wide && things && isShown ? ordered(things, order, held) : things };
}
