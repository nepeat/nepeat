import { expect, it } from 'vitest';
import { emptyForm, findIn, toForm, toInput } from '../../src/client/order-draft.js';

const empty = {
  seller: null, orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null,
  currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [], lines: [],
};
const returnBy = '2025-07-02';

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
