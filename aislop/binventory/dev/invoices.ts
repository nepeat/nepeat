import { createHash } from 'node:crypto';
import { asMember } from '../src/server/households.js';
import { keepSent } from '../src/server/invoices.js';
import type { Database, FileStore } from '../src/server/storage.js';
import { sentInvoice } from '../src/shared/invoices.js';

const line = (kind: string, name: string, amount: string, quantity: string | null = null, unit: string | null = null) => ({ kind, name, amount, quantity, unit });

/** Invented invoices, as papers would send them. */
const INVOICES = [
  {
    title: 'Network cards and cable', kind: 'Bill', seller: 'example-surplus', number: '00-24680-13579', date: '2025-05-07', currency: 'EUR', total: '1318.60',
    lines: [
      line('item', 'Example NC-2 network card 0ABCDE', '1200.00', '15 x', '80.00'), line('item', 'Fibre patch cable LC-LC, 3 m', '35.60', '4 x', '8.90'),
      line('tax', 'VAT', '78.00'), line('shipping', 'Shipping', '15.00'), line('discount', 'Coupon', '-10.00'),
    ],
  },
  { title: 'Paint and brushes', kind: 'Receipt', seller: 'Example Hardware', number: null, date: '2025-05-02', currency: 'USD', total: '32.40', lines: [line('item', 'Wall paint, white', '24.40', '1'), line('item', 'Brush set', '8.00', '2 x', '4.00')] },
];

export async function sendInvoices(db: Database, files: FileStore, userId = 1, now = Date.now()) {
  for (const [index, invoice] of INVOICES.entries()) {
    const bytes = Buffer.from(`%PDF-1.7 ${invoice.title}`);
    const file = { name: `${invoice.title}.pdf`, type: 'application/pdf', sha256: createHash('sha256').update(bytes).digest('hex') };
    await asMember(1, userId, 'owner', () => keepSent({ db, userId, now: now - index }, files, {
      paper: String(31 - index), invoice: sentInvoice.parse({ ...invoice, file }), file: { size: bytes.length, body: new Blob([bytes]).stream() },
    }));
  }
}
