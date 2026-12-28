import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Claude } from '../src/server/claude.js';
import { inHousehold, startHousehold } from '../src/server/households.js';
import { askSources } from '../src/server/lookup-cache.js';
import { productCode } from '../src/server/lookup-query.js';
import { LookupBackoff, type LookupSource } from '../src/server/lookup-sources.js';
import type { Attribute } from '../src/shared/attributes.js';
import type { LookupResult } from '../src/shared/lookup.js';
import { SERVER, startApp, type TestApp } from './helpers.js';

const code = '023451789119';
const isbn = '9780000000026';
const retail = { code: 'OK', total: 1, items: [{ ean: `0${code}`, title: 'Lime drops', brand: 'Hill', size: '40 g', images: ['never'] }] };
const endpoint = '/api/lookup';
const request = vi.fn<typeof fetch>();
const ask = vi.fn<Claude['ask']>();
const claude = { host: 'example.org', ask, readLabel: vi.fn<Claude['readLabel']>() };
let app: TestApp;
let api: ReturnType<TestApp['open']>;

beforeEach(async () => {
  app = await startApp();
  api = app.open({ claude });
  vi.stubGlobal('fetch', request.mockReset().mockImplementation(async () => { throw new Error('not available'); }));
  ask.mockReset().mockResolvedValue({ choices: [], attributes: [] });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await app.close();
});

function send(query: string, refine = false, scanned = false, target = api) {
  return app.request(endpoint + (refine ? '/refine' : ''), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, scanned }),
  }, target);
}

async function lookup(...args: Parameters<typeof send>) {
  const response = await send(...args);
  expect(response.status).toBe(200);
  return await response.json() as LookupResult;
}

it('keeps pairing codes, even unusual saved text, out of catalogs and Claude', async () => {
  await app.add({ attributes: [{ name: 'Matter Code', type: 'text', value: 'unusual pairing text', keepAnyway: true }] });
  for (const query of ['Bulb MT:Y.K9042C00KA0648G00', 'Light 3497-011-2332', 'Z:0000000000000001$I:83FED3407A939723A5C639B26916D505C3B5',
    '51525-35455-41424-34445-31323-33435-21222-32425', 'Box unusual pairing text']) {
    expect((await send(query)).status).toBe(400);
    expect((await send(query, true)).status).toBe(400);
  }
  expect(request).not.toHaveBeenCalled();
  expect(ask).not.toHaveBeenCalled();
});

it('accepts GTIN check digits and converts ISBN-10, including X, to an edition key', () => {
  for (const value of [code, `0${code}`, `00${code}`, '12345670']) expect(productCode(value)?.kind).toBe('gtin');
  for (const value of ['12345678', '023451789110', '9780000000025', '0000000000', '11111111', '02345178X119']) expect(productCode(value)).toBeNull();
  expect(productCode('ISBN 0-000-00002-7')).toEqual({ kind: 'isbn', value: isbn });
  expect(productCode('000000006X')?.kind).toBe('isbn');
});

it('looks up only the ASIN in an Amazon link, then reuses both the cache and saved part numbers', async () => {
  const value = 'B0TEST0001';
  const link = `https://www.amazon.com/dp/${value.toLowerCase()}?tag=${'tracking'.repeat(20)}`;
  const book = 'https://www.amazon.co.uk/dp/0000000027';
  expect(productCode(link)).toEqual({ kind: 'asin', value });
  expect(productCode(book)).toEqual({ kind: 'isbn', value: isbn });
  expect(productCode('X00TEST001')).toBeNull();
  request.mockResolvedValueOnce(Response.json({ batchcomplete: true }));
  const result = await lookup(link);
  expect(result.sources).toEqual([{ name: 'Wikidata', status: 'empty' }]);
  expect(result.offers).toEqual([{ field: 'barcode', value, sources: ['Your ASIN'] }]);
  expect(await lookup(value, false, true)).toEqual(result);
  expect(request).toHaveBeenCalledOnce();
  const url = request.mock.calls[0]![0] as URL;
  expect(url.origin).toBe('https://www.wikidata.org');
  expect(url.searchParams.get('gsrsearch')).toBe(`haswbstatement:P5749=${value}`);
  expect(url.href).not.toContain('tracking');
  await lookup(link, true);
  expect(ask.mock.calls[0]![0].content).toEqual([{ type: 'text', text: JSON.stringify({ query: { kind: 'asin', value }, groups: [] }) }]);
  const second = 'B0TEST0002';
  const item = await app.add({ product: { name: 'Test lamp', partNumbers: [value, second, code] } });
  for (const query of [link, second.toLowerCase(), code]) {
    expect((await lookup(query)).products).toMatchObject([{ id: item.product!.id }]);
  }
  expect(request).toHaveBeenCalledOnce();
  expect(ask).toHaveBeenCalledOnce();
});

