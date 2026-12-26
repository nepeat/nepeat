import { findProducts, knownVendor, withoutVendor, type ProductQuery } from '../shared/products.js';
import type { CountedProduct, Product } from '../shared/types.js';

const MOST_PRODUCTS = 40;
const MOST_VENDORS = 100;
const MOST_NUMBERS = 4;

/** The part of the inventory that Claude gets to see together with a photo or a receipt. */
export interface Catalog {
  vendors: string[];
  products: Product[];
}

/** Takes the types that are most likely to match, then the ones that are used most, as examples of how things are named. */
export function chooseCatalog(query: ProductQuery, products: readonly CountedProduct[], vendors: readonly string[]): Catalog {
  const likely = findProducts(query, products, MOST_PRODUCTS).map(({ product }) => product);
  const others = products.filter((product) => !likely.includes(product)).sort((a, b) => b.things - a.things || b.id - a.id);
  const chosen = [...likely, ...others].slice(0, MOST_PRODUCTS);
  const names = new Set([...chosen.map(({ vendor }) => vendor).filter(Boolean), ...vendors]);
  return { vendors: [...names].slice(0, MOST_VENDORS), products: chosen };
}

export const CATALOG_RULES = `You may also get a list of the products that are already in the inventory, and of its vendors.

- knownProduct is the number of the product in that list, only when it is exactly the same product. Another model number, size or capacity makes it a different product, even in the same series. Then, and when you are not sure, it is null.
- Write the vendor as in the list when it is the same company there, also when the item uses a longer or older name for it.
- Name a new product the way the list names similar ones, with the same kind of words in the same order. Never put the vendor in the name.`;

export function describeCatalog({ vendors, products }: Catalog): string {
  if (products.length === 0 && vendors.length === 0) return 'The inventory has no products yet.';
  const lines = products.map(({ vendor, name, model, partNumbers }, index) => {
    const numbers = partNumbers.slice(0, MOST_NUMBERS).join(', ');
    return `${index + 1}. ${[vendor, withoutVendor(name, vendor), model, numbers].map((text) => text || '-').join(' | ')}`;
  });
  return [
    `Vendors in the inventory: ${vendors.join(', ') || 'none'}`,
    ...(lines.length > 0 ? [`Products in the inventory, as vendor | name | model | part numbers:\n${lines.join('\n')}`] : []),
  ].join('\n\n');
}

/** Writes a new type like the others, whatever Claude made of the rules. */
export function likeOthers({ vendor, name }: { vendor: string; name: string }, vendors: readonly string[]) {
  const known = knownVendor(vendor, vendors);
  const rest = withoutVendor(withoutVendor(name, vendor), known);
  // "DeWalt cordless drill" becomes "Cordless drill", but "Apple iPhone" stays "iPhone".
  return { vendor: known, name: rest === name ? name : rest.replace(/^[a-z]+(?!\S)/, (word) => word[0]!.toUpperCase() + word.slice(1)) };
}
