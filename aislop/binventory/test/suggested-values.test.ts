import { describe, expect, it } from 'vitest';
import { isProductCode, onlyEmpty, suggestValues, untouched, type Suggestion } from '../src/shared/suggestions.js';

const NOTHING: Suggestion = {
  name: null,
  description: null,
  maker: null,
  model: null,
  serialNumber: null,
  kind: null,
  quantity: null,
  seller: null,
  purchaseDate: null,
  priceCents: null,
  receiptPhotos: [],
};
const EMPTY_DRAFT = {
  name: '',
  description: '',
  serialNumber: '',
  barcode: '',
  quantity: '',
  seller: '',
  purchaseDate: '',
  price: '',
};
const serial = (read: string | null, codes: string[]) =>
  suggestValues({ ...NOTHING, serialNumber: read }, codes).serialNumber;

describe('the serial number', () => {
  it('is one to check when only the AI read it', () => {
    expect(serial('DR-5550192', [])).toEqual({
      value: 'DR-5550192',
      note: 'Read by the AI. Check every character.',
      check: true,
    });
  });

  it('comes from the barcode when both agree', () => {
    expect(serial('dr 5550192', ['012345678905', 'DR-5550192'])).toMatchObject({ value: 'DR-5550192', check: false });
  });

  it('leaves out the prefix that marks a serial number in a barcode', () => {
    expect(serial('5CG1234XYZ', ['S5CG1234XYZ'])).toMatchObject({ value: '5CG1234XYZ', check: false });
  });

  it('prefers the barcode when the AI read something else, and shows both', () => {
    const value = serial('DR-555O192', ['DR-5550192'])!;
    expect(value).toMatchObject({ value: 'DR-5550192', check: true });
    expect(value.note).toContain('DR-555O192');
  });

  it('is never a product code, a link or a binventory label', () => {
    const codes = ['012345678905', 'https://example.com/support', 'BIN-001', 'https://binventory.example.com/ITM-0001'];
    expect(serial(null, codes)).toBeUndefined();
  });
});

it('recognises product codes by their check digit', () => {
  expect(['012345678905', '4006381333931', '96385074'].map(isProductCode)).toEqual([true, true, true]);
  expect(['012345678904', '123', 'ABCDEFGHIJKL', ''].map(isProductCode)).toEqual([false, false, false, false]);
});

it('uses a decoded product code even without an answer', () => {
  expect(suggestValues(null, ['012345678905'])).toMatchObject({ barcode: { value: '012345678905' }, name: undefined });
});

it('puts the maker and model in the description, once', () => {
  const drill = { ...NOTHING, maker: 'DeWalt', model: 'DCD771' };
  expect(suggestValues({ ...drill, description: '20 V drill' }, []).description?.value).toBe('DeWalt DCD771\n20 V drill');
  expect(suggestValues({ ...drill, description: 'A dewalt dcd771 drill' }, []).description?.value).toBe('A dewalt dcd771 drill');
  expect(suggestValues(drill, []).name?.value).toBe('DeWalt DCD771');
});

it('writes the price as the form does', () => {
  expect(suggestValues({ ...NOTHING, priceCents: 8900 }, []).price?.value).toBe('89.00');
});

it('fills only what is empty, and stops marking what the person changed', () => {
  const typed = { ...EMPTY_DRAFT, name: 'My drill', seller: ' ' };
  const values = suggestValues({ ...NOTHING, name: 'Cordless drill', seller: 'Example Hardware', quantity: 2 }, []);
  const filled = onlyEmpty(typed, values);
  expect(Object.keys(filled)).toEqual(['quantity', 'seller']);
  expect(untouched({ ...typed, seller: 'Example Hardware', quantity: '3' }, filled)).toEqual(['seller']);
  expect(untouched(EMPTY_DRAFT, {})).toEqual([]);
});
