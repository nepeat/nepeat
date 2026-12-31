import { z } from 'zod';
import { asin, clearAsin, containsPieceLabel, isGtin } from './amazon.js';
import { currencyInput, idInput, nameInput, quantityInput, thingInput } from './inputs.js';
import type { PairedInvoice } from './invoices.js';
import type { ReturnCheck, TestResult } from './return-checks.js';
import type { FileInfo, Product } from './types.js';

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((text) => text || null);
export const MAX_AMOUNT = 1_000_000_000_000;
const amount = z.number().int().min(0).max(MAX_AMOUNT);
const id = z.number().int().positive();
const units = quantityInput.min(1);

const unquote = (word: string) => word.replace(/^[(["',]+|[)\]"',.;:]+$/g, '');

export function orderDescription(text: string) {
  return text.replace(/\S+/g, (word) => {
    const bare = unquote(word);
    const number = clearAsin(bare);
    return number ? word.replace(bare, number) : word;
  });
}

export const orderWords = (description: string) => orderDescription(description).split(/\s+/).map(unquote);

export function retailNumbers({ description, product }: { description: string; product?: Product | null }) {
  const words = containsPieceLabel(description) ? [] : orderWords(description);
  const codes = [...words, ...product?.partNumbers ?? []].flatMap((word) => asin(word) ?? (isGtin(word) ? word : []));
  return [...new Set(codes)];
}

export const orderLineFields = z
  .object({
    id: id.optional(),
    description: z.string().trim().min(1, 'Describe every line').max(4000).transform(orderDescription).pipe(z.string().max(500)),
    quantity: units,
    unitMinor: amount.nullable(),
    lineMinor: amount.nullable(),
    productId: id.nullable(),
  });

const lineInput = orderLineFields
  .transform((line) => ({ ...line, ...lineAmounts(line) }))
  .refine(({ lineMinor }) => lineMinor === null || lineMinor <= MAX_AMOUNT, { path: ['lineMinor'], message: 'The line total is too large' });

export const orderInput = z
  .object({
    version: z.string().length(64).optional(),
    seller: optionalText(200),
    orderNumber: optionalText(200),
    purchaseDate: z.iso.date().nullable(),
    paymentDate: z.iso.date().nullable(),
    returnBy: z.iso.date().nullable().optional(),
    billingAddress: optionalText(2000),
    shippingAddress: optionalText(2000),
    currency: currencyInput.nullable(),
    taxMinor: amount.nullable(),
    shippingMinor: amount.nullable(),
    totalMinor: amount.nullable(),
    /** A discount is a fee below zero. */
    fees: z
      .array(
        z.object({
          name: z.string().trim().min(1, 'Name every fee').max(200),
          amountMinor: z.number().int().min(-MAX_AMOUNT).max(MAX_AMOUNT),
        }),
      )
      .max(100),
    lines: z
      .array(lineInput)
      .min(1, 'Add at least one line')
      .max(200)
      .refine((lines) => {
        const ids = lines.flatMap(({ id }) => (id === undefined ? [] : [id]));
        return new Set(ids).size === ids.length;
      }, 'A line cannot appear twice'),
  })
  .refine(({ currency, ...order }) => currency !== null || amountsOf(order).every((value) => value === null), {
    path: ['currency'],
    message: 'Choose the currency of the prices',
  });

export const receiveInput = z.discriminatedUnion('as', [
  thingInput.extend({ as: z.literal('asset'), parent: idInput }),
  z.object({ as: z.literal('consumable'), name: nameInput.default(''), parent: idInput, quantity: units }),
  z.object({ as: z.literal('restock'), thing: idInput, quantity: units, to: idInput.optional() }),
]);
const basis = z.string().length(64).optional();
export const receiptInput = receiveInput.and(z.object({ basis }));
export const linkInput = z.object({ thing: idInput, basis });

export type OrderInput = z.input<typeof orderInput>;
export type ReceiveInput = z.input<typeof receiveInput>;

interface OrderFields {
  seller: string | null;
  orderNumber: string | null;
  purchaseDate: string | null;
  paymentDate: string | null;
  returnBy?: string | null;
  billingAddress: string | null;
  shippingAddress: string | null;
  currency: string | null;
  taxMinor: number | null;
  shippingMinor: number | null;
  totalMinor: number | null;
  fees: { name: string; amountMinor: number }[];
}

interface Line {
  quantity: number | null;
  unitMinor: number | null;
  lineMinor: number | null;
}

/** What was read from a receipt. Whatever it does not show is null. */
export type OrderDraft = OrderFields & {
  returnByNote?: string;
  /** `newType` is how Claude would call a product that has no type yet. */
  lines: (Line & { description: string; productId: number | null; newType?: { vendor: string; name: string } })[];
};

/** Something that arrived for a line, or was there already and was linked to it. */
export interface Arrival {
  id: string;
  code: string;
  name: string;
  type: 'asset' | 'consumable';
  serialNumber: string;
  serialUnknown: boolean;
  oneOffKind?: string | null;
  quantity: number;
}

export interface OrderLine {
  id: number;
  description: string;
  quantity: number;
  unitMinor: number | null;
  lineMinor: number | null;
  product: Product | null;
  received: number;
  arrivals: Arrival[];
}

export type Order = OrderFields & { id: number; version?: string; deleteVersion?: string; lines: OrderLine[]; files: Omit<FileInfo, 'kind'>[]; checks?: ReturnCheck[]; invoices?: PairedInvoice[] };

/** What a list of orders shows. It leaves out the addresses. */
export type OrderSummary = Pick<OrderFields, 'seller' | 'orderNumber' | 'purchaseDate' | 'currency' | 'totalMinor'> & {
  id: number;
  description: string;
  lines: number;
  quantity: number;
  received: number;
};

/** What the page of a thing shows about the order it came from. */
export type ThingOrder = Pick<OrderFields, 'seller' | 'orderNumber' | 'purchaseDate' | 'currency'> & {
  id: number;
  line: number;
  unitMinor: number | null;
  check?: TestResult & { returnBy: string };
};

export type Amounts = Pick<OrderFields, 'taxMinor' | 'shippingMinor' | 'totalMinor'> & {
  fees: { amountMinor: number }[];
  lines: Line[];
};

const amountsOf = ({ taxMinor, shippingMinor, totalMinor, fees, lines }: Amounts) => [
  taxMinor,
  shippingMinor,
  totalMinor,
  ...fees.map((fee) => fee.amountMinor),
  ...lines.flatMap((line) => [line.unitMinor, line.lineMinor]),
];

/** Works out the cost per item from the total of the line, or the other way around. */
export function lineAmounts({ quantity, unitMinor, lineMinor }: Line): Pick<Line, 'unitMinor' | 'lineMinor'> {
  if (!quantity) return { unitMinor, lineMinor };
  return {
    unitMinor: unitMinor ?? (lineMinor === null ? null : Math.round(lineMinor / quantity)),
    lineMinor: lineMinor ?? (unitMinor === null ? null : unitMinor * quantity),
  };
}

/** True when the cost per item times the quantity is the total of the line, apart from rounding. */
export const isLineConsistent = ({ quantity, unitMinor, lineMinor }: Line) =>
  quantity === null || unitMinor === null || lineMinor === null || Math.abs(unitMinor * quantity - lineMinor) <= quantity / 2;

function subtotalOf(lines: Line[]): number | null {
  let sum = 0;
  for (const line of lines) {
    const { lineMinor } = lineAmounts(line);
    if (lineMinor === null) return null;
    sum += lineMinor;
  }
  return lines.length > 0 ? sum : null;
}

/** What the lines, tax, shipping and other fees add up to, or null when a line has no price. */
export function sumOf({ lines, taxMinor, shippingMinor, fees }: Amounts): number | null {
  const subtotal = subtotalOf(lines);
  if (subtotal === null) return null;
  return fees.reduce((sum, fee) => sum + fee.amountMinor, subtotal + (taxMinor ?? 0) + (shippingMinor ?? 0));
}

/** Compares the parts with the total. Prices that include the tax reach it without adding the tax again. */
export function checkTotal(order: Amounts): { sum: number; total: number; result: 'right' | 'tax included' | 'wrong' } | null {
  const sum = sumOf(order);
  const { totalMinor: total, taxMinor } = order;
  if (sum === null || total === null) return null;
  return { sum, total, result: sum === total ? 'right' : sum - (taxMinor ?? 0) === total ? 'tax included' : 'wrong' };
}

/** The cost of one item with its share of everything else on the order. A dearer line carries more of it. */
export function landedUnitMinor(order: Amounts, line: Line): number | null {
  const subtotal = subtotalOf(order.lines);
  const paid = order.totalMinor ?? sumOf(order);
  const { lineMinor } = lineAmounts(line);
  if (!subtotal || paid === null || lineMinor === null || !line.quantity) return null;
  const cost = BigInt(paid) * BigInt(lineMinor);
  const divisor = BigInt(subtotal) * BigInt(line.quantity);
  const remainder = 2n * (cost % divisor);
  return Number(cost / divisor) + (remainder >= divisor ? 1 : remainder < -divisor ? -1 : 0);
}
