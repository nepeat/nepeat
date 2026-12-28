import { asin, pieceLabel, retailKey } from './amazon.js';
import { byName } from './tree.js';
import type { CountedProduct, Product } from './types.js';

/** What is known about a product: typed by a person, or read from a label or a receipt. */
export interface ProductQuery {
  name?: string;
  vendor?: string;
  model?: string;
  partNumbers?: readonly string[];
}

export interface ProductMatch<T extends Product = Product> {
  product: T;
  /** The best thing that both have. A name can also be only similar. */
  by: 'partNumber' | 'model' | 'name';
  /** The part number or model that both have. */
  number: string | null;
  score: number;
}

const LONGEST_RUN = 6;
const LEAST_NUMBER = 3;
const SIMILAR = 0.55;
const SAME_VENDOR = 0.3;
const OTHER_VENDOR = -0.2;

const wordsOf = (text: string): string[] =>
  text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** The form in which names and numbers are compared: only letters and digits. */
const plain = (text: string) => wordsOf(text).join('');
const numberKey = (text: string) => plain(retailKey(text));
/** "Pro" or "2" is on too many products to say which one it is. */
const isNumber = (key: string) => key.length >= LEAST_NUMBER && /\d/.test(key);

const vendorStarts = new Map<string, RegExp | null>();

function startWith(vendor: string): RegExp | null {
  let start = vendorStarts.get(vendor);
  if (start === undefined) {
    const letters = [...plain(vendor)].join('[^\\p{L}\\p{N}]*');
    start = letters ? new RegExp(`^[^\\p{L}\\p{N}]*${letters}[^\\p{L}\\p{N}\\s]*\\s+(?=\\S)`, 'iu') : null;
    vendorStarts.set(vendor, start);
  }
  return start;
}

/** The name without the vendor in front of it, however that is written there. */
export function withoutVendor(name: string, vendor: string): string {
  // Making the expression takes milliseconds, and few names begin with their vendor.
  const start = plain(name).startsWith(plain(vendor)) ? startWith(vendor) : null;
  return start ? name.replace(start, '') : name;
}

/** What to call a type in one line. */
export const productName = ({ vendor, name }: Pick<Product, 'vendor' | 'name'>) =>
  vendor && plain(vendor) === plain(name) ? vendor : [vendor, withoutVendor(name, vendor)].filter(Boolean).join(' ');

/** Where a model is sold is at the end of some, as in "RX-41-US", and says nothing about what it is. */
export const withoutRegion = (model: string) => model.trim().replace(/-(US|CA|EU|UK|RW|JP|CN|KR|TW|AU|IL|EG)$/i, '');

/** Like `productName`, with the model in place of a name that only repeats how it begins, such as "RX" for "RX-41". */
export function productTitle({ vendor, name, model }: Pick<Product, 'vendor' | 'name' | 'model'>): string {
  const short = withoutVendor(name, vendor);
  const rest = model.toLowerCase().startsWith(short.toLowerCase()) ? model.slice(short.length) : null;
  const isRepeated = rest !== null && !/^\p{L}/u.test(rest) && !/\d/.test(short) && plain(short) !== plain(vendor);
  return productName({ vendor, name: isRepeated ? withoutRegion(model) : name });
}

/** The model and the part numbers, each number once, and without one that the name already says. */
export function productNumbers({ name, model, partNumbers }: Product): string[] {
  const seen = new Set(['', plain(name), ...name.split(/\s+/).map(plain)]);
  return [model, ...partNumbers].filter((number) => {
    const key = plain(number);
    return !seen.has(key) && seen.add(key);
  });
}

/** The part numbers, for a place that shows the model as well. */
export const otherNumbers = ({ model, partNumbers }: Product) => partNumbers.filter((number) => plain(number) !== plain(model));

export const describeProduct = (product: Product) => {
  const [number] = productNumbers(product);
  return number ? `${productName(product)} (${number})` : productName(product);
};

const byVendor = (a: Pick<Product, 'vendor'>, b: Pick<Product, 'vendor'>) =>
  Number(!a.vendor) - Number(!b.vendor) || byName.compare(a.vendor, b.vendor);

