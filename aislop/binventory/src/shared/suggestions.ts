import { parseScan } from './codes.js';

export const MAX_PHOTOS = 4;

export interface PhotoService {
  host: string | null;
}

export interface Suggestion {
  name: string | null;
  description: string | null;
  maker: string | null;
  model: string | null;
  serialNumber: string | null;
  kind: 'asset' | 'consumable' | null;
  quantity: number | null;
  seller: string | null;
  purchaseDate: string | null;
  priceCents: number | null;
  receiptPhotos: number[];
}

const FIELDS = [
  'name',
  'description',
  'serialNumber',
  'barcode',
  'quantity',
  'seller',
  'purchaseDate',
  'price',
] as const;
export type SuggestedField = (typeof FIELDS)[number];

export interface SuggestedValue {
  value: string;
  note: string;
  check: boolean;
}
export type SuggestedValues = Partial<Record<SuggestedField, SuggestedValue>>;

export function isProductCode(code: string): boolean {
  if (!/^(\d{8}|\d{12,14})$/.test(code)) return false;
  const sum = [...code].reverse().reduce((total, digit, index) => total + Number(digit) * (index % 2 === 0 ? 1 : 3), 0);
  return sum % 10 === 0;
}

const couldBeSerial = (code: string) =>
  /^[\x21-\x7e]{4,64}$/.test(code) && !code.includes('://') && !('code' in parseScan(code)) && !isProductCode(code);

const plain = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, '');

function suggestSerial(read: string | null, codes: string[]): SuggestedValue | undefined {
  const candidates = codes.filter(couldBeSerial);
  if (read) {
    const confirmed = candidates.find((code) => plain(code) === plain(read));
    if (confirmed) return { value: confirmed, note: 'From the barcode in the photo.', check: false };
    // Labels often encode a serial number with the standard prefix "S", which is not part of the number.
    if (candidates.some((code) => plain(code) === `S${plain(read)}`)) {
      return { value: read, note: 'Matches the barcode in the photo.', check: false };
    }
  }
  const [scanned] = candidates;
  if (scanned) {
    const other = read ? ` The AI read ${read} instead.` : '';
    return { value: scanned, note: `From a barcode in the photo.${other} Check that it is the serial number.`, check: true };
  }
  return read ? { value: read, note: 'Read by the AI. Check every character.', check: true } : undefined;
}

export function suggestValues(suggestion: Suggestion | null, codes: string[]): SuggestedValues {
  const product = [suggestion?.maker, suggestion?.model].filter(Boolean).join(' ');
  const about = suggestion?.description ?? '';
  const description = about.toLowerCase().includes(product.toLowerCase()) ? about : [product, about].filter(Boolean).join('\n');
  const suggested = (value: string | number | null | undefined): SuggestedValue | undefined =>
    value ? { value: String(value), note: 'Suggested by the AI.', check: false } : undefined;
  const productCode = codes.find(isProductCode);

  return {
    name: suggested(suggestion?.name ?? product),
    description: suggested(description),
    serialNumber: suggestSerial(suggestion?.serialNumber ?? null, codes),
    barcode: productCode ? { value: productCode, note: 'From the barcode in the photo.', check: false } : undefined,
    quantity: suggested(suggestion?.quantity),
    seller: suggested(suggestion?.seller),
    purchaseDate: suggested(suggestion?.purchaseDate),
    price: suggested(suggestion?.priceCents ? (suggestion.priceCents / 100).toFixed(2) : null),
  };
}

export function onlyEmpty(draft: Record<SuggestedField, string>, values: SuggestedValues): SuggestedValues {
  return Object.fromEntries(FIELDS.filter((field) => values[field] && !draft[field].trim()).map((field) => [field, values[field]]));
}

export function untouched(draft: Record<SuggestedField, string>, values: SuggestedValues): SuggestedField[] {
  return FIELDS.filter((field) => values[field]?.value === draft[field]);
}
