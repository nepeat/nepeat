import { ReadableStream } from 'node:stream/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LookupBackoff, lookupSources, readLookupJson } from '../src/server/lookup-sources.js';
import type { LookupQuery } from '../src/shared/lookup.js';

const barcode = { kind: 'gtin', value: '023451789119' } as const;
const isbn = { kind: 'isbn', value: '9780000000026' } as const;
const text = { kind: 'text', value: 'Canopy XY-14' } as const;
const contact = 'catalog@example.org';
const signal = new AbortController().signal;
const request = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('fetch', request.mockReset());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function read(name: string, query: LookupQuery, body: unknown, status = 200) {
  request.mockResolvedValueOnce(Response.json(body, { status }));
  return lookupSources(query, contact).find((source) => source.name === name)!.read(signal);
}

function requested() {
  expect(request).toHaveBeenCalledOnce();
  const [url, options] = request.mock.calls[0]!;
  expect(options?.redirect).toBe('error');
  expect(new Headers(options?.headers).get('user-agent')).toContain('binventory/');
  return url as URL;
}

it('makes no calls until read, sends only suitable inputs, and shares both UPC budgets', () => {
  expect(lookupSources(isbn).map((source) => source.name)).toEqual(['Open Library']);
  expect(lookupSources(text).map((source) => source.name)).toEqual(['Wikidata', 'UPCitemdb']);
  expect(lookupSources(barcode).map((source) => source.name)).toEqual(['UPCitemdb']);
  expect(lookupSources(barcode, contact).map((source) => source.name)).toEqual(['UPCitemdb', 'Open Food Facts']);
  for (const query of [barcode, text]) {
    expect(lookupSources(query).find((source) => source.name === 'UPCitemdb')).toMatchObject({ daily: 15, intervalMs: 16_000 });
  }
  expect(lookupSources({ kind: 'gtin', value: '../products/123' }, contact)).toEqual([]);
  expect(lookupSources({ kind: 'isbn', value: '123,ISBN:456' })).toEqual([]);
  expect(request).not.toHaveBeenCalled();
});

describe('Open Library', () => {
  it('looks up a single exact edition and keeps bibliographic fields, not covers, links or prose', async () => {
    const key = `ISBN:${isbn.value}`;
    const book = { key: '/books/OL887655M', title: 'The Cloud Almanac', publishers: [{ name: 'Willow House' }] };
    const result = await read('Open Library', isbn, {
      [key]: { ...book, cover: { large: 'https://example.org/cover' }, url: 'https://example.org/', notes: 'Other text' },
    });
    const url = requested();
    expect(url.origin + url.pathname).toBe('https://openlibrary.org/api/books');
    expect(Object.fromEntries(url.searchParams)).toEqual({ bibkeys: key, jscmd: 'data', format: 'json' });
    expect(result).toEqual({
      name: 'Open Library', status: 'found', credit: 'Open Library, Internet Archive', url: 'https://openlibrary.org/books/OL887655M',
      facts: [
        { field: 'name', value: book.title }, { field: 'kind', value: 'one-off' },
        { field: 'oneOffKind', value: 'Book' }, { field: 'barcode', value: isbn.value },
      ],
      raw: { [key]: book },
    });
  });

  it('does not treat another edition or an error as a miss', async () => {
    expect(await read('Open Library', isbn, {})).toMatchObject({ status: 'empty', facts: [] });
    await expect(read('Open Library', isbn, { error: 'busy' })).rejects.toThrow();
    await expect(read('Open Library', isbn, { 'ISBN:0000000000': { key: '/books/OL887655M', title: 'Other' } })).rejects.toThrow();
  });
});

