import { z } from 'zod';
import type { LookupAnswer, LookupFact, LookupQuery } from '../shared/lookup.js';

export interface LookupSource {
  name: string;
  daily: number;
  intervalMs: number;
  read: (signal: AbortSignal) => Promise<LookupAnswer>;
}

/** Catalogs ask for somebody whom they can write to. */
const CONTACT = process.env['LOOKUP_CONTACT']?.trim() || 'https://github.com/nepeat/nepeat/tree/master/aislop/binventory';
const AGENT = `binventory/0.1 (${CONTACT})`;
const MAX_BYTES = 256 * 1024;

export class LookupBackoff extends Error {
  constructor(readonly retryAt: number) {
    super('Catalog requested a pause');
  }
}

function backoff(headers: Headers): LookupBackoff {
  const now = Date.now();
  const after = headers.get('retry-after') ?? '';
  const time = /^\d+$/.test(after) ? now + Number(after) * 1000 : Date.parse(after);
  const reset = Number(headers.get('x-ratelimit-reset')) * 1000;
  const retryAt = Math.max(now + 60_000, time || 0, reset || 0);
  return new LookupBackoff(Math.min(retryAt, now + 7 * 86_400_000));
}

async function requestJson(url: URL, signal: AbortSignal, headers?: Record<string, string>, acceptMiss = false) {
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid catalog URL');
  const response = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': AGENT, ...headers },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
  });
  const { body, status } = response;
  if (
    (status !== 200 && !(acceptMiss && status === 404)) ||
    !body ||
    !/^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '') ||
    Number(response.headers.get('content-length')) > MAX_BYTES
  ) {
    await body?.cancel();
    if (status === 429 || status === 503 || (status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) {
      throw backoff(response.headers);
    }
    throw new Error('Invalid catalog response');
  }
  const bytes = new Uint8Array(MAX_BYTES);
  let size = 0;
  for await (const chunk of body) {
    if (size + chunk.byteLength > MAX_BYTES) throw new Error('Catalog response too large');
    bytes.set(chunk, size);
    size += chunk.byteLength;
  }
  const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)));
  return { status, data };
}

export async function readLookupJson(url: URL, signal: AbortSignal, headers?: Record<string, string>): Promise<unknown> {
  const { data, status } = await requestJson(url, signal, headers, url.origin === 'https://api.github.com');
  if (status === 404) {
    z.object({ message: z.literal('Not Found') }).parse(data);
    return null;
  }
  return data;
}

const text = z.string().max(300).regex(/^(?!.*(?:https?:|www\.|\/\/))[^<>\p{Cc}\p{Cs}\p{Zl}\p{Zp}]*$/iu);
const title = text.max(200).refine((value) => !!value.trim());
const gtin = z.string().regex(/^(?:\d{8}|\d{12,14})$/);
const sameCode = (a: string, b: string) => a.padStart(14, '0') === b.padStart(14, '0');
const normalized = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const empty = (name: string): LookupAnswer => ({ name, status: 'empty', facts: [] });
const candidates = (values: string[]): LookupFact[] =>
  [...new Set(values)].slice(0, 3).map((value) => ({ field: 'name', value }));

const measured = /^(?:[1-9]\d{0,3} *[x×] *)?(\d{1,6}(?:[.,]\d{1,3})?) *(?:mg|kg|g|ml|cl|dl|l|(?:fl\.? *)?oz\.?|lbs?\.?|gal|pt|qt) *℮?$/i;
const counted = /^(?:[1-9]\d{0,3}[ -]?(?:ct|count|pk|pack)|pack of [1-9]\d{0,3})$/i;
const packSize = text.max(31).refine((value) => {
  const amount = measured.exec(value)?.[1];
  return amount ? /[1-9]/.test(amount) : counted.test(value);
}).optional().catch(undefined);

const entityId = z.string().regex(/^Q[1-9]\d{0,11}$/);
const entities = z.object({
  success: z.literal(1),
  search: z.array(z.object({
    id: entityId,
    label: title,
    description: text.optional(),
    match: z.object({ text: title }).optional(),
  })).max(3),
});

