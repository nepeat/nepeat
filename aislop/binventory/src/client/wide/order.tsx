import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useMemo, useState } from 'preact/hooks';
import { lowerBound } from '../../shared/amount.js';
import { loanLabel } from '../../shared/loans.js';
import { otherNumbers, productName } from '../../shared/products.js';
import { byName } from '../../shared/tree.js';
import { isGone, isPlaceType, isUsedUp, type CountedProduct, type List, type Thing } from '../../shared/types.js';
import { forAccount } from '../account-storage.js';
import { STATE_NAMES } from '../format.js';
import { useWide } from './use-wide.js';

type ListOrder = 'search' | 'inside' | List;
type Value = string | number;
/** The columns that a table can be sorted by, and what a row has in each. */
interface Table<T, C extends string> {
  columns: readonly C[];
  value: (row: T, by: C) => Value;
  /** Keeps every row in its place while what it is sorted by changes, because that happens with buttons in the rows. */
  isHeld?: boolean;
}
type Heading<C extends string> = (name: C) => ComponentChildren;
interface Order<C extends string> {
  by: C;
  descending: boolean;
}

const THING_COLUMNS = ['Name', 'Serial', 'Asset tag', 'Where', 'Qty', 'Status', 'Last seen'] as const;
const TYPE_COLUMNS = ['Name', 'Model', 'Part numbers', 'Qty'] as const;
type ThingColumn = (typeof THING_COLUMNS)[number];
type TypeColumn = (typeof TYPE_COLUMNS)[number];
export type ThingHeading = Heading<ThingColumn>;

const THINGS: Table<Thing, ThingColumn> = { columns: THING_COLUMNS, value: valueOfThing, isHeld: true };
const TYPES: Table<CountedProduct, TypeColumn> = { columns: TYPE_COLUMNS, value: valueOfType };

const key = (list: string) => forAccount(`order:${list}`);

function read<C extends string>(list: string, columns: readonly C[]): Order<C> | null {
  try {
    const order = JSON.parse(localStorage.getItem(key(list)) ?? 'null') as Order<C> | null;
    if (order && columns.includes(order.by)) return order;
  } catch {
    return null;
  }
  return null;
}

function valueOfThing(thing: Thing, by: ThingColumn): Value {
  switch (by) {
    case 'Name': return thing.name;
    case 'Serial': return thing.serialNumber;
    case 'Asset tag': return thing.assetTag;
    case 'Where': return thing.loan ? loanLabel(thing.loan) : thing.path.map(({ name }) => name).join(' › ');
    case 'Qty':
      if (isPlaceType(thing.type)) return thing.contentCount || '';
      if (thing.type === 'asset') return 1;
      return (thing.estimate ? lowerBound(thing.estimate) : thing.quantity) ?? (thing.level === 'out' ? 0 : thing.level === 'low' ? 1 : Infinity);
    case 'Status':
      if (thing.loan) return 'Lent';
      if (isUsedUp(thing)) return '';
      if (thing.sighting !== 'seen') return thing.sighting;
      return isPlaceType(thing.type) ? '' : STATE_NAMES[thing.state];
    case 'Last seen': return thing.lastSeenAt;
  }
}

function valueOfType(type: CountedProduct, by: TypeColumn): Value {
  switch (by) {
    case 'Name': return productName(type);
    case 'Model': return type.model;
    case 'Part numbers': return otherNumbers(type).join(', ');
    case 'Qty': return type.things;
  }
}

type Row = { id: string | number };

/** `held` has what each row was sorted by before, by ID, and takes what is new. */
function ordered<T extends Row, C extends string>(rows: T[], order: Order<C> | null, { value }: Table<T, C>, held = new Map<T['id'], Value>()) {
  if (!order) return rows;
  const keys = rows.map((row) => {
    const sort = held.get(row.id) ?? value(row, order.by);
    held.set(row.id, sort);
    return { row, sort };
  });
  return keys.sort(({ sort: a }, { sort: b }) => {
    if (a === b) return 0;
    if (a === '' || b === '') return a === '' ? 1 : -1;
    const compared = typeof a === 'number' && typeof b === 'number' ? a - b : byName.compare(String(a), String(b));
    return order.descending ? -compared : compared;
  }).map(({ row }) => row);
}

/** The best match comes first in the answer. The order of the list only decides between things that are called the same. */
export function bestMatch(matches: Thing[]): Thing | undefined {
  const isAsGood = ({ name, state }: Thing) =>
    name.toLowerCase() === matches[0]!.name.toLowerCase() && isGone(state) === isGone(matches[0]!.state);
  return ordered(matches.filter(isAsGood), read('search', THING_COLUMNS), THINGS)[0];
}

export const useRowOrder = (list: ListOrder, things: Thing[] | undefined) => useOrder(list, THINGS, things);
export const useTypeOrder = (types: CountedProduct[]) => useOrder('types', TYPES, types);

function useOrder<T extends Row, C extends string, R extends T[] | undefined>(list: string, table: Table<T, C>, rows: R) {
  const wide = useWide();
  const [order, setOrder] = useState(() => wide ? read(list, table.columns) : null);
  // Take, Stow and other devices change what a list is sorted by, and a row must not move away under the pointer.
  const held = useMemo(() => table.isHeld ? new Map() : undefined, [order]);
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
  const heading: Heading<C> = (name) => {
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
  return { heading, rows: wide && rows && isShown ? ordered(rows, order, table, held) as R : rows };
}
