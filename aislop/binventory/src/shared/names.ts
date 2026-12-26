import { productName } from './products.js';
import type { Product, ThingType } from './types.js';

export const MAX_NAME = 200;

interface Unnamed {
  type: ThingType;
  code: string;
  product: Pick<Product, 'vendor' | 'name'> | null;
}

/** What a thing is called when nobody gave it a name. */
export const defaultName = ({ type, code, product }: Unnamed) =>
  type === 'asset' && product ? productName(product).slice(0, MAX_NAME).trim() : `${type[0]!.toUpperCase()}${type.slice(1)} ${code}`;
