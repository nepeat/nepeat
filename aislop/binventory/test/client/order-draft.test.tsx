import { expect, it } from 'vitest';
import { emptyForm, findIn, toForm, toInput, typeIn } from '../../src/client/order-draft.js';
import { retailNumbers } from '../../src/shared/orders.js';

const empty = {
  seller: null, orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null,
  currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [], lines: [],
};
const returnBy = '2025-07-02';

it('keeps checked retail numbers together when creating a type and leaves out piece and stock labels', () => {
  const description = 'Lamp ASIN: b0testas01 (https://amazon.com/dp/B0TESTAS02), B0TESTAS01 UPC 087654321095 X00TEST123';
  expect(typeIn(description, [])).toEqual({ typeName: 'Lamp', vendor: '', model: '', partNumbers: 'B0TESTAS01\nB0TESTAS02\n087654321095' });
  expect(retailNumbers({ description })).toEqual(['B0TESTAS01', 'B0TESTAS02', '087654321095']);
  expect(typeIn('Book ISBN 0123456045', [])).toMatchObject({ typeName: 'Book', partNumbers: '0123456045' });
  for (const number of ['AZ:TESTUNIT0123456789ABCDEFGH', '(01)00087654321095(21)TESTUNIT89', 'X00TEST123', '0123456046']) {
    expect(typeIn(number, []).partNumbers).toBe('');
  }
});

it('omits unknown return dates, keeps a saved date and sends null when cleared', () => {
  const order = { ...empty, id: 1, files: [] };
  expect(toInput(emptyForm())).not.toHaveProperty('returnBy');
  expect(toInput(toForm({ ...order, returnBy: null }))).not.toHaveProperty('returnBy');
  const form = toForm({ ...order, returnBy });
  expect(form.returnBy).toBe(returnBy);
  expect(toInput(form).returnBy).toBe(returnBy);
  expect(toInput({ ...form, returnBy: '' }).returnBy).toBeNull();
});

it('offers the deadline and its calculation for confirmation, undo and correction', () => {
  expect(findIn(empty, [])).toEqual([]);
  const returnByNote = '30 days after purchase on Jun 2, 2025.';
  const question = findIn({ ...empty, returnBy, returnByNote }, [])[0]!;
  expect(question).toMatchObject({ key: 'returnBy', label: 'Return by', value: 'Jul 2, 2025', raw: returnBy, note: returnByNote });
  const accepted = question.put(emptyForm());
  expect(toInput(accepted).returnBy).toBe(returnBy);
  expect(toInput(question.take(accepted))).not.toHaveProperty('returnBy');

  const typed = { ...emptyForm(), returnBy: '2025-07-03' };
  const previous = question.current!(typed);
  expect(previous).toBe(typed.returnBy);
  expect(question.take(question.put(typed), previous)).toEqual(typed);
  const corrected = { ...accepted, returnBy: '2025-07-04' };
  expect(question.take(corrected, previous)).toEqual(corrected);
});
