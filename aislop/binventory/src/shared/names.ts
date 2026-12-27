import { productName, productTitle } from './products.js';
import { isTier, type PathNode, type Product, type Thing, type ThingType } from './types.js';

export const MAX_NAME = 200;

type Named = Pick<Product, 'vendor' | 'name' | 'model'>;

interface Unnamed {
  type: ThingType;
  code: string;
  product: Named | null;
  tier?: number | null;
}

const shorten = (name: string) => name.slice(0, MAX_NAME).trim();

/** What an asset of this type is called when nobody gave it a name. */
export const nameFromType = (product: Named) => shorten(productTitle(product));

/** What a thing is called when nobody gave it a name. */
export function defaultName({ type, code, product, tier = null }: Unnamed): string {
  if (type === 'asset' && product) return nameFromType(product);
  if (isTier({ tier })) return `Level ${tier}`;
  const kind = tier === 0 ? 'shelf' : type;
  return `${kind[0]!.toUpperCase()}${kind.slice(1)} ${code}`;
}

/** A tier is called like those of every other shelf, so on its own it needs the name of its shelf too. */
export const fullName = ({ name, tier, path }: Pick<Thing, 'name' | 'tier' | 'path'>) =>
  isTier({ tier }) && path.length > 0 ? `${path.at(-1)!.name}, ${name}` : name;

/** The full name of the last place of a path, or undefined for something that is in no place. */
export const nameOfPlace = (path: PathNode[]) => (path.length > 0 ? fullName({ ...path.at(-1)!, path: path.slice(0, -1) }) : undefined);

const NUMBER_AT_END = /^(.*\S)\s+(\d{1,6})$/;

/** What several shelves are called that are added at once. The numbers go on after the names that are taken. */
export function numberedNames(name: string, count: number, taken: readonly string[]): string[] {
  if (count === 1 || !name) return Array.from({ length: count }, () => name);
  const [, stem = name, first = '1'] = NUMBER_AT_END.exec(name) ?? [];
  const used = new Set(taken.map((each) => each.toLowerCase()));
  const names: string[] = [];
  for (let number = Number(first); names.length < count; number++) {
    const next = `${stem.slice(0, MAX_NAME - 8)} ${number}`;
    if (!used.has(next.toLowerCase())) names.push(next);
  }
  return names;
}

/** The names that only say what the type says: the default, the one before that, and what the forms once filled in. */
export const namesFromType = (product: Named) => [...new Set([nameFromType(product), shorten(productName(product)), product.name])];

/** Nobody typed this name, so it follows the type. */
export const isDefaultName = ({ name, ...thing }: Unnamed & { name: string }) =>
  name === defaultName(thing) || (thing.type === 'asset' && thing.product !== null && namesFromType(thing.product).includes(name));
