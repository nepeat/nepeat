import { z } from 'zod';
import { MAX_AMOUNT, isLineConsistent, orderDescription, retailNumbers, type Order, type OrderDraft, type OrderInput, type OrderLine, type OrderSummary } from './orders.js';
import { currencyDigits, isCurrency, parseMoney } from './money.js';

/** How papers names a paper. */
export const paperId = z.string().regex(/^[\w-]{1,64}$/);

const text = (most: number) => z.string().max(4000).transform((value) => value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim().slice(0, most).trim());
const optional = (most: number) => text(most).nullable().transform((value) => value || null);
/** In whole units of the currency with a point, such as -2.50. */
const amount = z.string().regex(/^-?\d{1,12}(\.\d{1,4})?$/).nullable();

export const LINE_KINDS = ['item', 'discount', 'shipping', 'tax', 'fee'] as const;
const MOST_LINES = 200;

/** What papers knows of an invoice. Its texts are only data. */
export const sentInvoice = z.object({
  title: text(200),
  kind: z.enum(['Bill', 'Receipt']),
  seller: optional(200),
  number: optional(200),
  date: z.iso.date().nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
  total: amount,
  lines: z.array(z.object({
    kind: z.enum(LINE_KINDS),
    name: text(500),
    /** As it is printed, such as "2 x" or "338 kWh". */
    quantity: optional(100),
    unit: amount,
    amount,
  })).max(MOST_LINES),
  file: z.object({ name: text(200), type: z.string().max(100), sha256: z.string().regex(/^[\da-f]{64}$/) }),
});
export type SentInvoice = z.output<typeof sentInvoice>;

/** A number of pieces. A weight or a length stays in the description. */
function piecesIn(quantity: string | null) {
  const count = Number(/^(?:x\s*)?(\d{1,6})(?:\.0+)?\s*(?:x|×|ea|each|pcs?|pieces?|units?|qty)?\.?$/i.exec(quantity ?? '')?.[1] ?? 0);
  return count >= 1 ? count : null;
}

export function draftOf({ title, seller, number, date, total, lines, ...sent }: SentInvoice): OrderDraft {
  const currency = sent.currency && isCurrency(sent.currency) ? sent.currency : null;
  const minor = (value: string | null) => {
    if (value === null || !currency) return null;
    const [, fraction = ''] = value.split('.');
    if (fraction.slice(currencyDigits(currency)).replace(/0/g, '')) return null;
    const found = parseMoney(value, currency);
    return found !== null && Math.abs(found) <= MAX_AMOUNT ? found : null;
  };
  const positive = (value: number | null) => (value !== null && value >= 0 ? value : null);
  const of = (kind: SentInvoice['lines'][number]['kind']) => lines.filter((line) => line.kind === kind);
  const sumOf = (kind: 'tax' | 'shipping') => {
    const amounts = of(kind).map((line) => minor(line.amount)).filter((value) => value !== null);
    return amounts.length ? positive(amounts.reduce((sum, value) => sum + value, 0)) : null;
  };
  const totalMinor = positive(minor(total));
  const items = of('item').flatMap((line): OrderDraft['lines'] => {
    const lineMinor = minor(line.amount);
    // Taken off, such as something that was given back.
    if (lineMinor !== null && lineMinor < 0) return [];
    const quantity = piecesIn(line.quantity);
    const unitMinor = quantity ? positive(minor(line.unit)) : null;
    const name = orderDescription(line.name || 'Item');
    const description = (line.quantity && !quantity ? `${name}, ${line.quantity}` : name).slice(0, 500);
    return [{ description, quantity, unitMinor: isLineConsistent({ quantity, unitMinor, lineMinor }) ? unitMinor : null, lineMinor, productId: null }];
  });
  const fees = lines.flatMap(({ kind, name, amount }) => {
    const amountMinor = minor(amount);
    const isFee = kind === 'fee' || kind === 'discount' || (kind === 'item' && amountMinor !== null && amountMinor < 0);
    return isFee && amountMinor ? [{ name: name.slice(0, 200) || (kind === 'fee' ? 'Fee' : 'Discount'), amountMinor }] : [];
  }).slice(0, 100);
  return {
    seller, orderNumber: number, purchaseDate: date, paymentDate: null, billingAddress: null, shippingAddress: null, currency,
    taxMinor: sumOf('tax'), shippingMinor: sumOf('shipping'), totalMinor, fees,
    lines: items.length ? items : [{ description: title || seller || 'Invoice', quantity: 1, unitMinor: totalMinor, lineMinor: totalMinor, productId: null }],
  };
}

