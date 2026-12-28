import type { AttributeType } from './attributes.js';
import type { Product } from './types.js';

export interface LookupQuery {
  kind: 'gtin' | 'isbn' | 'asin' | 'text';
  value: string;
}

export interface LookupFact {
  field: 'vendor' | 'name' | 'model' | 'partNumber' | 'kind' | 'oneOffKind' | 'packSize' | 'barcode' | 'attribute';
  value: string;
  attribute?: { name: string; type: AttributeType; id?: number };
}

export interface LookupOffer extends LookupFact {
  sources: string[];
  preferred?: boolean;
}

export interface LookupStatus {
  name: string;
  status: 'found' | 'empty' | 'offline' | 'limit';
  credit?: string;
  url?: string;
}

export interface LookupAnswer extends LookupStatus {
  facts: LookupFact[];
  raw?: unknown;
}

export interface LookupResult {
  sources: LookupStatus[];
  offers: LookupOffer[];
  products?: Product[];
  refine: boolean;
  note?: string;
}
