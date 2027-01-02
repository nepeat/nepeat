import { filterAddress, filterOf, typeAddress, vendorAddress } from '../../shared/addresses.js';
import { nameFromType } from '../../shared/names.js';
import { productName } from '../../shared/products.js';
import type { ProductDetail } from '../../shared/types.js';
import { api } from '../api.js';
import { ask } from '../dialog.js';
import { FilterField } from '../filter-field.js';
import { useAction, useDraft, useRepeatedSave } from '../hooks.js';
import { TypeManuals } from '../manuals.js';
import { usePaged } from '../pages.js';
import { queries, useOnce, useServer } from '../server.js';
import { FileList } from '../pictures.js';
import type { NewProduct } from '../product-fields.js';
import { currentVisit, navigate } from '../router.js';
import { ChooseScan, RemoveScan, useScanChoice } from '../scan3d/adding.js';
import { ScanTile } from '../scan3d/viewer.js';
import { Share } from '../share.js';
import { TypeForm } from '../type-form.js';
import { countTypes, newTypeAddress, NoTypes, openVendor, typesOf, TypeRows, useTypes, Vendors, vendorTitle } from '../type-list.js';
import { Facts, PendingPage, Problem, Section, ThingList, useTitle } from '../ui.js';
import { useLayout } from '../wide/use-wide.js';
import { numberFacts } from './thing.js';
import { useSubjectHistory } from './history.js';
import { ForWriters } from '../rights.js';

/** The vendors, then the types of one. On the desktop both are in panes. */
export function TypesPage({ url, vendor }: { url: URL; vendor: string | null | undefined }) {
  const filter = filterOf(url);
  return vendor === undefined || filter ? <VendorsPage filter={filter} /> : <VendorPage key={vendor} vendor={vendor} />;
}

function VendorsPage({ filter }: { filter: string }) {
  useTitle('Types');
  const { types, error } = useTypes();
  const shown = types && typesOf(types, null, filter);
  return (
    <main class="lines">
      <header class="section-head">
        <h1>Types</h1>
        {(!!types?.length || filter) && (
          <FilterField
            label="Filter types"
            placeholder="Name, vendor or number"
            value={filter}
            onChange={(text) => navigate(filterAddress('/types', text), { replace: true })}
          />
        )}
      </header>
      <Problem text={error} />
      {!filter ? <Vendors types={types ?? []} /> : shown && shown.length > 0 && (
        <TypeRows types={shown} withVendor open={({ id }) => typeAddress(id, { vendor: null, filter })} />
      )}
      <NoTypes types={types} shown={shown} />
      <ForWriters><a class="button wide" href="/types/new">
        Add a type
      </a></ForWriters>
    </main>
  );
}

function VendorPage({ vendor: asked }: { vendor: string | null }) {
  const isBesideVendors = useLayout() === 'pair';
  const { types, error } = useTypes();
  const vendor = openVendor(types, asked);
  const title = vendorTitle(vendor);
  useTitle(title);
  const shown = types && typesOf(types, vendor, '');
  return (
    <main class={isBesideVendors ? undefined : 'lines'}>
      <header class="share-head">
        <h1>{title}</h1>
        {vendor && <Share title={title} path={vendorAddress(vendor)} />}
        {shown && <small>{countTypes(shown.length)}</small>}
      </header>
      <Problem text={error} />
      {shown && shown.length > 0 && (
        <TypeRows types={shown} withVendor={vendor === null} open={({ id }) => typeAddress(id, { vendor, filter: '' })} />
      )}
      <NoTypes types={types} shown={shown} />
      <ForWriters><a class="button wide" href={newTypeAddress(vendor)}>
        Add a type
      </a></ForWriters>
    </main>
  );
}

