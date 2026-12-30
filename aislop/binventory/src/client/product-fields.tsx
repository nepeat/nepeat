import { useMemo } from 'preact/hooks';
import { clearAsin } from '../shared/amazon.js';
import type { ProductChoice } from '../shared/inputs.js';
import { describeProduct, findProducts, otherNumbers, withoutRegion } from '../shared/products.js';
import type { CountedProduct, Product } from '../shared/types.js';
import { plainNumber } from '../shared/units.js';
import { api } from './api.js';
import { useLoad } from './hooks.js';
import { linesOf } from './lines.js';
import { SimilarTypes } from './similar-types.js';
import { Field, Notice } from './ui.js';

export interface NewProduct {
  typeName: string;
  vendor: string;
  model: string;
  partNumbers: string;
}

interface FieldsProps {
  draft: NewProduct;
  onChange: (change: Partial<NewProduct>) => void;
}

interface NewFieldsProps extends FieldsProps {
  nameHint?: string;
  /** What it is called when the field for the product is empty. */
  name?: string | undefined;
  /** The types to look through for one that is there already. */
  products: readonly CountedProduct[];
  onUse: (product: CountedProduct) => void;
  action?: string;
}

/** The fields that describe a type, and the known types that look like it. */
export function NewProductFields({ draft, onChange, nameHint, name = '', products, onUse, action = 'Use' }: NewFieldsProps) {
  const { data: vendors } = useLoad(api.vendors, []);
  const { typeName, vendor, model, partNumbers } = draft;
  const matches = useMemo(
    () => findProducts({ name: typeName.trim() || name, vendor, model, partNumbers: linesOf(partNumbers) }, products),
    [typeName, name, vendor, model, partNumbers, products],
  );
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
      <SimilarTypes matches={matches} onUse={onUse} action={action} />
    </>
  );
}

const PartNumbers = ({ draft, onChange }: FieldsProps) => (
  <Field label="Part numbers" hint="UPC, ASIN or part number · one per line">
    <textarea
      rows={Math.max(1, linesOf(draft.partNumbers).length)}
      spellcheck={false}
      value={draft.partNumbers}
      onInput={(event) => onChange({ partNumbers: event.currentTarget.value })}
      onBlur={(event) => {
        const { value } = event.currentTarget;
        const partNumbers = value.split('\n').map((line) => clearAsin(line) ?? line).join('\n');
        if (partNumbers !== value) onChange({ partNumbers });
      }}
    />
  </Field>
);

type Draft = NewProduct & { product: Product | null; name?: string };

/** The type that the form names or describes. A new one without a name takes the best that is known about it. */
export function typeOf({ product, typeName, vendor, model, partNumbers, name = '' }: Draft) {
  if (product) return product;
  const numbers = linesOf(partNumbers);
  if (![typeName, vendor, model].some((text) => text.trim()) && numbers.length === 0) return null;
  const named = [typeName, name, withoutRegion(model), ...numbers, vendor].map((text) => text.trim()).find(Boolean)!;
  return { vendor: vendor.trim(), name: named, model, partNumbers: numbers };
}

/** That type, as it is saved together with the thing. */
export function typeToSave(draft: Draft): ProductChoice | null {
  const type = typeOf(draft);
  if (!type) return null;
  return 'id' in type ? { id: type.id, partNumbers: linesOf(draft.partNumbers) } : { ...type, another: true };
}

/** Leaves out what was typed only to find the type, such as the first half of its part number. */
const withoutStartsOf = ({ model, partNumbers }: Product, typed: string) =>
  linesOf(typed)
    .filter((line) => ![model, ...partNumbers].some((number) => plainNumber(number).startsWith(plainNumber(line))))
    .join('\n');

const NONE: CountedProduct[] = [];

export function useKnownTypes(enabled = true) {
  const { data: products = NONE, error, reload } = useLoad(async () => (enabled ? api.products() : NONE), [enabled]);
  const problem = error && (
    <Notice tone="bad">
      <p>Could not check existing types. {error}</p>
      <button type="button" onClick={reload}>Try again</button>
    </Notice>
  );
  return { products, problem };
}

/** Chooses the type of an asset, or describes a new one. */
export function ProductFields({ draft, onChange }: { draft: Draft; onChange: (change: Partial<Draft>) => void }) {
  const { products, problem } = useKnownTypes();
  const { product, name } = draft;
  const known = product && !products.some(({ id }) => id === product.id) ? [product, ...products] : products;
  const choose = (chosen: Product) => onChange({ product: chosen, partNumbers: withoutStartsOf(chosen, draft.partNumbers) });
  return (
    <fieldset class="mx-0 mt-5 mb-0 border-0 p-0 wrap-anywhere">
      <legend class="mb-1 p-0 font-semibold">Type</legend>
      {problem}
      {known.length > 0 && (
        <select
          aria-label="Type"
          value={String(product?.id ?? '')}
          onChange={(event) => {
            const chosen = known.find(({ id }) => String(id) === event.currentTarget.value);
            if (chosen) choose(chosen);
            else onChange({ product: null });
          }}
        >
          <option value="">New type, or none</option>
          {known.map((each) => (
            <option key={each.id} value={String(each.id)}>
              {describeProduct(each)}
            </option>
          ))}
        </select>
      )}
      {product ? (
        <>
          <p>
            <small>
              {otherNumbers(product).length > 0 ? `Part numbers ${otherNumbers(product).join(', ')}. ` : ''}
              <a href={`/types/${product.id}/edit`}>Edit this type</a>
            </small>
          </p>
          {draft.partNumbers && <PartNumbers draft={draft} onChange={onChange} />}
        </>
      ) : (
        <NewProductFields
          draft={draft}
          onChange={onChange}
          nameHint="Leave empty if it is the same as above."
          name={name}
          products={products}
          onUse={choose}
        />
      )}
    </fieldset>
  );
}
