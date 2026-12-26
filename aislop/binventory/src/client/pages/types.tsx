import { productName, productNumbers } from '../../shared/products.js';
import type { CountedProduct } from '../../shared/types.js';
import { api } from '../api.js';
import { useAction, useDraft, useLive, useLoad } from '../hooks.js';
import { navigate } from '../router.js';
import { TypeForm } from '../type-form.js';
import { Problem, Section, useTitle } from '../ui.js';

export function TypesPage() {
  useTitle('Types');
  const { data, error } = useLive(api.products, []);
  return (
    <main>
      <h1>Types</h1>
      <p>A type is a product with its vendor and part numbers. Assets can share it.</p>
      <div class="buttons">
        <a class="button" href="/types/new">
          Add a type
        </a>
      </div>
      <Problem text={error} />
      {data && data.length > 0 && (
        <ul class="lists">
          {data.map((product) => (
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
      {data?.length === 0 && <p class="empty">No types yet. Adding an asset from a photo creates one too.</p>}
    </main>
  );
}

export function TypePage({ id }: { id: number | null }) {
  const { data, error } = useLoad(async () => (id === null ? null : api.product(id)), [id]);
  useTitle(data?.name ?? 'Add a type');
  if (data === undefined) return <main>{error && <Problem text={error} />}</main>;
  return <EditType product={data} />;
}

function EditType({ product }: { product: CountedProduct | null }) {
  const { busy, error, run } = useAction();
  const [version] = useDraft('type version', product?.version);
  const remove = () => {
    if (!product || !confirm(`Delete the type ${product.name}?`)) return;
    void run(async () => {
      await api.removeProduct(product.id, version);
      navigate('/types', { replace: true });
    });
  };

  return (
    <main>
      <h1>{product ? `Edit ${product.name}` : 'Add a type'}</h1>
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