it('keeps unit and fulfillment codes out of catalogs and Claude, including in product text', async () => {
  const old = await app.add({ name: 'Lamp', assetTag: 'Q89' });
  await app.db.run("UPDATE things SET serial_number = 'B0TEST0004' WHERE id = ?", old.id);
  for (const query of [
    'AZ:TESTUNIT0123456789ABCDEFGH', 'Rack ZA:TESTUNIT0123456789ABCDEFGH', 'Cable AZ:TESTUNIT0123456789ABCDEFGH',
    '010008765432109521TESTUNIT89', 'Lamp (01)00087654321095(21)TESTUNIT89', 'Lamp 010008765432109521TESTUNIT89',
    'X00TEST001', 'Lamp (x00test001)', 'Rack Q89', 'https://www.amazon.com/dp/B0TEST0004',
    'https://amazon.com.example.invalid/dp/B0TEST0001', 'B0TEST0001 B0TEST0002',
  ]) {
    for (const refine of [false, true]) expect((await send(query, refine)).status, query).toBe(400);
  }
  expect(request).not.toHaveBeenCalled();
  expect(ask).not.toHaveBeenCalled();
});

it('discards serialized labels in catalog fields before refinement or applying a suggestion', async () => {
  const label = 'Lamp AZ:TESTUNIT0123456789ABCDEFGH';
  const page = { title: 'Q9903', entityterms: { label: [label] } };
  request.mockResolvedValueOnce(Response.json({ batchcomplete: true, query: { pages: [page] } }));
  const query = 'B0TEST0003';
  expect(JSON.stringify(await lookup(query))).not.toContain(label);
  await lookup(query, true);
  expect(ask).toHaveBeenCalledOnce();
  expect(JSON.stringify(ask.mock.calls)).not.toContain(label);
});

it('does not forward scans of unit codes, private text, malformed codes, hidden fields or internal labels', async () => {
  const item = await app.add({ name: 'Mill', serialNumber: 'JL-10259', assetTag: 'sample-0007', identifiers: ['other991122'] });
  await app.add({ type: 'bin', name: 'Lilac shelf' });
  for (const query of ['Mill JL10259', 'sample-0007', 'other991122', 'Lilac shelf', item.code, 'Serial number 421',
    'https://example.org/test', 'test@example.org', '10.20.30.40', '5A:F2:11:22:33:44', '5AF211223344', '023451789118', 'ISBN 0000000061']) {
    expect((await send(query)).status, query).toBe(400);
  }
  expect((await send('uncertain mark', false, true)).status).toBe(400);
  expect((await app.send('POST', endpoint, { query: 'drill', scanned: false, assetTag: 'not a public field' })).status).toBe(400);
  expect((await send('Lime drops', true)).status).toBe(409);
  expect(request).not.toHaveBeenCalled();
  expect(ask).not.toHaveBeenCalled();
});

it('looks up product words that a place is called too, but not the name of a place', async () => {
  for (const name of ['Kitchen', 'Garage', 'Cables', 'Silver heron']) await app.add({ type: 'bin', name });
  await app.add({ type: 'bin', name: 'Tote', split: { axis: 'across', cuts: [3] } });
  expect((await app.send('POST', '/api/shelves', { name: 'Rack', tiers: 3 })).ok).toBe(true);
  for (const query of ['KitchenAid mixer', 'Garage door opener', 'HDMI cables 2 m', 'Bright LED lamp', 'Level 3 charger', 'Silver lamp']) {
    expect((await send(query)).status, query).toBe(200);
  }
  request.mockClear();
  for (const query of ['garage', 'Silver Heron', 'lamp (silver heron)']) {
    const refusal = await send(query);
    expect(refusal.status, query).toBe(400);
    expect(await refusal.text()).toContain('is one of your places');
  }
  expect(request).not.toHaveBeenCalled();
});

