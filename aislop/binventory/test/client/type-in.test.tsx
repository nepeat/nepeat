import { expect, it } from 'vitest';
import { typeIn } from '../../src/client/order-draft.js';

const PRODUCTS = [{ id: 1, vendor: 'Example', name: 'Card', model: '', partNumbers: [] }];

it('takes the vendor and the part numbers out of the description of a line', () => {
  expect(typeIn('Example NC-2 dual port card (0ABCDE) XY2H999C 100GBASE DDR4-3200', PRODUCTS)).toEqual({
    typeName: 'NC-2 dual port card 100GBASE DDR4-3200',
    vendor: 'Example',
    model: '',
    partNumbers: '0ABCDE\nXY2H999C',
  });
  expect(typeIn('Examples of tape', PRODUCTS)).toMatchObject({ typeName: 'Examples of tape', vendor: '', partNumbers: '' });
  expect(typeIn('0ABCDE', [])).toMatchObject({ typeName: '0ABCDE', partNumbers: '0ABCDE' });
  expect(typeIn('', [])).toMatchObject({ typeName: '' });
});
