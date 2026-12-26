import { productName, productTitle } from './products.js';
import type { Product, ThingType } from './types.js';

export const MAX_NAME = 200;

type Named = Pick<Product, 'vendor' | 'name' | 'model'>;

interface Unnamed {
  type: ThingType;
  code: string;
  product: Named | null;
}

const shorten = (name: string) => name.slice(0, MAX_NAME).trim();

/** What an asset of this type is called when nobody gave it a name. */
export const nameFromType = (product: Named) => shorten(productTitle(product));

/** What a thing is called when nobody gave it a name. */
export const defaultName = ({ type, code, product }: Unnamed) =>
  type === 'asset' && product ? nameFromType(product) : `${type[0]!.toUpperCase()}${type.slice(1)} ${code}`;

/** The names that only say what the type says: the default, the one before that, and what the forms once filled in. */
export const namesFromType = (product: Named) => [...new Set([nameFromType(product), shorten(productName(product)), product.name])];

/** Nobody typed this name, so it follows the type. */
export const isDefaultName = ({ name, ...thing }: Unnamed & { name: string }) =>
  name === defaultName(thing) || (thing.type === 'asset' && thing.product !== null && namesFromType(thing.product).includes(name));