it('does not confuse six-character model numbers with unrelated internal IDs', async () => {
  await lookup('Hill P9Q27B');
  expect(request).toHaveBeenCalled();
});

it('finds a shared barcode on a type, a consumable, and an ISBN on a one-off without any external request', async () => {
  const item = await app.add({ product: { name: 'Light', partNumbers: [code] } });
  await app.add({ type: 'consumable', name: 'Lime drops', barcode: code, quantity: 12 });
  await app.add({ name: 'Field guide', oneOffKind: 'Book', attributes: [{ name: 'Barcode', type: 'text', value: isbn }] });
  const known = await lookup('00' + code, false, true);
  expect(known.products).toMatchObject([{ id: item.product!.id, name: 'Light' }]);
  expect(known.offers).toContainEqual({ field: 'name', value: 'Lime drops', sources: ['Inventory'] });
  expect(known.refine).toBe(false);
  const book = await lookup('0-000-00002-7');
  expect(book.offers).toContainEqual({ field: 'oneOffKind', value: 'Book', sources: ['Inventory'] });
  expect(request).not.toHaveBeenCalled();
  expect(ask).not.toHaveBeenCalled();
});

it('shows facts first, stores selected raw data, resolves conflicts and caches synthesis across servers', async () => {
  request.mockImplementation(async (url) => Response.json(String(url).includes('upcitemdb') ? retail :
    [{ upc: code, brand_name: 'Little Hill', model_number: 'Little-1', product_type: 'Light' }]));
  ask.mockResolvedValue({
    choices: [{ field: 'vendor', value: 'Hill' }, { field: 'kind', value: 'food' }],
    attributes: [{ name: 'Flavor', type: 'text', value: 'Lime' }, { name: 'Color', type: 'text', value: 'Green' }],
  });
  await app.send('POST', '/api/attributes', { name: 'Flavor', type: 'text' });
  const first = await lookup(code, false, true);
  expect(request).toHaveBeenCalledTimes(2);
  expect(ask).not.toHaveBeenCalled();
  expect(first.refine).toBe(true);
  expect(first.offers.filter(({ field }) => field === 'vendor')).toHaveLength(2);
  expect(first.offers).toContainEqual({ field: 'packSize', value: '40 g', sources: ['UPCitemdb'], attribute: { name: 'Pack size', type: 'text' } });
  const stored = await app.db.first<{ answers: string }>('SELECT answers FROM product_lookups');
  expect(stored?.answers).toContain('"raw":');
  expect(stored?.answers).not.toContain('never');
  expect(JSON.stringify(first)).not.toContain('"raw"');
  const merged = await lookup(code, true, true);
  expect(merged.refine).toBe(false);
  expect(merged.offers.filter(({ field }) => field === 'vendor')).toHaveLength(2);
  expect(merged.offers).toContainEqual({ field: 'vendor', value: 'Hill', sources: ['UPCitemdb'], preferred: true });
  expect(merged.offers).toContainEqual({ field: 'kind', value: 'food', sources: ["Claude's guess"] });
  expect(merged.offers.find((o) => o.attribute?.name === 'Flavor')?.attribute?.id).toBeGreaterThan(1);
  expect(merged.offers.find((o) => o.attribute?.name === 'Color')?.attribute?.id).toBeUndefined();
  expect(await lookup('0' + code, false, false, app.open({ claude }))).toEqual(merged);
  expect(request).toHaveBeenCalledTimes(2);
  expect(ask).toHaveBeenCalledOnce();
  expect(await app.db.first('SELECT 1 FROM things')).toBeUndefined();
  expect((await app.get<Attribute[]>('/api/attributes')).map(({ name }) => name)).toEqual(['Flavor', 'Matter code', 'Scanned', 'Z-Wave DSK', 'Zigbee install code']);
});