describe('Wikidata', () => {
  it('searches the ASIN statement, not generic text, and keeps only entity IDs and labels', async () => {
    const input = { kind: 'asin', value: 'B0TEST0001' } as const;
    const page = { title: 'Q9901', entityterms: { label: ['Cloud Gauge'], description: ['unused'] } };
    const body = { batchcomplete: true, query: { pages: [page] } };
    expect(lookupSources(input, contact).map((source) => source.name)).toEqual(['Wikidata']);
    expect(lookupSources({ kind: 'asin', value: 'B0TEST0001|P42' })).toEqual([]);
    expect(lookupSources({ kind: 'asin', value: 'X00TEST001' })).toEqual([]);
    expect(await read('Wikidata', input, body)).toMatchObject({
      status: 'found', url: 'https://www.wikidata.org/wiki/Q9901',
      facts: [{ field: 'name', value: 'Cloud Gauge' }], raw: [{ id: 'Q9901', label: 'Cloud Gauge' }],
    });
    expect(Object.fromEntries(requested().searchParams)).toMatchObject({
      action: 'query', generator: 'search', gsrsearch: 'haswbstatement:P5749=B0TEST0001',
      prop: 'entityterms', wbetterms: 'label', wbetlanguage: 'en',
    });
    const pages = [page, { title: 'Q9902', entityterms: { label: ['Cloud Gauge kit'] } }];
    expect(await read('Wikidata', input, { ...body, query: { pages } })).toMatchObject({
      url: 'https://www.wikidata.org/', facts: [{ value: 'Cloud Gauge' }, { value: 'Cloud Gauge kit' }],
    });
    await expect(read('Wikidata', input, { error: 'busy' })).rejects.toThrow();
  });

  it('uses a unique exact alias, not the first related title or an external link', async () => {
    const first = { id: 'Q9912', label: 'Canopy XY-14 Museum' };
    const item = { id: 'Q9913', label: 'Canopy Fourteen', match: { text: 'Canopy XY-14' }, description: 'Handheld rain gauge' };
    const result = await read('Wikidata', text, { success: 1, search: [first, { ...item, url: 'https://example.org/' }] });
    const url = requested();
    expect(url.origin + url.pathname).toBe('https://www.wikidata.org/w/api.php');
    expect(url.searchParams.get('action')).toBe('wbsearchentities');
    expect(url.searchParams.get('search')).toBe(text.value);
    expect(result).toMatchObject({
      status: 'found', credit: 'Wikidata contributors (CC0)', url: 'https://www.wikidata.org/wiki/Q9913',
      facts: [{ field: 'name', value: item.label }],
    });
    expect(result.raw).toEqual([first, item]);
  });

  it('offers distinct ambiguous names for refinement without attaching an arbitrary entity', async () => {
    const search = [{ id: 'Q9931', label: text.value }, { id: 'Q9932', label: text.value }];
    expect(await read('Wikidata', text, { success: 1, search })).toMatchObject({
      status: 'found', facts: [{ field: 'name', value: text.value }], raw: search, url: 'https://www.wikidata.org/',
    });
    expect(await read('Wikidata', text, { success: 1, search: [] })).toMatchObject({ status: 'empty' });
    await expect(read('Wikidata', text, { error: 'busy', search: [] })).rejects.toThrow();
    await expect(read('Wikidata', text, { success: 1, search: [{ id: '../bad', label: text.value }] })).rejects.toThrow();
  });
});