/** By vendor and then by the name without it. What has no vendor comes last. */
export function sortTypes<T extends Product>(types: readonly T[]): T[] {
  const names = new Map(types.map((type) => [type, withoutVendor(type.name, type.vendor)]));
  return [...types].sort((a, b) => byVendor(a, b) || byName.compare(names.get(a)!, names.get(b)!) || a.id - b.id);
}

/** Every vendor with how many things its types have, in the same order. */
export function vendorsOf(types: readonly CountedProduct[]): { vendor: string; things: number }[] {
  const things = new Map<string, number>();
  for (const { vendor, things: more } of types) things.set(vendor, (things.get(vendor) ?? 0) + more);
  return [...things]
    .map(([vendor, things]) => ({ vendor, things }))
    .sort(byVendor);
}

/** The types with every typed word somewhere in the vendor, the name or a number. */
export function filterTypes<T extends Product>(types: readonly T[], text: string): T[] {
  const words = (asin(text) ?? text).split(/\s+/).map(plain).filter(Boolean);
  return types.filter(({ vendor, name, model, partNumbers }) => {
    const fields = [vendor, name, model, ...partNumbers].map(plain);
    return words.every((word) => fields.some((field) => field.includes(word)));
  });
}

interface Run {
  key: string;
  start: number;
  end: number;
}

/** Every row of neighbouring words written as one, so that "NC 2000", "NC-2000" and "nc2000" are the same. */
function runsOf(words: readonly string[]): Run[] {
  const runs: Run[] = [];
  for (let start = 0; start < words.length; start += 1) {
    let key = '';
    for (let end = start; end < Math.min(words.length, start + LONGEST_RUN); end += 1) {
      key += words[end];
      runs.push({ key, start, end });
    }
  }
  return runs;
}

const initialsOf = (words: readonly string[]) => (words.length > 1 ? words.map((word) => word[0]).join('') : '');

/** How many typing mistakes turn the text into the start of the word, or more than `most`. */
function mistakes(text: string, word: string, most: number): number {
  let before: number[] = [];
  let row = Array.from({ length: word.length + 1 }, (_, index) => index);
  for (let i = 1; i <= text.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= word.length; j += 1) {
      const same = text[i - 1] === word[j - 1];
      let least = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (same ? 0 : 1));
      if (i > 1 && j > 1 && text[i - 1] === word[j - 2] && text[i - 2] === word[j - 1]) least = Math.min(least, before[j - 2]! + 1);
      next.push(least);
    }
    if (Math.min(...next) > most) return most + 1;
    [before, row] = [row, next];
  }
  return Math.min(...row);
}

/** A mistake in both of the first two letters is not worth the time it takes to look for it. */
const startsAlike = (a: string, b: string) => a[0] === b[0] || a[1] === b[0] || a[0] === b[1];

function closeness(typed: string, words: ReadonlySet<string>): number {
  if (words.has(typed)) return 1;
  if (typed.length < 2) return 0;
  const most = typed.length < 4 ? 0 : typed.length < 8 ? 1 : 2;
  let best = 0;
  for (const word of words) {
    if (word.startsWith(typed)) return 0.9;
    if (best > 0 || most === 0 || word.length < typed.length - most || !startsAlike(typed, word)) continue;
    if (mistakes(typed, word, most) <= most) best = 0.7;
  }
  return best;
}

/** How much of the text is in the words, from 0 to 1. */
function coverage(typed: readonly string[], words: ReadonlySet<string>, names: ReadonlySet<string>): number {
  if (typed.length === 0) return 0;
  const found = typed.map(() => 0);
  for (const { key, start, end } of runsOf(typed)) {
    const isShortened = names.has(initialsOf(typed.slice(start, end + 1)));
    const value = Math.max(isShortened ? 0.8 : 0, closeness(key, words));
    for (let index = start; index <= end; index += 1) found[index] = Math.max(found[index]!, value);
  }
  const weights = typed.map((word) => Math.min(word.length, 8));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.reduce((sum, weight, index) => sum + weight * found[index]!, 0) / total;
}

interface Entry {
  model: string;
  partNumbers: Map<string, string>;
  vendor: Set<string>;
  name: string;
  names: Set<string>;
  /** Everything that can be searched for. */
  words: Set<string>;
}

const entries = new WeakMap<Product, Entry>();