it('allows another prompt to use the same saved facts without querying sources again', async () => {
  request.mockResolvedValueOnce(Response.json({}));
  const first = await lookup(isbn);
  expect(first.note).toContain('No catalog match');
  await lookup(isbn, true);
  await app.db.run('UPDATE product_lookups SET synthesis = ?', JSON.stringify({ version: 0, offers: [] }));
  expect((await lookup(isbn)).refine).toBe(true);
  await lookup(isbn, true);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenCalledOnce();
});

it('marks guesses on an empty search and suggests at most one new distinguishing field', async () => {
  request.mockImplementation(async (url) => Response.json(String(url).includes('wikidata') ?
    { success: 1, search: [] } : { code: 'OK', total: 0, items: [] }));
  ask.mockResolvedValue({ choices: [{ field: 'name', value: 'Lilac oil' }], attributes: [
    { name: 'Color', type: 'text', value: 'Purple' }, { name: 'Size', type: 'text', value: 'Small' },
  ] });
  const first = await lookup('Lilac oil');
  expect(first.offers).toEqual([]);
  expect(first.sources.every(({ status }) => status === 'empty')).toBe(true);
  const result = await lookup('lilac oil', true);
  expect(result.offers).toHaveLength(2);
  expect(result.offers.every(({ sources }) => sources[0] === "Claude's guess")).toBe(true);
  expect(result.note).toContain('No catalog match');
});

it('keeps source facts through disabled and unavailable Claude and partial catalog failure', async () => {
  request.mockImplementation(async (url) => {
    if (String(url).includes('upcitemdb')) return Response.json(retail);
    throw new Error('offline');
  });
  const local = await lookup(code, false, true, app.open({ claude: null }));
  expect(local.refine).toBe(false);
  expect(local.sources.find((source) => source.name === 'ENERGY STAR')?.status).toBe('offline');
  expect((await lookup(code)).refine).toBe(true);
  ask.mockRejectedValue(new Error('not for the person'));
  const next = await lookup(code, true);
  expect(next.note).toContain('could not finish');
  expect(next.offers).toEqual(local.offers);
  expect(request).toHaveBeenCalledTimes(2);
});

it('never sends the same simultaneous question to a catalog twice and recovers from a dead worker', async () => {
  const gate = Promise.withResolvers<Response>();
  const began = Promise.withResolvers<void>();
  request.mockImplementationOnce(async () => { began.resolve(); return gate.promise; });
  const first = lookup(isbn);
  await began.promise;
  const second = await send(isbn, false, false, app.open());
  expect(second.status).toBe(409);
  gate.resolve(Response.json({}));
  await first;
  expect(request).toHaveBeenCalledOnce();
  await app.db.run('UPDATE product_lookups SET answers = NULL, pending_until = 1');
  expect((await lookup(isbn)).sources[0]?.status).toBe('limit');
  expect(request).toHaveBeenCalledOnce();
});

it('enforces a rolling shared daily cap, respects server pauses and never retries successful answers', async () => {
  const read = vi.fn<LookupSource['read']>().mockResolvedValue({ name: 'Tools', status: 'empty', facts: [] });
  const source = { name: 'Tools', daily: 1, intervalMs: 500, read };
  const a = await askSources(app.db, [source], null);
  expect(await askSources(app.db, [source], a)).toEqual(a);
  await app.db.run('UPDATE lookup_calls SET called_at = called_at - 60000');
  expect((await askSources(app.db, [source], null))[0]?.status).toBe('limit');
  await app.db.run('UPDATE lookup_calls SET called_at = called_at - 86400000');
  read.mockRejectedValueOnce(new LookupBackoff(Date.now() + 3_600_000));
  expect((await askSources(app.db, [source], null))[0]?.status).toBe('limit');
  await app.db.run('DELETE FROM lookup_calls WHERE source = ?', source.name);
  expect((await askSources(app.db, [source], null))[0]?.status).toBe('limit');
  expect(read).toHaveBeenCalledTimes(2);
});

