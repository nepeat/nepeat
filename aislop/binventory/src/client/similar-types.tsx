import type { ProductMatch } from '../shared/products.js';
import { productName, productNumbers } from '../shared/products.js';
import type { CountedProduct } from '../shared/types.js';
import { usePortion } from './pages.js';

const NAMES = { partNumber: 'part number', model: 'model' } as const;

interface SimilarProps {
  matches: ProductMatch<CountedProduct>[];
  onUse: (product: CountedProduct) => void;
  /** What the button of each type says. */
  action: string;
}

/** The types that are there already and look like what is typed. Going on without them adds a new one. */
export function SimilarTypes({ matches, onUse, action }: SimilarProps) {
  const [best] = matches;
  const { rows, more } = usePortion(matches, matches, 5);
  const isExact = best !== undefined && best.by !== 'name';
  return (
    <div>
      <p role="status" class={`mx-0 mt-4 mb-0 empty:mt-0 ${isExact ? 'font-semibold text-warn' : ''}`}>
        {best &&
          (best.by === 'name'
            ? 'Is it one of these types? If not, just go on.'
            : `You already have a type with the ${NAMES[best.by]} ${best.number}.`)}
      </p>
      {best && (
        <ul class={`rows mt-2 ${isExact ? 'border-2 border-warn' : ''}`}>
          {rows.map(({ product, by, number }) => {
            const numbers = productNumbers(product).join(', ');
            const hint = by === 'name' ? '' : `Same ${NAMES[by]} ${number}`;
            return (
              <li key={product.id}>
                <button
                  type="button"
                  class="row"
                  aria-label={[`${action} ${productName(product)}`, numbers, hint].filter(Boolean).join('. ')}
                  onClick={() => onUse(product)}
                >
                  <span class="row-main">
                    <span class="row-title">{productName(product)}</span>
                    {numbers && <small class="block wrap-anywhere">{numbers}</small>}
                    {hint && <span class="row-problem mt-1 block font-semibold text-warn">{hint}</span>}
                  </span>
                  <b>{action}</b>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {more}
    </div>
  );
}
