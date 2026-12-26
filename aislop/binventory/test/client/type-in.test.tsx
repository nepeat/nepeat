import { expect, it } from 'vitest';
import { changeLine, emptyForm, emptyLine, findIn, typeIn } from '../../src/client/order-draft.js';
import type { OrderDraft } from '../../src/shared/orders.js';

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

const NEW_TYPE = { vendor: 'Sample', name: 'Network card' };

it('calls a new type what Claude called it, with the part numbers from the description', () => {
  const type = { typeName: 'Network card', vendor: 'Sample', model: '', partNumbers: '0ABCDE' };
  expect(typeIn('Used dual port card 0ABCDE', PRODUCTS, NEW_TYPE)).toEqual(type);
});

it('puts what Claude called it on the line, until the description changes', () => {
  const line = { description: 'Used card', quantity: 1, unitMinor: null, lineMinor: null, productId: null, newType: NEW_TYPE };
  const empty = { seller: null, orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null };
  const reading: OrderDraft = { ...empty, currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [], lines: [line] };
  const form = findIn(reading, []).at(-1)!.put({ ...emptyForm(), lines: [emptyLine()] });
  expect(form.lines).toMatchObject([{ description: 'Used card', newType: NEW_TYPE }]);
  expect(changeLine(form, form.lines[0]!, { quantity: '2' })).toHaveProperty('newType');
  expect(changeLine(form, form.lines[0]!, { description: 'Used cards' })).not.toHaveProperty('newType');

  const noteOf = (description: string) => findIn({ ...reading, lines: [{ ...line, description, productId: 1 }] }, [{ ...PRODUCTS[0]!, model: 'NC-2' }]).at(-1)!.note;
  expect(noteOf('Used NC2 card')).toContain('Type: Example Card (NC-2)');
  expect(noteOf('Used card')).toContain('Probably the type Example Card (NC-2)');
});