it('divides catalog calls among open households without bypassing the global interval or cap', async () => {
  await app.db.run("INSERT INTO households (name, created_at) VALUES ('Elm', 0)");
  const source: LookupSource = {
    name: 'Tools', daily: 4, intervalMs: 60_000,
    read: async () => ({ name: 'Tools', status: 'empty', facts: [] }),
  };
  const call = (home: number) => inHousehold(home, async () => (await askSources(app.db, [source], null))[0]!.status);
  const later = () => app.db.run('UPDATE lookup_calls SET called_at = called_at - 90000');
  expect(await call(1)).toBe('empty');
  expect(await call(2)).toBe('limit');
  await later();
  expect(await call(1)).toBe('empty');
  await later();
  expect(await call(1)).toBe('limit');
  expect(await call(2)).toBe('empty');
  expect(await app.db.all('SELECT household_id FROM lookup_calls ORDER BY called_at')).toEqual([
    { household_id: 1 }, { household_id: 1 }, { household_id: 2 },
  ]);
  await later();
  await app.db.run('UPDATE households SET closed_at = 1 WHERE id = 2');
  expect(await call(1)).toBe('empty');
  await later();
  expect(await call(1)).toBe('limit');
  await app.db.run('DELETE FROM households WHERE id = 2');
});

it.skipIf(!SERVER)('shares public matches but lets another household fill in a refused source immediately', async () => {
  const second = await startHousehold(app.db, 'Elm', 1);
  for (let i = 1; i <= 8; i++) {
    await app.db.run('INSERT INTO lookup_calls (source, household_id, called_at) VALUES (?, 1, ?)', 'UPCitemdb', Date.now() - i * 60_000);
  }
  request.mockImplementation(async (url) => Response.json(String(url).includes('upcitemdb') ? retail :
    [{ upc: code, brand_name: 'Hill', model_number: 'Little-1', product_type: 'Light' }]));
  expect((await lookup(code)).sources).toContainEqual({ name: 'UPCitemdb', status: 'limit' });
  expect(request).toHaveBeenCalledOnce();
  const response = await app.request(endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-binventory-household': String(second) },
    body: JSON.stringify({ query: code, scanned: false }),
  }, api);
  const result = await response.json() as LookupResult;
  expect(result.sources.map(({ status }) => status)).toEqual(['found', 'found']);
  expect(await lookup(code)).toEqual(result);
  expect(request).toHaveBeenCalledTimes(2);
  await app.db.run('UPDATE households SET closed_at = 1 WHERE id = ?', second);
});

it('keeps prior results available at the per-person limit', async () => {
  request.mockImplementation(async (url) => Response.json(String(url).includes('wikidata') ?
    { success: 1, search: [] } : { code: 'OK', total: 0, items: [] }));
  for (let i = 0; i < 30; i++) {
    await lookup(`Lilac edition ${i}`);
    await lookup(`Lilac edition ${i}`, true);
  }
  expect((await send('More drops')).status).toBe(429);
  expect((await lookup('Lilac edition 0')).refine).toBe(false);
  expect(ask).toHaveBeenCalledTimes(30);
});

it('creates accepted fields only with the item, reuses definitions, and rolls back bad spans or type conflicts', async () => {
  const field = { name: 'Pack size', type: 'text' as const, value: '40 g' };
  const item = await app.add({ type: 'consumable', name: 'Lime drops', quantity: 3, attributes: [field] });
  const saved = await app.detail(item.id);
  expect(saved.thing.quantity).toBe(3);
  const id = saved.attributes[0]!.id;
  const edit = (attributes: unknown[]) => app.send('PATCH', `/api/things/${item.id}`, { attributes });
  expect((await edit([{ ...field, name: 'pack size', value: '60 g' }])).status).toBe(200);
  expect((await app.detail(item.id)).attributes).toMatchObject([{ id, value: '60 g' }]);
  expect((await edit([{ ...field, name: 'Not saved' }, { ...field, type: 'number' }])).status).toBe(409);
  expect((await edit([{ id, value: '30 g' }, field])).status).toBe(400);
  expect((await edit([{ name: 'Scanned', type: 'boolean', value: 'true' }])).status).toBe(409);
  expect((await edit([{ name: 'Ports', type: 'number', value: 'not a number' }])).status).toBe(400);
  expect((await app.get<Attribute[]>('/api/attributes')).map(({ name }) => name)).toEqual(['Matter code', 'Pack size', 'Scanned', 'Z-Wave DSK', 'Zigbee install code']);
});
