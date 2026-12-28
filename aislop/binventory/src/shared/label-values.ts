import { cleanUnitNumber, plainNumber } from './units.js';
import type { CodeGuess, LabelCode, LabelField, SourcedFinding } from './labels.js';
import type { Product, Thing } from './types.js';

export const MAX_PHOTOS = 4;
export const MAX_CODES = 100;

/** `detect` fills in what is known to be needed. `ideas` also says what every other code could be. */
export type LabelMode = 'detect' | 'ideas' | 'package';

export interface PhotoService {
  host: string | null;
}

export const PACKAGE_FIELDS = ['lotNumber', 'packageDate'] as const;
export type PackageField = (typeof PACKAGE_FIELDS)[number];
export const isPackageField = (field: string): field is PackageField => PACKAGE_FIELDS.some((each) => each === field);

/** Everything about a thing that is not needed to keep track of it. */
export const EXTRA_FIELDS = ['kind', 'description', 'quantity', 'seller', 'purchaseDate', 'price', ...PACKAGE_FIELDS] as const;
export type ExtraField = (typeof EXTRA_FIELDS)[number];
export interface Extra {
  field: ExtraField;
  value: string;
  origin?: string;
  crop?: string;
  place?: { photo: number; box: LabelCode['box'] };
}

export interface KnownProduct extends Product {
  /** Its part number or model that is on the label, or null when only Claude takes it for the same product. */
  number: string | null;
}

export interface LabelReading {
  isPrivate?: boolean;
  usedClaude?: boolean;
  localCodes?: LabelCode[];
  locatedCodes?: (LabelCode & { photo: number })[];
  findings: (SourcedFinding & { check: boolean })[];
  extras: Extra[];
  guesses: { code: number; guesses: CodeGuess[] }[];
  /** Known types that this could be. */
  products: KnownProduct[];
  /** Things that already have one of the unit numbers. */
  existing: Thing[];
  /** Photos that show a receipt, counted from 1. */
  receiptPhotos: number[];
  /** What readers that failed have to say. */
  problems: string[];
  /** True when the rules alone could not fill in what is needed. */
  isIncomplete: boolean;
}

export function privateReading(findings: LabelReading['findings']): LabelReading {
  return { isPrivate: true, isIncomplete: false, findings, guesses: [], extras: [], products: [], existing: [], receiptPhotos: [], problems: [] };
}

/** What the person confirmed, for anything that wants to learn from it. */
export interface ConfirmedLabel {
  codes: LabelCode[];
  values: { field: LabelField; value: string }[];
  usedClaude: boolean;
}

const NUMBERS: readonly LabelField[] = ['serialNumber', 'assetTag', 'partNumber', 'identifier', 'model'];
export const isNumberField = (field: LabelField) => NUMBERS.includes(field);

const UNIT_NUMBERS: readonly LabelField[] = ['serialNumber', 'assetTag', 'identifier'];
/** True for the numbers that belong to one unit only. */
export const isUnitField = (field: LabelField) => UNIT_NUMBERS.includes(field);

const LOOKALIKES: Record<string, string> = { o: '0', q: '0', d: '0', i: '1', l: '1', b: '8', s: '5', z: '2', g: '6' };
const withoutLookalikes = (text: string) => text.replace(/[oqdilbszg]/g, (letter) => LOOKALIKES[letter]!);
const LEAST_PART = 5;

export interface Match {
  value: string;
  codes: number[];
  /** Set when the barcode says something slightly different. The barcode is then right. */
  misread?: string;
}

/** Looks for a number that a person or a model read in the barcodes of the same label. */
export function matchToCodes(read: string, codes: readonly LabelCode[]): Match {
  const value = cleanUnitNumber(read);
  const wanted = plainNumber(value);
  const texts = codes.map(({ text }) => plainNumber(cleanUnitNumber(text)));
  const where = (test: (text: string) => boolean) => texts.flatMap((text, index) => (test(text) ? [index] : []));

  const whole = where((text) => text === wanted || text === `s${wanted}` || text === `p${wanted}` || text === `1p${wanted}`);
  if (whole.length > 0) return { value, codes: whole };
  const within = wanted.length >= LEAST_PART ? where((text) => text.includes(wanted)) : [];
  if (within.length > 0) return { value, codes: within };
  const alike = where((text) => withoutLookalikes(text) === withoutLookalikes(wanted));
  if (alike.length > 0) return { value: cleanUnitNumber(codes[alike[0]!]!.text), codes: alike, misread: read };
  return { value, codes: [] };
}
