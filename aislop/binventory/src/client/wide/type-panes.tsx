import { filterAddress, filterOf, typeAddress, vendorAddress } from '../../shared/addresses.js';
import { FilterField } from '../filter-field.js';
import { navigate } from '../router.js';
import { Share } from '../share.js';
import { countTypes, newTypeAddress, NoTypes, openVendor, typesOf, TypeRows, useTypes, Vendors, vendorTitle } from '../type-list.js';
import { Problem } from '../ui.js';
import { Pane } from './panes.js';
import { TreePane } from './tree.js';
import { useLayout } from './use-wide.js';
import { ForWriters } from '../rights.js';

interface TypePanesProps {
  url: URL;
  /** What the address says about the vendor. */
  vendor: string | null | undefined;
  opened: string | null;
}

/** The vendors, and the types of the one that is open. Where only one of them fits, it is what the page belongs to. */
export function TypePanes({ url, vendor: asked, opened }: TypePanesProps) {
  const isPair = useLayout() === 'pair';
  const { types, error } = useTypes();
  const filter = filterOf(url);
  const own = types?.find(({ id }) => String(id) === opened)?.vendor;
  const vendor = filter ? null : openVendor(types, asked !== undefined ? asked : (own ?? null));
  const isKnown = types !== undefined || asked !== undefined || !opened;
  const shown = types && typesOf(types, vendor, filter);
  const setFilter = (text: string) =>
    navigate(filterAddress(opened ? url.pathname : '/types', text), { replace: filter !== '' || (asked === undefined && !opened) });

  return (
    <>
      {!(isPair && opened) && (
        <TreePane
          name="Types"
          address="/types"
          current={types && vendor}
          action={<ForWriters><a class="button" href={newTypeAddress(vendor)}>Add a type</a></ForWriters>}
        >
          <Vendors types={types ?? []} current={vendor} />
        </TreePane>
      )}
      {!(isPair && !opened) && (
        <Pane
          title={isKnown ? vendorTitle(vendor) : 'Types'}
          name={vendor === null ? 'Types' : vendorTitle(vendor)}
          address={filter ? filterAddress('/types', filter) : vendorAddress(vendor)}
          share={vendor && <Share title={vendor} path={vendorAddress(vendor)} />}
          note={shown && countTypes(shown.length)}
          above={(!isPair || filter) && (!!types?.length || filter) && (
            <FilterField label="Filter types" placeholder="Name, vendor or number" value={filter} onChange={setFilter} />
          )}
          opened={opened}
          shows={shown}
        >
          <Problem text={error} />
          {shown && shown.length > 0 && (
            <TypeRows
              key={vendorAddress(vendor)}
              types={shown}
              withVendor={vendor === null}
              open={({ id }) => typeAddress(id, { vendor, filter })}
              opened={opened}
            />
          )}
          <NoTypes types={types} shown={shown} />
        </Pane>
      )}
    </>
  );
}
