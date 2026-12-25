import { useState } from 'preact/hooks';
import type { CountedProduct } from '../../shared/types.js';
import { api } from '../api.js';
import { useAction, useLoad } from '../hooks.js';
import { useLabelPhotos, type Proposal } from '../label-photos.js';
import { addLine, linesOf, removeLine } from '../lines.js';
import { NewProductFields, type NewProduct } from '../product-fields.js';
import { navigate } from '../router.js';
import { Problem, Section, useTitle } from '../ui.js';

const FIELDS = ['name', 'vendor', 'model', 'partNumber'] as const;

function apply(draft: NewProduct, { field, value }: Proposal, isWanted: boolean): NewProduct {
  if (field === 'partNumber') {
    return { ...draft, partNumbers: (isWanted ? addLine : removeLine)(draft.partNumbers, value) };
  }
  const key = field === 'name' ? 'typeName' : field === 'vendor' || field === 'model' ? field : null;
  if (!key || (!isWanted && draft[key] !== value)) return draft;
  return { ...draft, [key]: isWanted ? value : '' };
}

export function TypesPage() {
  useTitle('Types');
  const { data, error } = useLoad(api.products, []);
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
          {data.map(({ id, vendor, name, model, partNumbers, things }) => (
            <li key={id}>
              <a href={`/types/${id}`}>
                <span>
                  {[vendor, name].filter(Boolean).join(' ')}
                  <small> {[model, ...partNumbers].filter(Boolean).join(', ')}</small>
                </span>
                <b>{things}</b>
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
  return <TypeForm product={data} />;
}

function TypeForm({ product }: { product: CountedProduct | null }) {
  const [draft, setDraft] = useState<NewProduct>({
    typeName: product?.name ?? '',
    vendor: product?.vendor ?? '',
    model: product?.model ?? '',
    partNumbers: product?.partNumbers.join('\n') ?? '',
  });
  const { busy, error, run } = useAction();
  const submit = product ? 'Save' : 'Add';
  const label = useLabelPhotos({
    fields: FIELDS,
    onDecide: (proposal, isWanted) => setDraft((before) => apply(before, proposal, isWanted)),
    submit,
  });
  const save = () =>
    run(async () => {
      const { typeName: name, vendor, model, partNumbers } = draft;
      const input = { name, vendor, model, partNumbers: linesOf(partNumbers) };
      await (product ? api.updateProduct(product.id, input) : api.addProduct(input));
      navigate('/types');
    });
  const remove = () => {
    if (!product || !confirm(`Delete the type ${product.name}?`)) return;
    void run(async () => {
      await api.removeProduct(product.id);
      navigate('/types', { replace: true });
    });
  };

  return (
    <main>
      <h1>{product ? `Edit ${product.name}` : 'Add a type'}</h1>
      <form
        class="form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {label.panel}
        <NewProductFields draft={draft} onChange={(change) => setDraft({ ...draft, ...change })} />
        <Problem text={error} />
        <div class="buttons sticky">
          <button type="submit" class="primary wide" disabled={busy || !draft.typeName.trim()}>
            {submit}
          </button>
        </div>
      </form>
      {product && (
        <Section title="Delete">
          {product.things > 0 && <p>{product.things} in the inventory still have this type.</p>}
          <button type="button" class="danger" disabled={busy || product.things > 0} onClick={remove}>
            Delete {product.name}
          </button>
        </Section>
      )}
    </main>
  );
}
