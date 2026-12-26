import { describe, expect, it } from 'vitest';
import {
  describeProduct,
  findByNumbers,
  findProducts,
  knownVendor,
  otherNumbers,
  productName,
  productNumbers,
  withoutVendor,
  type ProductQuery,
} from '../src/shared/products.js';

let id = 0;
const type = (vendor: string, name: string, model = '', ...partNumbers: string[]) => ({ id: (id += 1), vendor, name, model, partNumbers });

const TYPES = [
  type('Example', 'AP', 'EX-635-US', 'Q1A28A'),
  type('Example', 'Example AP', 'EX-655-RW', 'EX-655-RW', 'Q1A38A'),
  type('Sample Net', 'SmartField-2 card 25GbE', 'SF2H999C', '0ABCDE', '900-9X999-0001-ST0'),
  type('Sample-Net', 'Network card', 'NC-2', '0FGHIJ'),
  type('Globex', 'Cordless drill 20 V', 'GD771'),
  type('Initech', 'Cordless drill'),
  type('', 'HDMI cable, 2 m'),
];
const [ap635, ap655, card25, card, drill20, drill, cable] = TYPES;

const find = (query: ProductQuery | string) => findProducts(typeof query === 'string' ? { name: query } : query, TYPES);
const found = (query: ProductQuery | string) => find(query).map(({ product }) => product);
const best = (query: ProductQuery | string) => found(query)[0];

describe('looking for a type', () => {
  it.each([
    ['another case', 'SMARTFIELD-2'],
    ['no hyphen', 'smartfield2'],
    ['spaces', 'Smart Field 2'],
    ['a missing letter', 'smartfild 2'],
    ['two letters the wrong way around', 'smartfeild'],
    ['a wrong letter', 'smartfoeld card'],
    ['only the start', 'smartf'],
    ['the vendor in front', 'Sample Net SmartField-2'],
    ['the vendor in front, written differently', 'SAMPLE-NET smartfield'],
    ['another order', 'card SmartField-2'],
  ])('forgives %s', (_, text) => expect(best(text)).toBe(card25));

  it('puts the closest name first, and leaves out what is not similar', () => {
    expect(found('Initech cordless drill')).toEqual([drill, drill20]);
    expect(found('cordles dril')).toEqual(expect.arrayContaining([drill20, drill]));
    expect(found('Cordless screwdriver')).toEqual([]);
    expect(found('Desk lamp')).toEqual([]);
    expect(found('DisplayPort cable')).toEqual([]);
    expect(found('HDMI cable 5 m')).toEqual([cable]);
  });

  it('knows initials', () => {
    expect(found('Access point')).toEqual([ap635, ap655]);
    expect(findProducts({ name: 'AP' }, [type('', 'Access point')])).toHaveLength(1);
  });

  it('looks for the vendor alone, and puts the types of the same vendor first', () => {
    expect(found({ vendor: 'exampel' })).toEqual([ap635, ap655]);
    expect(best({ vendor: 'Initech', name: 'Cordless drill 20 V' })).toBe(drill);
    expect(found({ vendor: 'Example', name: 'Desk lamp' })).toEqual([]);
  });

  it('finds nothing without a question', () => {
    for (const query of [{}, { name: ' - ', partNumbers: [''] }, { name: 'a' }]) expect(found(query)).toEqual([]);
  });

  it('says which number is the same, however it is written and wherever it is typed', () => {
    const same = (query: ProductQuery | string) => find(query).slice(0, 1).map(({ product, by, number }) => [product, by, number])[0];
    expect(same({ partNumbers: ['x', '900 9x999 0001 st0'] })).toEqual([card25, 'partNumber', '900-9X999-0001-ST0']);
    expect(same({ model: 'q1a28a' })).toEqual([ap635, 'partNumber', 'Q1A28A']);
    expect(same({ model: 'ex635us' })).toEqual([ap635, 'model', 'EX-635-US']);
    expect(same('Used NC 2, tested')).toEqual([card, 'model', 'NC-2']);
    expect(same({ vendor: 'Example', name: 'AP', partNumbers: ['0fghij'] })).toEqual([card, 'partNumber', '0FGHIJ']);
  });

  it('shows a number that is not finished or nearly the same, but does not call it the same', () => {
    for (const number of ['Q1A3', 'Q1A38B', 'EX-655']) {
      const [first] = find({ partNumbers: [number] });
      expect([number, first?.product, first?.by, first?.number]).toEqual([number, ap655, 'name', null]);
    }
    expect(find({ partNumbers: ['10FGHIJ'] })[0]?.number ?? null).toBeNull();
  });
});

describe('looking for numbers', () => {
  const numbers = (...texts: string[]) => findByNumbers(texts, TYPES).map(({ product, number }) => [product, number]);

  it('takes a model only when no part number is the same', () => {
    expect(numbers('EX-635-US')).toEqual([[ap635, 'EX-635-US']]);
    expect(numbers('EX-635-US', 'Q1A38A')).toEqual([[ap655, 'Q1A38A']]);
    expect(numbers('EX-635-RW', 'Example AP')).toEqual([]);
  });

  it('does not take a short word for a number', () => {
    expect(findByNumbers(['Pro cable C1'], [type('', 'Cable', 'Pro', 'C1')])).toEqual([]);
  });
});

describe('showing a type', () => {
  it('says the vendor once', () => {
    expect(TYPES.slice(0, 2).map(productName)).toEqual(['Example AP', 'Example AP']);
    expect(productName(type('Example', 'Examples of tape'))).toBe('Example Examples of tape');
    expect(productName(type('Example', 'EXAMPLE'))).toBe('Example');
    expect(productName(cable!)).toBe('HDMI cable, 2 m');
  });

  it.each([
    ['EXAMPLE AP', 'Example', 'AP'],
    ['Sample Net: card', 'Sample-Net', 'card'],
    ['Example® AP', 'Example', 'AP'],
    ['Example-branded card', 'Example', 'Example-branded card'],
    ['AP', '', 'AP'],
  ])('takes the vendor off %s', (name, vendor, rest) => expect(withoutVendor(name, vendor)).toBe(rest));

  it('says a number once', () => {
    expect(productNumbers(ap655!)).toEqual(['EX-655-RW', 'Q1A38A']);
    expect(productNumbers(type('', 'AP', 'EX-655-RW', 'ex655rw', 'X-1'))).toEqual(['EX-655-RW', 'X-1']);
    expect(productNumbers(type('', 'EX-655 access point', 'EX-655', 'X-1'))).toEqual(['X-1']);
    expect(otherNumbers(ap655!)).toEqual(['Q1A38A']);
    expect(describeProduct(ap655!)).toBe('Example AP (EX-655-RW)');
    expect(describeProduct(drill!)).toBe('Initech Cordless drill');
  });

  it('writes a vendor as it is known', () => {
    expect(knownVendor('SAMPLE NET', ['Example', 'Sample-Net'])).toBe('Sample-Net');
    expect(knownVendor('Sample', ['Sample-Net'])).toBe('Sample');
  });
});
