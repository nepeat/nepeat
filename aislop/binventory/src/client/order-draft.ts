import { asin, containsPieceLabel, isFnsku, isGtin } from '../shared/amazon.js';
import { DEFAULT_CURRENCY, formatMoney, moneyText, parseMoney } from '../shared/money.js';
import { isLineConsistent, lineAmounts, orderWords, type Amounts, type Order, type OrderDraft, type OrderInput } from '../shared/orders.js';
import { describeProduct, findByNumbers } from '../shared/products.js';
import type { Product } from '../shared/types.js';
import { formatDate } from './format.js';
import type { NewProduct } from './product-fields.js';

export interface LineDraft {
  key: string;
  /** Set when the line is already saved. */
  id?: number;
  description: string;
  quantity: string;
  each: string;
  total: string;
  productId: number | null;
  /** How Claude would call a new type, until the description is changed. */
  newType?: { vendor: string; name: string };
}

export interface FeeDraft {
  key: string;
  name: string;
  amount: string;
}

/** The form of an order. Everything in it is text, as it was typed. */
export interface OrderForm {
  version?: string;
  seller: string;
  orderNumber: string;
  purchaseDate: string;
  paymentDate: string;
  returnBy?: string;
  billingAddress: string;
  shippingAddress: string;
  currency: string;
  currencyChosen?: boolean;
  tax: string;
  shipping: string;
  total: string;
  fees: FeeDraft[];
  lines: LineDraft[];
}

const newKey = () => crypto.randomUUID();
export const emptyLine = (): LineDraft => ({ key: newKey(), description: '', quantity: '1', each: '', total: '', productId: null });
export const emptyFee = (): FeeDraft => ({ key: newKey(), name: '', amount: '' });
export const emptyForm = (): OrderForm => ({
  seller: '',
  orderNumber: '',
  purchaseDate: '',
  paymentDate: '',
  billingAddress: '',
  shippingAddress: '',
  currency: DEFAULT_CURRENCY,
  tax: '',
  shipping: '',
  total: '',
  fees: [],
  lines: [emptyLine()],
});

const digitsOf = (form: OrderForm) => form.currency || DEFAULT_CURRENCY;

export function toForm(order: Order): OrderForm {
  const currency = order.currency ?? '';
  const text = (minor: number | null) => moneyText(minor, currency || DEFAULT_CURRENCY);
  return {
    version: order.version,
    seller: order.seller ?? '',
    orderNumber: order.orderNumber ?? '',
    purchaseDate: order.purchaseDate ?? '',
    paymentDate: order.paymentDate ?? '',
    ...(order.returnBy && { returnBy: order.returnBy }),
    billingAddress: order.billingAddress ?? '',
    shippingAddress: order.shippingAddress ?? '',
    currency,
    tax: text(order.taxMinor),
    shipping: text(order.shippingMinor),
    total: text(order.totalMinor),
    fees: order.fees.map(({ name, amountMinor }) => ({ key: newKey(), name, amount: text(amountMinor) })),
    lines: order.lines.map(({ id, description, quantity, unitMinor, lineMinor, product }) => ({
      key: newKey(),
      id,
      description,
      quantity: String(quantity),
      each: text(unitMinor),
      total: text(lineMinor),
      productId: product?.id ?? null,
    })),
  };
}

const quantityOf = ({ quantity }: LineDraft) => Math.round(Number(quantity)) || null;

/** The prices in the form, to check them against each other. */
export function amountsOf(form: OrderForm, saving = false): Amounts {
  const minor = (text: string, required = false) => {
    const value = parseMoney(text, digitsOf(form));
    if (saving && value === null && (required || text.trim())) throw new Error('Enter a valid amount, such as 12.50.');
    return value;
  };
  return {
    taxMinor: minor(form.tax),
    shippingMinor: minor(form.shipping),
    totalMinor: minor(form.total),
    fees: form.fees.map(({ amount }) => ({ amountMinor: minor(amount, true) ?? 0 })),
    lines: form.lines.map((line) => ({ quantity: quantityOf(line), unitMinor: minor(line.each), lineMinor: minor(line.total) })),
  };
}