export interface InvoiceSummary {
  paper: string;
  title: string;
  seller: string | null;
  purchaseDate: string | null;
  currency: string | null;
  totalMinor: number | null;
  sentAt: number;
  state: 'waiting' | 'dismissed';
}

export interface Invoice {
  paper: string;
  title: string;
  state: InvoiceState;
  /** The order it was paired with. */
  order?: number;
  draft: OrderDraft;
  sentAt: number;
  file?: { id: string; name: string; contentType: string; size: number };
  /** The paper in papers. */
  url?: string;
  /** The orders that it could belong to, the likeliest first. */
  likely: OrderSummary[];
}
export type InvoiceState = 'waiting' | 'paired' | 'dismissed';

/** What an order says about the invoices that belong to it. */
export interface PairedInvoice {
  paper: string;
  title: string;
  url?: string;
}

export const pairInput = z.strictObject({
  order: z.number().int().positive(),
  version: z.string().length(64),
  sentAt: z.number().int(),
  /** The keys of the differences in which the invoice counts. */
  use: z.array(z.string().max(100)).max(1000),
});
export type PairInput = z.input<typeof pairInput>;

const FIELDS = ['seller', 'orderNumber', 'purchaseDate', 'paymentDate'] as const;
const AMOUNTS = ['taxMinor', 'shippingMinor', 'totalMinor'] as const;
type Field = (typeof FIELDS)[number];
type AmountField = (typeof AMOUNTS)[number];
type DraftLine = OrderDraft['lines'][number];
type Fee = OrderDraft['fees'][number];

export type Difference = { key: string } & (
  | { kind: 'text'; field: Field; order: string | null; invoice: string }
  | { kind: 'currency'; order: string | null; invoice: string }
  | { kind: 'amount'; field: AmountField; order: number | null; invoice: number }
  | { kind: 'line'; order: OrderLine; invoice: DraftLine }
  | { kind: 'new line'; invoice: DraftLine }
  | { kind: 'new fee'; invoice: Fee }
);

const plain = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const sameText = (a: string, b: string) => plain(a) === plain(b);
export const sameSeller = (a: string | null, b: string | null) => {
  const [one, other] = [plain(a ?? ''), plain(b ?? '')];
  return !!one && !!other && (one === other || ` ${one} `.includes(` ${other} `) || ` ${other} `.includes(` ${one} `));
};

/** The line of the order that each line of the invoice is about. Each is taken once. */
function matchLines(order: Order, draft: OrderDraft): Map<DraftLine, OrderLine> {
  const found = new Map<DraftLine, OrderLine>();
  const left = new Set(order.lines);
  const ways: ((line: DraftLine, own: OrderLine) => boolean)[] = [
    (line, own) => sameText(line.description, own.description),
    (line, own) => {
      const codes = retailNumbers(own);
      return retailNumbers({ description: line.description }).some((code) => codes.includes(code));
    },
    (line, own) => sameSeller(line.description, own.description),
    (line, own) => order.currency === draft.currency && line.lineMinor !== null && line.lineMinor === own.lineMinor && (line.quantity ?? 1) === own.quantity,
  ];
  for (const isSame of ways) {
    for (const line of draft.lines) {
      if (found.has(line)) continue;
      const matches = [...left].filter((own) => isSame(line, own));
      if (matches.length !== 1) continue;
      found.set(line, matches[0]!);
      left.delete(matches[0]!);
    }
  }
  const [line, own] = [draft.lines[0], order.lines[0]];
  if (draft.lines.length === 1 && order.lines.length === 1 && !found.size) found.set(line!, own!);
  return found;
}

