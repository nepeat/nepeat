import { afterEach, expect, it, vi } from 'vitest';
import { lookupParts } from '../src/server/lookup-parts.js';
import { readLookupJson } from '../src/server/lookup-sources.js';

vi.mock('../src/server/lookup-sources.js', () => ({ readLookupJson: vi.fn() }));
const read = vi.mocked(readLookupJson);
const signal = new AbortController().signal;
const text = (value: string) => lookupParts({ kind: 'text', value });
const gtin = (value: string) => lookupParts({ kind: 'gtin', value });
const device = (yaml: string) => ({
  type: 'file',
  encoding: 'base64',
  path: 'device-types/Larch/Mist-X42.yaml',
  content: Buffer.from(yaml).toString('base64').replace(/.{60}/g, '$&\n'),
  download_url: 'https://untrusted.invalid/file',
});
const model = { brand_name: 'Larch', model_number: 'Mist X42', model_name: 'Larch Mist fan' };

afterEach(() => {
  read.mockReset();
});

it('does not query catalogs for ordinary words, books, invalid barcodes, or paths', () => {
  for (const value of ['floor fan', 'blue 12', 'Larch ../X42', '.. X42', 'Larch %2fX42', 'Larch \\X42',
    'Larch X42.yaml', 'Larch X42?ref=elsewhere', 'Larch X42#evil', 'Larch X42\n', `Larch X42${'A'.repeat(80)}`]) {
    expect(text(value)).toEqual([]);
  }
  for (const value of ['040000001233', '10400000012343', '9990000111114']) expect(gtin(value)).toEqual([]);
  expect(lookupParts({ kind: 'isbn', value: '9780000000002' })).toEqual([]);
  expect(read).not.toHaveBeenCalled();
});

it('reads just one exact device file and keeps only the matching hardware fields', async () => {
  const [source] = text('Larch Mist X42');
  expect(read).not.toHaveBeenCalled();
  read.mockResolvedValueOnce(device(`---
manufacturer: "Larch"
model: 'Mist X42'
part_number: MS-42-N
u_height: 1.5
comments: |
  model: Wrong
  https://untrusted.invalid
interfaces:
  - name: Port 1`));
  const answer = await source!.read(signal);
  expect(read).toHaveBeenCalledExactlyOnceWith(new URL(
    'https://api.github.com/repos/netbox-community/devicetype-library/contents/device-types/Larch/Mist-X42.yaml?ref=master',
  ), signal);
  expect(answer.status).toBe('found');
  expect(answer.raw).toEqual({ manufacturer: 'Larch', model: 'Mist X42', part_number: 'MS-42-N', u_height: '1.5' });
  expect(answer.facts).toEqual([
    { field: 'vendor', value: 'Larch' }, { field: 'model', value: 'Mist X42' }, { field: 'kind', value: 'asset' },
    { field: 'partNumber', value: 'MS-42-N' }, { field: 'attribute', attribute: { name: 'Rack height (U)', type: 'number' }, value: '1.5' },
  ]);
  expect(JSON.stringify(answer)).not.toContain('untrusted.invalid');
});

it('accepts a matching part number, not just a matching filename', async () => {
  read.mockResolvedValueOnce(device('manufacturer: Larch\nmodel: Mist switch\npart_number: Mist-X42\n'));
  const answer = await text('Larch Mist-X42')[0]!.read(signal);
  expect(answer.facts).toContainEqual({ field: 'model', value: 'Mist switch' });
});

it('rejects mismatches, nested values, indirection, duplicate fields and multiple documents', async () => {
  const file = device('manufacturer: Larch\nmodel: Mist X42');
  const source = text('Larch Mist X42')[0]!;
  for (const data of [
    null, { ...file, path: 'device-types/Larch/Other.yaml' }, { ...file, type: 'symlink' },
    device('manufacturer: Birch\nmodel: Mist X42'),
    ...['Mist X42 Pro', '*mist', '!!str Mist X42', 'Mist X42\nmodel: X42', 'Mist X42\n---\nmodel: X42']
      .map(value => device(`manufacturer: Larch\nmodel: ${value}`)),
    device('manufacturer: Larch\ninterfaces:\n  model: Mist X42'),
  ]) {
    read.mockResolvedValueOnce(data);
    expect(await source.read(signal)).toMatchObject({ status: 'empty', facts: [] });
  }
});

it('looks up a zero-padded UPC without treating a case as an individual item', async () => {
  const [source] = gtin('00040000001232');
  read.mockResolvedValueOnce([{ ...model, upc: '040000001232', quantity: 8, ignored: 'not a fact' }]);
  const answer = await source!.read(signal);
  const [url] = read.mock.calls[0]!;
  expect(read).toHaveBeenCalledExactlyOnceWith(url, signal);
  expect(url.origin + url.pathname).toBe('https://data.energystar.gov/resource/8edu-y555.json');
  expect(url.searchParams.get('upc')).toBe('040000001232');
  expect(answer.raw).toEqual({ ...model, upc: '040000001232' });
  expect(answer.facts).toEqual([
    { field: 'vendor', value: 'Larch' }, { field: 'model', value: 'Mist X42' },
    { field: 'name', value: 'Mist fan' }, { field: 'barcode', value: '040000001232' },
  ]);
  read.mockResolvedValueOnce([{ ...model, upc: '040000001249' }]);
  expect((await source!.read(signal)).status).toBe('empty');
});

it('filters fuzzy search results to one exact brand and model', async () => {
  const source = text('Larch Mist X42')[1]!;
  read.mockResolvedValueOnce([{ ...model, brand_name: 'Birch' }, { ...model, model_number: 'Mist X42-2' }, model]);
  expect((await source.read(signal)).raw).toEqual(model);
  const [url] = read.mock.calls[0]!;
  expect(url.origin + url.pathname).toBe('https://data.energystar.gov/resource/8wj2-sec8.json');
  expect(url.searchParams.get('$q')).toBe('Larch Mist X42');
  expect(url.searchParams.get('$limit')).toBe('5');
  for (const data of [[], [model, { ...model, model_name: 'Other' }], [{ ...model, model_number: 'Mist X4*' }], [{}]]) {
    read.mockResolvedValueOnce(data);
    expect((await source.read(signal)).status).toBe('empty');
  }
});