export function toInput(form: OrderForm): OrderInput {
  const { taxMinor, shippingMinor, totalMinor, fees, lines } = amountsOf(form, true);
  return {
    version: form.version,
    seller: form.seller,
    orderNumber: form.orderNumber,
    purchaseDate: form.purchaseDate || null,
    paymentDate: form.paymentDate || null,
    ...(form.returnBy !== undefined && { returnBy: form.returnBy || null }),
    billingAddress: form.billingAddress,
    shippingAddress: form.shippingAddress,
    currency: form.currency || null,
    taxMinor,
    shippingMinor,
    totalMinor,
    fees: form.fees.map(({ name }, index) => ({ name, amountMinor: fees[index]!.amountMinor })),
    lines: form.lines.map(({ id, description, productId }, index) => ({
      ...(id !== undefined && { id }),
      ...lines[index]!,
      description,
      quantity: lines[index]!.quantity ?? 0,
      productId,
    })),
  };
}

/** Changing one of the three numbers of a line works out the one that follows from it. */
export function changeLine(form: OrderForm, line: LineDraft, change: Partial<LineDraft>): LineDraft {
  const next = { ...line, ...change };
  if ('description' in change) delete next.newType;
  const currency = digitsOf(form);
  const quantity = quantityOf(next);
  const fromTotal = 'total' in change || ('quantity' in change && line.total !== '');
  if (!('total' in change || 'each' in change || 'quantity' in change) || !quantity) return next;
  const { unitMinor, lineMinor } = lineAmounts({
    quantity,
    unitMinor: fromTotal ? null : parseMoney(next.each, currency),
    lineMinor: fromTotal ? parseMoney(next.total, currency) : null,
  });
  return fromTotal ? { ...next, each: moneyText(unitMinor, currency) } : { ...next, total: moneyText(lineMinor, currency) };
}

/** Capital letters with digits, as sellers print part numbers. "100GBASE" and "DDR4-3200" say what it can do. */
const isPartNumber = (word: string) =>
  /^(?=.*\d)(?=.*[A-Z])[A-Z\d][A-Z\d-]{4,}[A-Z\d]$/.test(word) &&
  (/^0[A-Z\d]{5}$/.test(word) || !/^(\d+[A-Z]+|(DDR|PCIE|Q?SFP|USB|CAT)\d.*)$/.test(word));

const isRetail = (word: string) => isGtin(word) || asin(word) !== null;

/** What the description of a line already says about its type, for the person to correct. */
export function typeIn(description: string, products: readonly Product[], newType?: LineDraft['newType']): NewProduct {
  const words = containsPieceLabel(description) ? [] : orderWords(description);
  const partNumbers = [...new Set(words.filter((word) => !isFnsku(word) && (isRetail(word) || isPartNumber(word))))];
  const numbers = { model: '', partNumbers: partNumbers.join('\n') };
  if (newType) return { typeName: newType.name, vendor: newType.vendor, ...numbers };
  const text = ` ${words.join(' ').toLowerCase()} `;
  const vendor =
    products
      .map((product) => product.vendor)
      .filter((name) => name && text.includes(` ${name.toLowerCase()} `))
      .sort((a, b) => b.length - a.length)[0] ?? '';
  const rest = words.filter((word, index) => word && !partNumbers.includes(word) && !isFnsku(word) &&
    !(/^(?:ASIN|UPC|GTIN|EAN|ISBN)$/i.test(word) && isRetail(words[index + 1] ?? ''))).join(' ');
  const start = `${vendor} `.toLowerCase();
  const name = vendor && rest.toLowerCase().startsWith(start) ? rest.slice(start.length) : rest;
  return { typeName: (name || words.join(' ').trim()).slice(0, 200), vendor, ...numbers };
}

/** Something that was read from a receipt, and how to put it into the form and take it out again. */
export interface Found {
  key: string;
  label: string;
  value: string;
  note?: string;
  check?: boolean;
  current?: (form: OrderForm) => string | undefined;
  raw?: string;
  pricedIn?: string | null;
  put: (form: OrderForm) => OrderForm;
  take: (form: OrderForm, before?: string) => OrderForm;
}

const isBlank = (line: LineDraft) =>
  line.id === undefined && !line.description.trim() && !line.each && !line.total && line.quantity === '1' && line.productId === null;

export const currencyInUse = (form: OrderForm) =>
  form.currencyChosen || form.tax || form.shipping || form.total || form.fees.length || form.lines.some((line) => line.each || line.total)
    ? form.currency : undefined;

/** A new form starts with the default currency, until a price or a choice needs it to be right. */
export const settleCurrency = (form: OrderForm): OrderForm =>
  currencyInUse(form) === undefined ? { ...form, currency: DEFAULT_CURRENCY } : form;

