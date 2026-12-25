import type { Product } from '../shared/types.js';
import { api } from './api.js';
import { useLoad } from './hooks.js';
import { linesOf } from './lines.js';
import { Field } from './ui.js';

export interface NewProduct {
  typeName: string;
  vendor: string;
  model: string;
  partNumbers: string;
}

interface FieldsProps {
  draft: NewProduct;
  onChange: (change: Partial<NewProduct>) => void;
  nameHint?: string;
}

/** The fields that describe a type. */
export function NewProductFields({ draft, onChange, nameHint }: FieldsProps) {
  const { data: vendors } = useLoad(api.vendors, []);
  return (
    <>
      <Field label="Vendor">
        <input
          type="text"
          list="vendors"
          autocomplete="off"
          value={draft.vendor}
          onInput={(event) => onChange({ vendor: event.currentTarget.value })}
        />
      </Field>
      <datalist id="vendors">
        {vendors?.map((name) => <option key={name} value={name} />)}
      </datalist>
      <div class="pair">
        <Field label="Product" {...(nameHint && { hint: nameHint })}>
          <input
            type="text"
            autocomplete="off"
            value={draft.typeName}
            onInput={(event) => onChange({ typeName: event.currentTarget.value })}
          />
        </Field>
        <Field label="Model">
          <input
            type="text"
            autocomplete="off"
            spellcheck={false}
            value={draft.model}
            onInput={(event) => onChange({ model: event.currentTarget.value })}
          />
        </Field>
      </div>
      <PartNumbers draft={draft} onChange={onChange} />
    </>
  );
}

const PartNumbers = ({ draft, onChange }: FieldsProps) => (
  <Field label="Part numbers" hint="One per line. They are the same for every unit.">
    <textarea
      rows={Math.max(1, linesOf(draft.partNumbers).length)}
      spellcheck={false}
      value={draft.partNumbers}
      onInput={(event) => onChange({ partNumbers: event.currentTarget.value })}
    />
  </Field>
);

type Draft = NewProduct & { product: Product | null };

/** Chooses the type of an asset, or describes a new one. */
export function ProductFields({ draft, onChange }: { draft: Draft; onChange: (change: Partial<Draft>) => void }) {
  const { data: products = [] } = useLoad(api.products, []);
  const { product } = draft;
  const known = product && !products.some(({ id }) => id === product.id) ? [product, ...products] : products;
  return (
    <fieldset class="product">
      <legend>Type</legend>
      {known.length > 0 && (
        <select
          aria-label="Type"
          value={String(product?.id ?? '')}
          onChange={(event) => {
            const chosen = known.find(({ id }) => String(id) === event.currentTarget.value);
            onChange({ product: chosen ?? null });
          }}
        >
          <option value="">New type, or none</option>
          {known.map(({ id, vendor, name, model }) => (
            <option key={id} value={String(id)}>
              {[vendor, name, model && `(${model})`].filter(Boolean).join(' ')}
            </option>
          ))}
        </select>
      )}
      {product ? (
        <>
          <p>
            <small>
              {product.partNumbers.length > 0 ? `Part numbers ${product.partNumbers.join(', ')}. ` : ''}
              <a href={`/types/${product.id}`}>Edit this type</a>
            </small>
          </p>
          {draft.partNumbers && <PartNumbers draft={draft} onChange={onChange} />}
        </>
      ) : (
        <NewProductFields draft={draft} onChange={onChange} nameHint="Leave empty if it is the same as above." />
      )}
    </fieldset>
  );
}