export function TypePage({ id }: { id: number }) {
  const { choose, dialog } = useScanChoice(id);
  const { data: type, error } = useServer(queries.type(id));
  const history = useSubjectHistory(`products/${id}`);
  const { rows: things, total, more, error: thingsError } = usePaged(`type:${id}`, queries.thingsOfType(id), false);
  useTitle(type ? productName(type) : 'Type');
  if (!type) return <PendingPage error={error} />;
  const { vendor, model, photo, scan, canAddScan } = type;
  const name = productName(type);
  return (
    <main>
      <header class="share-head">
        <h1>{name}</h1>
        <Share title={name} path={`/types/${type.id}`} />
        <ForWriters><a class="button" href={`/types/${id}/edit`}>
          Edit
        </a></ForWriters>
      </header>
      {(photo || scan) && (
        <div class="[&_.files]:grid-cols-[repeat(2,minmax(0,10rem))]">
          <FileList
            files={photo ? [{ ...photo, address: `/files/${photo.id}` }] : []}
            first={scan && (
              <ScanTile name={name} scan={scan}>
                <ForWriters><div class="flex flex-wrap gap-x-4">
                  {canAddScan && <ChooseScan choose={choose} name={name} scan={scan} />}
                  <RemoveScan product={id} scan={scan} />
                </div></ForWriters>
              </ScanTile>
            )}
          />
        </div>
      )}
      {canAddScan && !scan && <ForWriters><div class="buttons"><ChooseScan choose={choose} name={name} /></div></ForWriters>}
      {dialog}
      <Facts facts={[['Vendor', vendor && <a href={vendorAddress(vendor)}>{vendor}</a>], ['Model', model], ...numberFacts(type)]} />
      <TypeManuals product={type} />
      <Section title="In the inventory" action={total !== undefined && <small>{total}</small>}>
        <Problem text={thingsError} />
        {things && things.length > 0 && <ThingList things={things} showNumbers />}
        {things?.length === 0 && <p class="empty">Nothing here right now.</p>}
        {more}
      </Section>
      {history}
    </main>
  );
}

export function EditTypePage({ id, vendor = '' }: { id: number | null; vendor?: string | undefined }) {
  const { data, error } = useOnce(['type', id], async () => (id === null ? null : api.product(id)));
  useTitle(data ? `Edit ${data.name}` : 'Add a type');
  if (data === undefined) return <PendingPage error={error} />;
  return <EditType product={data} vendor={vendor} />;
}

const tidy = (text: string) => text.trim().replace(/\s+/g, ' ');

/** How many things will have another name once this is saved. The server decides in the same way. */
function describeRenaming(product: ProductDetail, draft: NewProduct, vendors: readonly string[]): string | null {
  const typed = tidy(draft.vendor);
  const vendor = vendors.find((known) => known.toLowerCase() === typed.toLowerCase()) ?? typed;
  const next = { vendor, name: tidy(draft.typeName), model: tidy(draft.model) };
  if (next.vendor === product.vendor && next.name === product.name && next.model === product.model) return null;
  const name = nameFromType(next);
  const things = (product.named ?? []).reduce((sum, each) => sum + (each.name === name ? 0 : each.things), 0);
  return things > 0 ? `Saving renames ${things} ${things === 1 ? 'thing' : 'things'} to “${name}”.` : null;
}

function EditType({ product, vendor }: { product: ProductDetail | null; vendor: string }) {
  const { busy, error, run } = useAction();
  const { data: vendors = [] } = useOnce(['vendors'], api.vendors);
  const [version] = useDraft('type version', product?.version);
  const removeType = useRepeatedSave('delete type');
  const remove = async () => {
    if (!product || !(await ask({ question: `Delete the type ${product.name}?`, yes: 'Delete' }))) return;
    void run(async () => {
      const visit = currentVisit();
      await removeType((key) => api.removeProduct(product.id, version, key));
      if (visit === currentVisit()) navigate('/types', { replace: true });
    });
  };

  return (
    <main>
      <h1>{product ? `Edit ${product.name}` : 'Add a type'}</h1>
      <TypeForm
        initial={{
          typeName: product?.name ?? '',
          vendor: product?.vendor ?? vendor,
          model: product?.model ?? '',
          partNumbers: product?.partNumbers.join('\n') ?? '',
        }}
        submit={product ? 'Save' : 'Add'}
        onSave={async (input, key) => {
          const visit = currentVisit();
          const { id } = await (product ? api.updateProduct(product.id, { ...input, version }, key) : api.addProduct(input, key));
          if (visit === currentVisit()) navigate(`/types/${id}`, { replace: true });
        }}
        {...(product && { note: (draft: NewProduct) => describeRenaming(product, draft, vendors) })}
        {...(!product && { onUse: ({ id }) => navigate(`/types/${id}`), action: 'Open' })}
      />
      {product && (
        <Section title="Delete">
          {product.things > 0 && <p>{product.things} in the inventory still have this type.</p>}
          <Problem text={error} />
          <button type="button" class="danger" disabled={busy || product.things > 0} onClick={remove}>
            Delete
          </button>
        </Section>
      )}
    </main>
  );
}