/** What the invoice adds to empty fields of the order, and where the two differ. */
export function compareInvoice(order: Order, draft: OrderDraft): { filled: Difference[]; differing: Difference[]; otherCurrency: boolean } {
  const filled: Difference[] = [];
  const differing: Difference[] = [];
  for (const field of FIELDS) {
    const [own, invoice] = [order[field], draft[field]];
    if (!invoice || (own && sameText(own, invoice))) continue;
    (own ? differing : filled).push({ key: field, kind: 'text', field, order: own, invoice });
  }
  const otherCurrency = !!order.currency && !!draft.currency && order.currency !== draft.currency;
  const pricesCount = !!draft.currency && !otherCurrency;
  if (pricesCount && !order.currency) filled.push({ key: 'currency', kind: 'currency', order: null, invoice: draft.currency! });
  const lines = matchLines(order, draft);
  for (const [index, invoice] of draft.lines.entries()) {
    const own = lines.get(invoice);
    if (!own) {
      differing.push({ key: `new-line:${index}`, kind: 'new line', invoice });
      continue;
    }
    const quantity = invoice.quantity ?? own.quantity;
    const isOther = quantity !== own.quantity || (pricesCount && own.lineMinor !== null && invoice.lineMinor !== null && own.lineMinor !== invoice.lineMinor);
    if (isOther) differing.push({ key: `line:${own.id}`, kind: 'line', order: own, invoice });
    else if (pricesCount && own.lineMinor === null && own.unitMinor === null && (invoice.lineMinor ?? invoice.unitMinor) !== null) {
      filled.push({ key: `line:${own.id}`, kind: 'line', order: own, invoice });
    }
  }
  if (!pricesCount) return { filled, differing, otherCurrency };
  for (const field of AMOUNTS) {
    const [own, invoice] = [order[field], draft[field]];
    if (invoice === null || own === invoice) continue;
    (own === null ? filled : differing).push({ key: field, kind: 'amount', field, order: own, invoice });
  }
  const fees = [...order.fees];
  for (const [index, invoice] of draft.fees.entries()) {
    const at = fees.findIndex(({ amountMinor }) => amountMinor === invoice.amountMinor);
    if (at >= 0) fees.splice(at, 1);
    else (order.fees.length ? differing : filled).push({ key: `new-fee:${index}`, kind: 'new fee', invoice });
  }
  return { filled, differing, otherCurrency };
}

/** The order with everything that was empty filled in, and with the invoice's side of the differences in `use`. */
export function mergeInvoice(order: Order, draft: OrderDraft, use: readonly string[]): OrderInput {
  const { filled, differing } = compareInvoice(order, draft);
  const { id: _, files: _files, checks: _checks, deleteVersion: _deleted, invoices: _invoices, lines, ...fields } = order;
  const next: OrderInput = {
    ...fields,
    fees: [...order.fees],
    lines: lines.map(({ id, description, quantity, unitMinor, lineMinor, product }) => ({ id, description, quantity, unitMinor, lineMinor, productId: product?.id ?? null })),
  };
  for (const each of [...filled, ...differing.filter(({ key }) => use.includes(key))]) {
    if (each.kind === 'text') next[each.field] = each.invoice;
    else if (each.kind === 'currency') next.currency = each.invoice;
    else if (each.kind === 'amount') next[each.field] = each.invoice;
    else if (each.kind === 'new fee') next.fees.push(each.invoice);
    else {
      const { quantity, unitMinor, lineMinor, description } = each.invoice;
      const isPriced = !!draft.currency && next.currency === draft.currency;
      const price = isPriced ? { unitMinor, lineMinor } : { unitMinor: null, lineMinor: null };
      if (each.kind === 'new line') next.lines.push({ description, quantity: quantity ?? 1, productId: null, ...price });
      else {
        const line = next.lines.find(({ id }) => id === each.order.id)!;
        line.quantity = quantity ?? line.quantity;
        if (isPriced && (unitMinor !== null || lineMinor !== null)) Object.assign(line, price);
        // The price of one stays, and the total follows the quantity.
        else if (line.unitMinor !== null) line.lineMinor = null;
      }
    }
  }
  return next;
}