const statementSearch = z.object({
  batchcomplete: z.literal(true),
  query: z.object({
    pages: z.array(z.object({
      title: entityId,
      entityterms: z.object({ label: z.array(title).max(1).optional() }).optional(),
    })).max(3).optional(),
  }).optional(),
});

async function searchWikidata({ kind, value }: LookupQuery, signal: AbortSignal): Promise<z.infer<typeof entities>['search']> {
  const url = new URL('https://www.wikidata.org/w/api.php');
  if (kind === 'asin') {
    url.search = new URLSearchParams({
      action: 'query', format: 'json', formatversion: '2', generator: 'search', gsrnamespace: '0', gsrlimit: '3',
      gsrsearch: `haswbstatement:P5749=${value}`, prop: 'entityterms', wbetlanguage: 'en', wbetterms: 'label',
    }).toString();
    const { query } = statementSearch.parse(await readLookupJson(url, signal));
    return (query?.pages ?? []).flatMap(({ title: id, entityterms }) =>
      entityterms?.label?.map((label) => ({ id, label })) ?? []);
  }
  url.search = new URLSearchParams({
    action: 'wbsearchentities', format: 'json', language: 'en', uselang: 'en', type: 'item', limit: '3', search: value,
  }).toString();
  return entities.parse(await readLookupJson(url, signal)).search;
}

function wikidata(input: LookupQuery): LookupSource {
  const name = 'Wikidata';
  return {
    name, daily: 100, intervalMs: 6_000,
    async read(signal) {
      const search = await searchWikidata(input, signal);
      if (!search.length) return empty(name);
      const query = normalized(input.value);
      const exact = input.kind === 'asin' ? search :
        search.filter((row) => normalized(row.label) === query || (row.match && normalized(row.match.text) === query));
      const item = exact.length === 1 ? exact[0] : undefined;
      return {
        name, status: 'found', credit: 'Wikidata contributors (CC0)',
        url: item ? `https://www.wikidata.org/wiki/${item.id}` : 'https://www.wikidata.org/',
        facts: candidates(item ? [item.label] : search.map((row) => row.label)),
        raw: search,
      };
    },
  };
}

const edition = z.object({
  key: z.string().regex(/^\/books\/OL[1-9]\d{0,11}M$/),
  title,
  publishers: z.array(z.object({ name: title })).max(10).optional(),
});

function openLibrary(isbn: string): LookupSource {
  const name = 'Open Library';
  return {
    name, daily: 30, intervalMs: 60_000,
    async read(signal) {
      const key = `ISBN:${isbn}`;
      const url = new URL('https://openlibrary.org/api/books');
      url.search = new URLSearchParams({ bibkeys: key, format: 'json', jscmd: 'data' }).toString();
      const data = await readLookupJson(url, signal);
      if (z.strictObject({}).safeParse(data).success) return empty(name);
      const book = z.record(z.literal(key), edition).parse(data)[key]!;
      return {
        name, status: 'found', credit: 'Open Library, Internet Archive', url: `https://openlibrary.org${book.key}`,
        facts: [
          { field: 'name', value: book.title },
          { field: 'kind', value: 'one-off' },
          { field: 'oneOffKind', value: 'Book' },
          { field: 'barcode', value: isbn },
        ],
        raw: { [key]: book },
      };
    },
  };
}

const asinCode = z.string().regex(/^B0[A-Z0-9]{8}$/);
const retailItem = z.object({
  ean: gtin,
  upc: gtin.optional(),
  gtin: gtin.optional(),
  asin: asinCode.optional().catch(undefined),
  title,
  brand: text.optional(),
  model: text.optional(),
  size: packSize,
});
const retail = z.object({
  code: z.literal('OK'),
  total: z.int().nonnegative(),
  items: z.array(retailItem).max(10),
}).refine(({ items, total }) => items.length ? items.length <= total : total === 0);

function matchesText(item: z.infer<typeof retailItem>, value: string) {
  const query = normalized(value);
  const model = normalized(item.model ?? '');
  if (normalized(item.title) === query || model === query) return true;
  if (model.length < 3 || !/\d/.test(model) || !query.endsWith(` ${model}`)) return false;
  const prefix = query.slice(0, -model.length - 1);
  return normalized(item.brand ?? '') === prefix || normalized(item.title).startsWith(`${prefix} `);
}

