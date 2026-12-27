import { z } from 'zod';
import { isProductCode } from '../shared/label-rules.js';
import type { LookupAnswer, LookupFact, LookupQuery } from '../shared/lookup.js';
import { withoutVendor } from '../shared/products.js';
import { readLookupJson, type LookupSource } from './lookup-sources.js';

const netBox = 'NetBox Device Type Library';
const energyStar = 'ENERGY STAR';
const empty = (name: string): LookupAnswer => ({ name, status: 'empty', facts: [] });
const key = (value: string) => value.toLowerCase().replaceAll(' ', '-');

const file = z.object({
  type: z.literal('file'),
  encoding: z.literal('base64'),
  path: z.string(),
  content: z.string().max(96_000).regex(/^[a-zA-Z0-9+/\n]+={0,2}\n?$/),
});

function deviceFields(text: string) {
  const fields = new Map<string, string>();
  for (const line of text.replace(/^---\r?\n/, '').split(/\r?\n/)) {
    if (/^(---|\.\.\.)(\s|$)/.test(line)) return;
    const match = /^(manufacturer|model|part_number|u_height): *(.*)$/.exec(line);
    if (!match) continue;
    const field = match[1]!;
    const value = match[2]!.trim().replace(/^(['"])(.*)\1$/, '$2');
    if (fields.has(field) || !/^[a-z0-9][a-z0-9 .()+_/-]{0,99}$/i.test(value)) return;
    if (field === 'u_height' && !/^\d{1,2}(\.[05])?$/.test(value)) return;
    fields.set(field, value);
  }
  return Object.fromEntries(fields);
}

function device(vendor: string, model: string): LookupSource {
  const path = `device-types/${vendor}/${model}.yaml`;
  const url = new URL(`https://api.github.com/repos/netbox-community/devicetype-library/contents/${path}?ref=master`);
  return {
    name: netBox, daily: 45, intervalMs: 2000,
    async read(signal) {
      const result = file.safeParse(await readLookupJson(url, signal));
      if (!result.success || result.data.path !== path) return empty(netBox);
      const raw = deviceFields(Buffer.from(result.data.content, 'base64').toString('utf8'));
      if (!raw?.manufacturer || !raw.model || key(raw.manufacturer) !== key(vendor)) return empty(netBox);
      if (key(raw.model) !== key(model) && key(raw.part_number ?? '') !== key(model)) return empty(netBox);
      const facts: LookupFact[] = [
        { field: 'vendor', value: raw.manufacturer },
        { field: 'model', value: raw.model },
        { field: 'kind', value: 'asset' },
      ];
      if (raw.part_number) facts.push({ field: 'partNumber', value: raw.part_number });
      if (raw.u_height && Number(raw.u_height) > 0) {
        facts.push({ field: 'attribute', attribute: { name: 'Rack height (U)', type: 'number' }, value: raw.u_height });
      }
      return {
        name: netBox, status: 'found', facts, raw,
        credit: 'NetBox community · CC0', url: 'https://github.com/netbox-community/devicetype-library',
      };
    },
  };
}

const label = z.string().trim().min(1).max(150).regex(/^[^<>\p{C}]*$/u);
const models = z.array(z.object({
  brand_name: label,
  model_number: label,
  model_name: label.optional(),
  product_type: label.optional(),
  upc: z.string().regex(/^\d{12}$/).optional(),
})).max(5);

function certified(value: string, barcode: boolean): LookupSource {
  const dataset = barcode ? '8edu-y555' : '8wj2-sec8';
  const url = new URL(`https://data.energystar.gov/resource/${dataset}.json`);
  url.searchParams.set(barcode ? 'upc' : '$q', value);
  url.searchParams.set('$select', 'brand_name,model_name,model_number,product_type' + (barcode ? ',upc' : ''));
  url.searchParams.set('$limit', '5');
  return {
    name: energyStar, daily: 80, intervalMs: 2000,
    async read(signal) {
      const result = models.safeParse(await readLookupJson(url, signal));
      if (!result.success) return empty(energyStar);
      const matches = result.data.filter(row => {
        if (/[*#]/.test(row.model_number)) return false;
        if (barcode) return row.upc === value;
        return [row.model_number, `${row.brand_name} ${row.model_number}`].some(candidate => key(candidate) === key(value));
      });
      const [raw] = matches;
      if (!raw || matches.length !== 1) return empty(energyStar);
      const name = withoutVendor(raw.model_name ?? '', raw.brand_name) || raw.product_type;
      const facts: LookupFact[] = [
        { field: 'vendor', value: raw.brand_name },
        { field: 'model', value: raw.model_number },
      ];
      if (name && key(name) !== key(raw.model_number)) facts.push({ field: 'name', value: name });
      if (barcode) facts.push({ field: 'barcode', value });
      return {
        name: energyStar, status: 'found', facts, raw,
        credit: 'U.S. Environmental Protection Agency', url: `https://data.energystar.gov/d/${dataset}`,
      };
    },
  };
}

export function lookupParts({ kind, value }: LookupQuery): LookupSource[] {
  if (kind === 'gtin' && /^0{0,2}\d{12}$/.test(value) && isProductCode(value)) return [certified(value.slice(-12), true)];
  if (kind !== 'text' || value.length > 80) return [];
  const words = value.split(' ');
  if (words.length > 4 || !words.every(word => /^[a-z0-9]+(-[a-z0-9]+)*$/i.test(word))) return [];
  if (!words.some(word => word.length >= 3 && /[a-z]/i.test(word) && /\d/.test(word))) return [];
  const sources = [certified(value, false)];
  const [vendor = '', ...rest] = words;
  const model = rest.join('-');
  if (/^[a-z][a-z0-9-]{1,31}$/i.test(vendor) && /\d/.test(model)) sources.unshift(device(vendor, model));
  return sources;
}
