import { filterAddress } from '../../shared/addresses.js';
import { nameFromType } from '../../shared/names.js';
import { productName, productNumbers } from '../../shared/products.js';
import type { ProductDetail } from '../../shared/types.js';
import { api } from '../api.js';
import { ask } from '../dialog.js';
import { useAction, useDraft, useLive, useLoad } from '../hooks.js';
import { TypeManuals } from '../manuals.js';
import type { NewProduct } from '../product-fields.js';
import { navigate } from '../router.js';
import { TypeForm } from '../type-form.js';
import { PendingPage, Problem, Section, useTitle } from '../ui.js';

const plain = (text: string) => text.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export function TypesPage({ filter }: { filter: string }) {
  useTitle('Types');
  const { data, error } = useLive(api.products, []);
  const words = filter.split(/\s+/).map(plain).filter(Boolean);
  const shown = !words.length ? data : data?.filter(({ vendor, name, model, partNumbers }) => {
    const fields = [vendor, name, model, ...partNumbers].map(plain);
    return words.every((word) => fields.some((field) => field.includes(word)));
  });
  return (
    <main>
      <h1>Types</h1>
      <p>A type is a product with its vendor and part numbers. Assets can share it.</p>
      <div class="buttons">
        {!!data?.length && (
          <input
            class="type-filter"
            type="search"
            aria-label="Filter types"
            placeholder="Name, vendor or number"
            value={filter}
            spellcheck={false}
            onInput={(event) => navigate(filterAddress('/types', event.currentTarget.value), { replace: true })}
          />
        )}
        <a class="button" href="/types/new">
          Add a type
        </a>
      </div>
      <Problem text={error} />
      {shown && shown.length > 0 && (
        <ul class="lists">
          {shown.map((product) => (
            <li key={product.id}>
              <a href={`/types/${product.id}`}>
                <span>
                  {productName(product)}
                  <small> {productNumbers(product).join(', ')}</small>
                </span>
                <b>{product.things}</b>
              </a>
            </li>
          ))}
        </ul>
      )}
      {!!data?.length && !shown?.length && <p class="empty" role="status">No matching types.</p>}
      {data?.length === 0 && <p class="empty">No types yet. Adding an asset from a photo creates one too.</p>}
    </main>
  );
}

export function TypePage({ id }: { id: number | null }) {
  const { data, error } = useLoad(async () => (id === null ? null : api.product(id)), [id]);
  useTitle(data?.name ?? 'Add a type');
  if (data === undefined) return <PendingPage error={error} />;
  return <EditType product={data} />;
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

function EditType({ product }: { product: ProductDetail | null }) {
  const { busy, error, run } = useAction();
  const { data: vendors = [] } = useLoad(api.vendors, []);
  const [version] = useDraft('type version', product?.version);
  const remove = async () => {
    if (!product || !(await ask({ question: `Delete the type ${product.name}?`, yes: 'Delete' }))) return;
    void run(async () => {
      await api.removeProduct(product.id, version);
      navigate('/types', { replace: true });
    });
  };

  return (
    <main>
      <h1>{product ? `Edit ${product.name}` : 'Add a type'}</h1>
      {product && <TypeManuals product={product} />}
      <TypeForm
        initial={{
          typeName: product?.name ?? '',
          vendor: product?.vendor ?? '',
          model: product?.model ?? '',
          partNumbers: product?.partNumbers.join('\n') ?? '',
        }}
        submit={product ? 'Save' : 'Add'}
        onSave={async (input, key) => {
          await (product ? api.updateProduct(product.id, { ...input, version }) : api.addProduct(input, key));
          navigate('/types');
        }}
        {...(product && { note: (draft: NewProduct) => describeRenaming(product, draft, vendors) })}
        {...(!product && { onUse: ({ id }) => navigate(`/types/${id}`), action: 'Open' })}
      />
      {product && (
        <Section title="Delete">
          {product.things > 0 && <p>{product.things} in the inventory still have this type.</p>}
          <Problem text={error} />
          <button type="button" class="danger" disabled={busy || product.things > 0} onClick={remove}>
            Delete {product.name}
          </button>
        </Section>
      )}
    </main>
  );
}