describe('UPCitemdb', () => {
  const item = { ean: `0${barcode.value}`, title: 'Canopy Weather Gauge', model: 'XY-14', brand: 'Canopy' };

  it('offers an ASIN on an exact UPC hit, not a text match or a fulfillment label', async () => {
    const asin = 'B0TEST0001';
    const lookup = (query: LookupQuery, value: string) =>
      read('UPCitemdb', query, { code: 'OK', total: 1, items: [{ ...item, asin: value }] });
    const offer = { field: 'partNumber', value: asin };
    expect((await lookup(barcode, asin)).facts).toContainEqual(offer);
    expect((await lookup(text, asin)).facts).not.toContainEqual(offer);
    expect((await lookup(barcode, 'X00TEST001')).facts.some(({ field }) => field === 'partNumber')).toBe(false);
  });

  it('keeps the scanned UPC and ignores storage capacity, quantity, affiliate offers, images and descriptions', async () => {
    const row = { ...item, quantity: 10, size: '2 GB', description: 'details', offers: [{}], images: ['https://example.org/'] };
    const result = await read('UPCitemdb', barcode, { code: 'OK', total: 1, items: [row] });
    expect(requested().href).toBe(`https://api.upcitemdb.com/prod/trial/lookup?upc=${barcode.value}`);
    expect(result.facts).toEqual([
      { field: 'name', value: item.title }, { field: 'vendor', value: item.brand },
      { field: 'model', value: item.model }, { field: 'barcode', value: barcode.value },
    ]);
    expect(result.raw).toEqual({ code: 'OK', total: 1, items: [item] });
    expect(result.url).toBe(`https://www.upcitemdb.com/upc/${barcode.value}`);
  });

  it('does not use the barcode or model of a similar variant for text input', async () => {
    const other = { ...item, model: 'XY-14-B', ean: '0027988443315' };
    const result = await read('UPCitemdb', text, { code: 'OK', total: 2, items: [other, item] });
    expect(requested().href).toBe('https://api.upcitemdb.com/prod/trial/search?s=Canopy+XY-14');
    expect(result.facts).toEqual([
      { field: 'name', value: item.title }, { field: 'vendor', value: item.brand }, { field: 'model', value: item.model },
    ]);
    const items = ['B', 'C', 'D', 'E'].map((suffix) => ({ ...other, title: `Weather Gauge ${suffix}`, size: '3 pack' }));
    const ambiguous = await read('UPCitemdb', text, { code: 'OK', total: 4, items });
    expect(ambiguous.status).toBe('found');
    expect(ambiguous.facts).toEqual(['B', 'C', 'D'].map((suffix) => ({ field: 'name', value: `Weather Gauge ${suffix}` })));
  });

  it('recognizes only explicit package measures or pack counts, never an available stock number', async () => {
    const withSize = (size: string) => read('UPCitemdb', barcode, { code: 'OK', total: 1, items: [{ ...item, size }] });
    for (const size of ['45 g', '12 fl. oz.', '6 × 0.5 L', '3-pack', '16 ct', 'Pack of 24']) {
      const result = await withSize(size);
      expect(result.raw).toMatchObject({ items: [{ size }] });
      expect(result.facts).toContainEqual({ field: 'packSize', value: size });
    }
    for (const size of ['3', '20 available', '0 oz', '0.0 L', 'Extra Large', '64 GB', '1 oz plus bonus', `12${' '.repeat(40)}g`]) {
      const result = await withSize(size);
      expect(result.facts.some(({ field }) => field === 'packSize')).toBe(false);
      expect(JSON.stringify(result.raw)).not.toContain('"size"');
    }
  });

  it('keeps the whole query in one parameter and distinguishes real misses from invalid results', async () => {
    const value = 'Canopy &upc=123 #https://example.org';
    const miss = { code: 'OK', total: 0, items: [] };
    expect(await read('UPCitemdb', { kind: 'text', value }, miss)).toMatchObject({ status: 'empty' });
    expect(Object.fromEntries(requested().searchParams)).toEqual({ s: value });
    await expect(read('UPCitemdb', barcode, { ...miss, code: 'TOO_FAST' })).rejects.toThrow();
    await expect(read('UPCitemdb', barcode, { ...miss, total: 1 })).rejects.toThrow();
    await expect(read('UPCitemdb', barcode, { code: 'OK', total: 1, items: [{ ...item, ean: '0027988443315' }] })).rejects.toThrow();
    for (const title of ['https://example.org/bad', 'multi\nline', '<b>gauge</b>', 'x'.repeat(400)]) {
      await expect(read('UPCitemdb', barcode, { code: 'OK', total: 1, items: [{ ...item, title }] })).rejects.toThrow();
    }
  });
});

describe('Open Food Facts', () => {
  it('requests identifiers and printed labels and preserves a measured package size, not a stock quantity', async () => {
    const row = { code: `0${barcode.value}`, product_name_en: 'Cloud Biscuits', product_name: 'Biscotti', brands: 'Folded Sky', quantity: '24 g' };
    const result = await read('Open Food Facts', barcode, { status: 'success', product: { ...row, image_url: 'x' } });
    const url = requested();
    expect(url.origin + url.pathname).toBe(`https://world.openfoodfacts.org/api/v3/product/${barcode.value}`);
    expect(url.searchParams.get('fields')).toBe('code,product_name,product_name_en,brands,quantity');
    expect(new Headers(request.mock.calls[0]![1]?.headers).get('user-agent')).toContain(contact);
    expect(result.credit).toBe('© Open Food Facts contributors (ODbL)');
    expect(result.raw).toEqual(row);
    expect(result.facts).toEqual([
      { field: 'kind', value: 'food' }, { field: 'barcode', value: barcode.value },
      { field: 'name', value: row.product_name_en }, { field: 'vendor', value: row.brands },
      { field: 'packSize', value: row.quantity },
    ]);
    const bare = await read('Open Food Facts', barcode, { status: 'success', product: { ...row, quantity: '24' } });
    expect(bare.facts.some(({ field }) => field === 'packSize')).toBe(false);
  });

  it('requires the specific product-not-found envelope for a 404', async () => {
    const miss = { status: 'failure', result: { id: 'product_not_found' } };
    expect(await read('Open Food Facts', barcode, miss, 404)).toMatchObject({ status: 'empty' });
    await expect(read('Open Food Facts', barcode, {}, 404)).rejects.toThrow();
    await expect(read('Open Food Facts', barcode, miss, 500)).rejects.toThrow();
    await expect(read('Open Food Facts', barcode, { status: 'success', product: { code: '027988443315' } })).rejects.toThrow();
  });
});