function upcItemDb({ kind, value }: LookupQuery): LookupSource {
  const name = 'UPCitemdb';
  return {
    name, daily: 15, intervalMs: 16_000,
    async read(signal) {
      const search = kind === 'text';
      const url = new URL(search ? 'https://api.upcitemdb.com/prod/trial/search' : 'https://api.upcitemdb.com/prod/trial/lookup');
      url.searchParams.set(search ? 's' : 'upc', value);
      const raw = retail.parse(await readLookupJson(url, signal));
      if (!raw.items.length) return empty(name);
      const exact = raw.items.filter((row) => search
        ? matchesText(row, value)
        : [row.ean, row.upc, row.gtin].some((code) => code && sameCode(code, value)));
      if (!search && exact.length !== 1) throw new Error('Unexpected barcode in catalog response');
      const item = exact.length === 1 ? exact[0] : undefined;
      const facts = candidates(item ? [item.title] : raw.items.map((row) => row.title));
      if (item) {
        if (item.brand?.trim()) facts.push({ field: 'vendor', value: item.brand });
        if (item.model?.trim()) facts.push({ field: 'model', value: item.model });
        if (item.size) facts.push({ field: 'packSize', value: item.size });
        if (!search) facts.push({ field: 'barcode', value });
        if (!search && item.asin) facts.push({ field: 'partNumber', value: item.asin });
      }
      return {
        name, status: 'found', credit: 'UPCitemdb',
        url: item ? `https://www.upcitemdb.com/upc/${search ? item.ean : value}` : 'https://www.upcitemdb.com/',
        facts, raw,
      };
    },
  };
}

const food = z.object({
  status: z.enum(['success', 'success_with_warnings']),
  product: z.object({
    code: gtin,
    product_name: text.optional(),
    product_name_en: text.optional(),
    brands: text.optional(),
    quantity: packSize,
  }),
});
const noFood = z.object({ status: z.literal('failure'), result: z.object({ id: z.literal('product_not_found') }) });

function openFoodFacts(value: string, contact: string): LookupSource {
  const name = 'Open Food Facts';
  return {
    name, daily: 60, intervalMs: 8_000,
    async read(signal) {
      const url = new URL(`https://world.openfoodfacts.org/api/v3/product/${value}`);
      url.searchParams.set('fields', 'code,product_name,product_name_en,brands,quantity');
      const { status, data } = await requestJson(url, signal, { 'User-Agent': `binventory/0.1 (${contact})` }, true);
      if (status === 404) {
        noFood.parse(data);
        return empty(name);
      }
      const { product } = food.parse(data);
      if (!sameCode(value, product.code)) throw new Error('Unexpected barcode in catalog response');
      const facts: LookupFact[] = [{ field: 'kind', value: 'food' }, { field: 'barcode', value }];
      const label = product.product_name_en?.trim() ? product.product_name_en : product.product_name;
      if (label?.trim()) facts.push({ field: 'name', value: label });
      if (product.brands?.trim()) facts.push({ field: 'vendor', value: product.brands });
      if (product.quantity) facts.push({ field: 'packSize', value: product.quantity });
      return {
        name, status: 'found', credit: '© Open Food Facts contributors (ODbL)',
        url: `https://world.openfoodfacts.org/product/${product.code}`, facts, raw: product,
      };
    },
  };
}

export function lookupSources(query: LookupQuery, foodContact?: string): LookupSource[] {
  const { kind, value } = query;
  if (kind === 'isbn') return /^(?:\d{9}[\dX]|97[89]\d{10})$/.test(value) ? [openLibrary(value)] : [];
  if (kind === 'asin') return asinCode.safeParse(value).success ? [wikidata(query)] : [];
  if (kind === 'text') return [wikidata(query), upcItemDb(query)];
  if (!gtin.safeParse(value).success) return [];
  const sources = [upcItemDb(query)];
  if (foodContact && z.email().safeParse(foodContact).success) sources.push(openFoodFacts(value, foodContact));
  return sources;
}