export function findIn(reading: OrderDraft, products: readonly Product[]): Found[] {
  const { currency, returnBy } = reading;
  const text = (minor: number | null) => moneyText(minor, currency ?? DEFAULT_CURRENCY);
  const show = (minor: number) => formatMoney(minor, currency ?? DEFAULT_CURRENCY);
  type Key = { [Name in keyof OrderForm]-?: OrderForm[Name] extends string ? Name : never }[keyof OrderForm] | 'returnBy';
  const field = (key: Key, label: string, value: string | null, shown = value, note?: string): Found[] =>
    value === null
      ? []
      : [
          {
            key,
            label,
            value: shown!,
            ...(note && { note }),
            raw: value,
            current: (form) => key === 'currency' ? currencyInUse(form) : form[key],
            put: (form) => ({ ...form, [key]: value, ...(key === 'currency' && { currencyChosen: true }) }),
            take: (form, before) => (form[key] === value
              ? {
                  ...form,
                  [key]: before ?? (key === 'returnBy' ? undefined : ''),
                  ...(key === 'currency' && { currencyChosen: before !== undefined }),
                }
              : form),
          },
        ];
  const priced = (found: Found): Found => ({
    ...found,
    pricedIn: currency,
    put: (form) => ({
      ...found.put(form),
      currency: currencyInUse(form) ?? '',
    }),
  });
  const amount = (key: Key, label: string, minor: number | null) =>
    minor === null ? [] : field(key, label, text(minor), show(minor)).map(priced);

  const lines = reading.lines.map((line, index): Found => {
    const quantity = line.quantity ?? 1;
    const { unitMinor, lineMinor } = lineAmounts({ ...line, quantity });
    const type = products.find(({ id }) => id === line.productId);
    const check = !isLineConsistent({ ...line, quantity });
    const draft: LineDraft = {
      key: newKey(),
      description: line.description,
      quantity: String(quantity),
      each: text(unitMinor),
      total: text(lineMinor),
      productId: type?.id ?? null,
      ...(line.newType && { newType: line.newType }),
    };
    const found: Found = {
      key: draft.key,
      label: `Line ${index + 1}`,
      value: `${quantity} × ${line.description}`,
      check,
      note: [
        line.quantity === null && 'No quantity shown, so 1',
        unitMinor !== null && lineMinor !== null && `${show(unitMinor)} each, ${show(lineMinor)} in total`,
        check && 'These do not match each other',
        type && `${findByNumbers([line.description], [type]).length > 0 ? 'Type:' : 'Probably the type'} ${describeProduct(type)}`,
      ]
        .filter(Boolean)
        .join('. '),
      put: (form) => ({
        ...form,
        lines: [...form.lines.filter((each) => each.key !== draft.key && !isBlank(each)), draft],
      }),
      take: (form) => {
        const lines = form.lines.filter((each) => each !== draft);
        return { ...form, lines: lines.length ? lines : [emptyLine()] };
      },
    };
    return unitMinor === null && lineMinor === null ? found : priced(found);
  });
  const fees = reading.fees.map(({ name, amountMinor }): Found => {
    const draft = { key: newKey(), name, amount: text(amountMinor) };
    return priced({
      key: draft.key,
      label: name,
      value: show(amountMinor),
      put: (form) => ({ ...form, fees: [...form.fees.filter((fee) => fee.key !== draft.key), draft] }),
      take: (form) => ({ ...form, fees: form.fees.filter((fee) => fee !== draft) }),
    });
  });

  return [
    ...field('seller', 'Seller', reading.seller),
    ...field('orderNumber', 'Order number', reading.orderNumber),
    ...field('purchaseDate', 'Bought on', reading.purchaseDate, reading.purchaseDate && formatDate(reading.purchaseDate)),
    ...field('paymentDate', 'Paid on', reading.paymentDate, reading.paymentDate && formatDate(reading.paymentDate)),
    ...field('returnBy', 'Return by', returnBy || null, returnBy && formatDate(returnBy), reading.returnByNote),
    ...field('billingAddress', 'Billing address', reading.billingAddress),
    ...field('shippingAddress', 'Shipping address', reading.shippingAddress),
    ...field('currency', 'Currency', currency),
    ...lines,
    ...amount('tax', 'Tax', reading.taxMinor),
    ...amount('shipping', 'Shipping', reading.shippingMinor),
    ...fees,
    ...amount('total', 'Total', reading.totalMinor),
  ];
}

/** A new order with all that was found already in it, for a person to go over. */
export const formOf = (reading: OrderDraft, products: readonly Product[]): OrderForm =>
  findIn(reading, products).reduce((form, found) => found.put(form), emptyForm());
