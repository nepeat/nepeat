import { useMemo } from 'preact/hooks';
import { vendorAddress } from '../shared/addresses.js';
import { filterTypes, otherNumbers, productName, sortTypes, vendorsOf, withoutVendor } from '../shared/products.js';
import { closeNames } from '../shared/match.js';
import type { CountedProduct } from '../shared/types.js';
import { queries, useServer } from './server.js';
import { Icon } from './icons.js';
import { closeHeading } from './ui.js';
import { useTypeOrder } from './wide/order.js';
import { useWide } from './wide/use-wide.js';
import { mayWrite } from './rights.js';

/** All types, by the names that are shown. Some repeat their vendor in what is stored. */
export function useTypes() {
  const { data, error } = useServer(queries.types);
  const types = useMemo(() => data && sortTypes(data), [data]);
  return { types, error };
}

/** The types of one vendor, or of all for null. A filter looks through all of them. */
export function typesOf(types: CountedProduct[], vendor: string | null, filter: string): CountedProduct[] {
  if (filter) {
    const found = filterTypes(types, filter);
    return found.length ? found : closeNames(types, filter, productName);
  }
  return vendor === null ? types : types.filter((type) => type.vendor === vendor);
}

/** The vendor that an address names, or all of them if it has no types any more. */
export const openVendor = (types: CountedProduct[] | undefined, vendor: string | null) =>
  types?.length && vendor !== null && !types.some((type) => type.vendor === vendor) ? null : vendor;

export const vendorTitle = (vendor: string | null) => (vendor === null ? 'All types' : vendor || 'No vendor');
export const countTypes = (count: number) => `${count} ${count === 1 ? 'type' : 'types'}`;
/** What is typed for a new type starts with the vendor that is open. */
export const newTypeAddress = (vendor: string | null) => (vendor ? `/types/new?vendor=${encodeURIComponent(vendor)}` : '/types/new');

interface VendorsProps {
  types: CountedProduct[];
  /** The vendor that is open, null for all of them. */
  current?: string | null | undefined;
}

/** The vendors with how many types there are of each, in the lines of the tree of places. */
export function Vendors({ types, current }: VendorsProps) {
  const isKeyed = useWide();
  if (types.length === 0) return null;
  const all = { vendor: null, count: types.length };
  return (
    <ul class="tree vendors">
      {[all, ...vendorsOf(types)].map(({ vendor, count }) => {
        const name = vendor === null ? 'All' : vendorTitle(vendor);
        const isCurrent = vendor === current;
        return (
          <li key={vendor === null ? 'all' : `vendor:${vendor}`}>
            <div class="branch">
              <a class="flex items-center gap-4" href={vendorAddress(vendor)} tabIndex={isKeyed ? (isCurrent ? 0 : -1) : undefined} aria-current={isCurrent ? 'true' : undefined}>
                <span class="row-title min-w-0 flex-1" title={name}>{name}</span>
                <small>{count}</small>
              </a>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** What stands there instead of the rows. */
export function NoTypes({ types, shown }: { types: CountedProduct[] | undefined; shown: CountedProduct[] | undefined }) {
  if (types?.length === 0) return <p class="empty">No types yet.{mayWrite() && ' Adding an asset from a photo creates one too.'}</p>;
  return shown?.length === 0 ? <p class="empty" role="status">No matching types.</p> : null;
}

interface TypeRowsProps {
  types: CountedProduct[];
  /** Next to the types of others, a type is called by its vendor too. */
  withVendor: boolean;
  open: (type: CountedProduct) => string;
  /** The ID of the open type, from the address. */
  opened?: string | null | undefined;
}

export function TypeRows({ types, withVendor, open, opened }: TypeRowsProps) {
  const isWide = useWide();
  const { heading, rows } = useTypeOrder(types);
  const isOpened = ({ id }: CountedProduct) => String(id) === opened;
  const tabStop = rows.find(isOpened) ?? rows[0];
  return (
    <ul class={isWide ? 'rows rows-dense rows-types' : 'rows rows-types'}>
      {isWide && (
        <li class="rows-head">
          <span class="row-title">{heading('Name')}</span>
          <span class="row-model">{heading('Model')}</span>
          <span class="row-parts">{heading('Part numbers')}</span>
          <span class="row-stock">{heading('Qty')}</span>
        </li>
      )}
      {rows.map((type, index) => {
        const name = withVendor ? productName(type) : withoutVendor(type.name, type.vendor);
        const numbers = otherNumbers(type).join(', ');
        const title = <span class="row-title" title={name}>{name}</span>;
        const more = (type.model || numbers) && (
          <>
            {type.model && <small class="row-model" title={type.model}>{type.model}</small>}
            {numbers && <small class="row-parts" title={numbers}>{numbers}</small>}
          </>
        );
        return [
          closeHeading(type.closeMatch, rows[index - 1]?.closeMatch),
          <li key={type.id}>
            <a
              class="row"
              href={open(type)}
              tabIndex={isWide ? (type === tabStop ? 0 : -1) : undefined}
              aria-current={isOpened(type) ? 'true' : undefined}
            >
              {isWide ? <>{title}{more}</> : <span class="row-main">{title}{more && <span class="row-meta">{more}</span>}</span>}
              <b class="row-stock">{type.things}</b>
              {!isWide && <Icon name="chevron" />}
            </a>
          </li>,
        ];
      })}
    </ul>
  );
}
