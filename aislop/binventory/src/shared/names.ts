import { CASE } from './cases.js';
import { shortIdOf } from './codes.js';
import { productName, productTitle } from './products.js';
import { isPart, isTier, type PathNode, type Product, type Reference, type Thing, type ThingType } from './types.js';

export const MAX_NAME = 200;
export const householdTagName = (text: string) => text.trim().replace(/\s+/g, ' ').normalize('NFC');

type Named = Pick<Product, 'vendor' | 'name' | 'model'>;

interface Unnamed {
  type: ThingType;
  product: Named | null;
  tier?: number | null;
  slot?: string;
  toolbox?: object | null | undefined;
  grid?: object | null | undefined;
}

const shorten = (name: string) => name.slice(0, MAX_NAME).trim();

/** Stands in front of a tag, takes no room and is never heard. A # that someone typed has none. */
const MARK = '\u2060';

/** The name after the place in an organizer or a toolbox: B2: Clasps, Case 3: Fuses, or only Case 3. */
export function placedName({ name, drawer }: Pick<PathNode, 'name' | 'drawer'>): string {
  if (!drawer) return name;
  if (!/^\d/.test(drawer)) return `${drawer}: ${name}`;
  return name === CASE ? `${CASE} ${drawer}` : `${CASE} ${drawer}: ${name}`;
}

/** The name of a thing, with the start of its ID as a tag that tells it apart from others: Sleepy Walrus#k7f3qx. */
export const tagged = (thing: Pick<Reference, 'name' | 'code'> & { drawer?: string }) =>
  `${placedName(thing)}${MARK}#${shortIdOf(thing.code)}`;

/** Takes a text apart into words and tags. Every second part is a tag. */
export const splitTags = (text: string) => text.split(new RegExp(`${MARK}(#[a-z\\d]{6})`));

/** The same text for where everything looks the same, such as the title of a page. */
export const plainText = (text: string) => text.replaceAll(MARK, '');

/** What an asset of this type is called when nobody gave it a name. */
export const nameFromType = (product: Named) => shorten(productTitle(product));

/** What a thing is called when nobody gave it a name. Its tag tells it apart from the others. */
export function defaultName({ type, product, tier = null, slot, toolbox, grid }: Unnamed): string {
  if (slot) return slot;
  if (grid) return CASE;
  if (toolbox) return 'Toolbox';
  if (type === 'asset' && product) return nameFromType(product);
  if (isTier({ tier })) return `Level ${tier}`;
  const kind = tier === 0 ? 'shelf' : type;
  return `${kind[0]!.toUpperCase()}${kind.slice(1)}`;
}

export const nameWithShelf = (thing: Pick<Thing, 'name' | 'tier' | 'path' | 'slot' | 'drawer'>) =>
  (isPart(thing) || thing.drawer) && thing.path.length > 0 ? `${thing.path.at(-1)!.name}, ${placedName(thing)}` : placedName(thing);

export const fullName = (thing: Pick<Thing, 'name' | 'code' | 'tier' | 'path' | 'slot' | 'drawer'>) =>
  tagged({ name: nameWithShelf(thing), code: thing.code });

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

/** Nobody typed this name, so it follows the type. Before the IDs, the running number was a part of it. */
export const isDefaultName = ({ name, oldCode, ...thing }: Unnamed & { name: string; oldCode: string | null }) =>
  [defaultName(thing), `${defaultName({ ...thing, product: null })} ${oldCode}`].includes(name) ||
  (thing.type === 'asset' && thing.product !== null && namesFromType(thing.product).includes(name));