function entryOf(product: Product): Entry {
  const known = entries.get(product);
  if (known) return known;
  const name = wordsOf(withoutVendor(product.name, product.vendor));
  const vendor = wordsOf(product.vendor);
  const texts = [name, vendor, ...[product.model, ...product.partNumbers].map(wordsOf)];
  const entry = {
    model: numberKey(product.model),
    partNumbers: new Map(product.partNumbers.map((number) => [numberKey(number), number])),
    vendor: new Set([vendor.join(''), initialsOf(vendor)].filter(Boolean)),
    name: name.join(''),
    names: new Set(name),
    words: new Set([initialsOf(name), ...texts.flatMap((words) => runsOf(words).map(({ key }) => key))]),
  };
  entries.set(product, entry);
  return entry;
}

/** Every number in the texts, also when it is written with other separators. */
const numbersIn = (texts: readonly string[]) =>
  new Set(texts.flatMap((text) => {
    const label = pieceLabel(text);
    if (label) return label.gtin ? [label.gtin] : [];
    if (asin(text)) return [numberKey(text)];
    return runsOf(wordsOf(text)).map(({ key }) => key).filter(isNumber).map((key) => retailKey(key).toLowerCase());
  }));

function sharedNumber(product: Product, numbers: ReadonlySet<string>): Pick<ProductMatch, 'by' | 'number'> {
  const { model, partNumbers } = entryOf(product);
  for (const [key, number] of partNumbers) if (numbers.has(key)) return { by: 'partNumber', number };
  return numbers.has(model) ? { by: 'model', number: product.model } : { by: 'name', number: null };
}

/** The types with one of the numbers in these texts. A part number says more than a model, so a model counts only without one. */
export function findByNumbers<T extends Product>(texts: readonly string[], products: readonly T[]): { product: T; number: string }[] {
  const numbers = numbersIn(texts);
  const found = products.flatMap((product) => {
    const { by, number } = sharedNumber(product, numbers);
    return number === null ? [] : [{ product, by, number }];
  });
  const best = found.some(({ by }) => by === 'partNumber') ? 'partNumber' : 'model';
  return found.filter(({ by }) => by === best).map(({ product, number }) => ({ product, number }));
}

/** The types that a text, a label or a form could be about, the most likely first. */
export function findProducts<T extends Product>(query: ProductQuery, products: readonly T[], limit = Infinity): ProductMatch<T>[] {
  const { name = '', vendor = '', model = '', partNumbers = [] } = query;
  const typedVendor = plain(vendor);
  const codes = [model, ...partNumbers].map(wordsOf).filter((words) => words.length > 0);
  const numbers = numbersIn([name, model, ...partNumbers]);
  const isGiven = plain(name) !== '' || codes.length > 0;
  if (!isGiven && !typedVendor) return [];

  const matches = products.flatMap((product): ProductMatch<T>[] => {
    const entry = entryOf(product);
    const shorter = withoutVendor(withoutVendor(name, vendor), product.vendor);
    const words = wordsOf(shorter);
    const vendorShare = closeness(typedVendor, entry.vendor);
    const isSameVendor = typedVendor ? vendorShare > 0 : shorter !== name;
    const isOtherVendor = typedVendor !== '' && entry.vendor.size > 0 && !isSameVendor;
    const share = isGiven
      ? Math.max(coverage(words, entry.words, entry.names), ...codes.map((code) => coverage(code, entry.words, new Set())))
      : vendorShare;
    const isSameName = words.length > 0 && words.join('') === entry.name;
    const score = share + (isSameVendor ? SAME_VENDOR : isOtherVendor ? OTHER_VENDOR : 0) + (isSameName ? 0.1 : 0);

    const shared = sharedNumber(product, numbers);
    return shared.number !== null || score >= SIMILAR ? [{ product, ...shared, score }] : [];
  });
  const order = ['partNumber', 'model', 'name'];
  return matches.sort((a, b) => order.indexOf(a.by) - order.indexOf(b.by) || b.score - a.score).slice(0, limit);
}

/** The vendor as it is already written, or as it was given if it is new. */
export const knownVendor = (vendor: string, vendors: readonly string[]) =>
  vendors.find((known) => plain(known) === plain(vendor)) ?? vendor;