describe('catalog transport', () => {
  const url = new URL('https://catalog.example.org/api');
  const headers = { 'content-type': 'application/json' };

  it('rejects insecure addresses, redirects, incorrect content types and malformed JSON without retrying', async () => {
    await expect(readLookupJson(new URL('http://catalog.example.org/api'), signal)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValueOnce(Response.redirect('https://example.org/'));
    await expect(readLookupJson(url, signal)).rejects.toThrow();
    requested();
    request.mockResolvedValueOnce(new Response('{}'));
    await expect(readLookupJson(url, signal)).rejects.toThrow();
    request.mockResolvedValueOnce(new Response('bad json', { headers }));
    await expect(readLookupJson(url, signal)).rejects.toThrow();
  });

  it('maps only the GitHub API JSON not-found response to null', async () => {
    const github = new URL('https://api.github.com/repos/example/catalog/contents/device.yaml');
    const missing = () => Response.json({ message: 'Not Found', status: '404' }, { status: 404 });
    request.mockResolvedValueOnce(missing());
    expect(await readLookupJson(github, signal)).toBeNull();
    request.mockResolvedValueOnce(missing());
    await expect(readLookupJson(url, signal)).rejects.toThrow();
    request.mockResolvedValueOnce(Response.json({ message: 'upstream error' }, { status: 404 }));
    await expect(readLookupJson(github, signal)).rejects.toThrow();
    request.mockResolvedValueOnce(new Response('not found', { status: 404 }));
    await expect(readLookupJson(github, signal)).rejects.toThrow();
  });

  it('honors GitHub rate-limit 403s without treating a denied request as a missing product', async () => {
    const github = new URL('https://api.github.com/repos/example/catalog/contents/device.yaml');
    const reset = Math.floor(Date.now() / 1000) + 300;
    request.mockResolvedValueOnce(new Response(null, {
      status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) },
    }));
    await expect(readLookupJson(github, signal)).rejects.toMatchObject({ retryAt: reset * 1000 });
    request.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(readLookupJson(github, signal)).rejects.toThrow('Invalid catalog response');
  });

  it('stops at the byte limit even without a length header and cancels the rest of the stream', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(160 * 1024));
        controller.enqueue(new Uint8Array(160 * 1024));
      },
      cancel,
    });
    request.mockResolvedValueOnce(new Response(body, { headers }));
    await expect(readLookupJson(url, signal)).rejects.toThrow('too large');
    expect(cancel).toHaveBeenCalledOnce();
    request.mockResolvedValueOnce(new Response('{}', { headers: { ...headers, 'content-length': '999999' } }));
    await expect(readLookupJson(url, signal)).rejects.toThrow();
  });

  it('combines the caller signal with a local deadline and accepts adapter-specific headers', async () => {
    const timeout = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
    const caller = new AbortController();
    request.mockResolvedValueOnce(Response.json({ good: true }));
    expect(await readLookupJson(url, caller.signal, { 'X-Example': 'demo' })).toEqual({ good: true });
    requested();
    const options = request.mock.calls[0]![1]!;
    expect(new Headers(options.headers).get('X-Example')).toBe('demo');
    expect(options.signal?.aborted).toBe(false);
    timeout.abort();
    expect(options.signal?.aborted).toBe(true);
    vi.restoreAllMocks();
    request.mockResolvedValueOnce(Response.json({}));
    await readLookupJson(url, caller.signal);
    caller.abort();
    expect(request.mock.calls[1]![1]?.signal?.aborted).toBe(true);
  });

  it('passes upstream cooldowns to the quota keeper without a retry', async () => {
    const now = Date.now();
    request.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '90' } }));
    const error = await readLookupJson(url, signal).catch((error: unknown) => error);
    expect(error).toBeInstanceOf(LookupBackoff);
    expect((error as LookupBackoff).retryAt).toBeGreaterThanOrEqual(now + 90_000);
    requested();
  });
});
