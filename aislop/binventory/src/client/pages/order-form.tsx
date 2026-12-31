import { useState } from 'preact/hooks';
import { formatMoney } from '../../shared/money.js';
import { checkTotal, orderDescription, retailNumbers, sumOf } from '../../shared/orders.js';
import { describeProduct, findByNumbers } from '../../shared/products.js';
import type { Product } from '../../shared/types.js';
import { api } from '../api.js';
import { CurrencySelect } from '../currency.js';
import { useAction, useDraft } from '../hooks.js';
import { useReloadLoss } from '../reload.js';
import { useOnce } from '../server.js';
import { Icon } from '../icons.js';
import { tell } from '../moved.js';
import { amountsOf, changeLine, emptyFee, emptyForm, emptyLine, formOf, toForm, toInput, typeIn, type LineDraft, type OrderForm } from '../order-draft.js';
import { ReceiptReader, type ReceiptFile } from '../receipt-reader.js';
import { ReturnDateField } from '../return-checks.js';
import { navigate } from '../router.js';
import { NewTypeDialog } from '../type-form.js';
import { Field, Notice, PendingPage, Problem, useTitle } from '../ui.js';

const AMOUNT = { type: 'text', inputMode: 'decimal', autocomplete: 'off', placeholder: '0.00', pattern: '-?[0-9., ]*' } as const;

/** With the number of a paper, a new order starts with what its invoice says. */
export function OrderFormPage({ id, paper }: { id: number | null; paper?: string }) {
  const { data, error } = useOnce(
    ['order', id, paper],
    async () => {
      const products = await api.products();
      if (!paper) return { products, form: id === null ? emptyForm() : toForm(await api.order(id)) };
      const { draft, state } = await api.invoice(paper);
      if (state === 'paired') throw new Error('This invoice already belongs to an order.');
      return { products, form: formOf(draft, products) };
    },
  );
  useTitle(id === null ? 'Add an order' : 'Edit the order');
  if (!data) return <PendingPage error={error} />;
  return <EditOrder id={id} initial={data.form} products={data.products} invoice={paper} />;
}

interface EditOrderProps {
  id: number | null;
  initial: OrderForm;
  products: Product[];
  /** The invoice that a new order is made from. It brings its own file. */
  invoice: string | undefined;
}

function EditOrder({ id, initial, products: known, invoice }: EditOrderProps) {
  const [form, setForm] = useDraft('order', initial);
  const [requestId] = useDraft('new order request', crypto.randomUUID());
  const [products, setProducts] = useState(known);
  const [untyped, setUntyped] = useState<LineDraft>();
  const [receipt, setReceipt] = useState<ReceiptFile>();
  const [reading, setReading] = useState(false);
  const { busy, error, run } = useAction();
  useReloadLoss(!!(receipt || reading) && !busy && 'the receipt file');
  const change = (next: Partial<OrderForm>) => setForm((before) => ({ ...before, ...next }));
  const save = () =>
    run(async () => {
      const input = toInput(form);
      const saved = await (id !== null ? api.updateOrder(id, input, requestId) : invoice ? api.orderFromInvoice(invoice, input, requestId) : api.createOrder(input, requestId));
      if (receipt) {
        await api.attachToOrder(saved.id, receipt.name, receipt.file).catch(() => {
          tell({ text: 'The order is saved, but the file was not. You can add it again on its page.', tone: 'bad', stays: true });
        });
      }
      navigate(`/orders/${saved.id}`, { replace: true });
    });

  const input = (key: 'seller' | 'orderNumber') => (
    <input type="text" autocomplete="off" value={form[key]} onInput={(event) => change({ [key]: event.currentTarget.value })} />
  );
  const date = (key: 'purchaseDate' | 'paymentDate') => (
    <input type="date" value={form[key]} onInput={(event) => change({ [key]: event.currentTarget.value })} />
  );
  const address = (key: 'billingAddress' | 'shippingAddress') => (
    <textarea rows={3} value={form[key]} onInput={(event) => change({ [key]: event.currentTarget.value })} />
  );
  const amount = (key: 'tax' | 'shipping' | 'total') => (
    <input {...AMOUNT} value={form[key]} onInput={(event) => change({ [key]: event.currentTarget.value })} />
  );
  const updateLine = (key: string, next: Partial<LineDraft>) =>
    setForm((before) => ({ ...before, lines: before.lines.map((line) => (line.key === key ? changeLine(before, line, next) : line)) }));
  const updateFee = (key: string, next: { name?: string; amount?: string }) =>
    setForm((before) => ({ ...before, fees: before.fees.map((fee) => (fee.key === key ? { ...fee, ...next } : fee)) }));

  return (
    <main>
      <h1>{id === null ? 'Add an order' : 'Edit the order'}</h1>
      {id === null && !invoice && <p>A purchase order or a receipt. What is on it counts as yours only after you receive it.</p>}
      <form
        class="form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!reading) void save();
        }}
      >
        {id === null && !invoice && <ReceiptReader form={form} products={products} onChange={setForm} onFile={setReceipt} onReading={setReading} saving={busy} />}
        <div class="pair">
          <Field label="Seller">{input('seller')}</Field>
          <Field label="Order number">{input('orderNumber')}</Field>
        </div>
        <div class="pair">
          <Field label="Bought on">{date('purchaseDate')}</Field>
          <Field label="Paid on">{date('paymentDate')}</Field>
        </div>
        <ReturnDateField date={form.returnBy} onChange={(returnBy) => change({ returnBy })} />

        <h2>Lines</h2>
        {form.lines.map((line, index) => (
          <LineFields
            key={line.key}
            line={line}
            number={index + 1}
            products={products}
            onChange={(next) => updateLine(line.key, next)}
            onNewType={() => setUntyped(line)}
            {...(form.lines.length > 1 && { onRemove: () => change({ lines: form.lines.filter((each) => each !== line) }) })}
          />
        ))}
        <button type="button" onClick={() => change({ lines: [...form.lines, emptyLine()] })}>
          Add a line
        </button>

        <h2>Costs</h2>
        <div class="pair">
          <Field label="Tax">{amount('tax')}</Field>
          <Field label="Shipping">{amount('shipping')}</Field>
        </div>
        {form.fees.map((fee) => (
          <div key={fee.key} class="grid grid-cols-[1.6fr_1fr_auto] items-end gap-2 [&>.field]:min-w-0">
            <Field label="Other fee">
              <input
                type="text"
                autocomplete="off"
                required
                value={fee.name}
                onInput={(event) => updateFee(fee.key, { name: event.currentTarget.value })}
              />
            </Field>
            <Field label="Amount">
              <input {...AMOUNT} required value={fee.amount} onInput={(event) => updateFee(fee.key, { amount: event.currentTarget.value })} />
            </Field>
            <button type="button" onClick={() => change({ fees: form.fees.filter((each) => each !== fee) })}>
              <Icon name="close" label={`Remove ${fee.name || 'this fee'}`} />
            </button>
          </div>
        ))}
        <p>
          <button type="button" class="link" onClick={() => change({ fees: [...form.fees, emptyFee()] })}>
            Add another fee or a discount
          </button>
          {form.fees.length > 0 && <small> A discount is below zero, such as -5.00.</small>}
        </p>
        <div class="money">
          <Field label="Total">{amount('total')}</Field>
          <CurrencySelect optional value={form.currency} onChange={(currency) => change({ currency, currencyChosen: true })} />
        </div>
        <TotalCheck form={form} />

        <h2>Addresses</h2>
        <Field label="Shipping address">{address('shippingAddress')}</Field>
        <Field label="Billing address" hint="Addresses are shown only here and on the page of the order.">
          {address('billingAddress')}
        </Field>
        <Problem text={error} reveal />
        <div class="buttons sticky">
          <button type="submit" class="primary wide" disabled={busy || reading}>
            Save the order
          </button>
        </div>
      </form>
      {untyped && (
        <NewTypeDialog
          initial={typeIn(untyped.description, products, untyped.newType)}
          onChosen={(product) => {
            setProducts((before) => [...before.filter((each) => each.id !== product.id), product]);
            updateLine(untyped.key, { productId: product.id });
          }}
          onClose={() => setUntyped(undefined)}
        />
      )}
    </main>
  );
}

interface LineProps {
  line: LineDraft;
  number: number;
  products: Product[];
  onChange: (change: Partial<LineDraft>) => void;
  onNewType: () => void;
  onRemove?: () => void;
}

function SuggestedType({ line, products, onChange }: Pick<LineProps, 'line' | 'products' | 'onChange'>) {
  const codes = retailNumbers(line);
  if (!codes.length) return null;
  const matches = findByNumbers(codes, products);
  if (matches.length !== 1) return null;
  const { product } = matches[0]!;
  return (
    <button type="button" class="link" onClick={() => onChange({ productId: product.id })}>
      Use {describeProduct(product)}
    </button>
  );
}

const LineFields = ({ line, number, products, onChange, onNewType, onRemove }: LineProps) => (
  <fieldset class="mx-0 my-4 min-w-0 rounded-md border border-line px-4 pt-0 pb-4">
    <legend class="-ml-2 px-2 font-semibold">Line {number}</legend>
    <Field label="Description">
      <textarea
        rows={2} required value={line.description}
        onInput={(event) => onChange({ description: event.currentTarget.value })}
        onBlur={() => {
          const description = orderDescription(line.description);
          if (description !== line.description) onChange({ description });
        }}
      />
    </Field>
    <div class="grid grid-cols-[4.5rem_1fr_1fr] gap-3 [&>.field]:min-w-0">
      <Field label="Quantity">
        <input
          type="text"
          inputMode="numeric"
          pattern="[1-9][0-9]*"
          title="A whole number"
          required
          value={line.quantity}
          onInput={(event) => onChange({ quantity: event.currentTarget.value })}
        />
      </Field>
      <Field label="Each">
        <input {...AMOUNT} value={line.each} onInput={(event) => onChange({ each: event.currentTarget.value })} />
      </Field>
      <Field label="Line total">
        <input {...AMOUNT} value={line.total} onInput={(event) => onChange({ total: event.currentTarget.value })} />
      </Field>
    </div>
    <div class="beside">
      <Field label="Type">
        <select
          value={String(line.productId ?? '')}
          onChange={(event) => onChange({ productId: Number(event.currentTarget.value) || null })}
        >
          <option value="">Not one of my types</option>
          {products.map((product) => (
            <option key={product.id} value={String(product.id)}>
              {describeProduct(product)}
            </option>
          ))}
        </select>
      </Field>
      <button type="button" aria-label={`New type for line ${number}`} onClick={onNewType}>
        New type
      </button>
    </div>
    {!line.productId && <SuggestedType line={line} products={products} onChange={onChange} />}
    {onRemove && (
      <button type="button" class="link" onClick={onRemove}>
        Remove this line
      </button>
    )}
  </fieldset>
);

function TotalCheck({ form }: { form: OrderForm }) {
  if (!form.currency) {
    const priced = form.tax || form.shipping || form.total || form.fees.length || form.lines.some((line) => line.each || line.total);
    return priced ? <Notice tone="warn">Choose the currency of the prices.</Notice> : null;
  }
  const amounts = amountsOf(form);
  const show = (minor: number) => formatMoney(minor, form.currency);
  const sum = sumOf(amounts);
  const total = amounts.totalMinor;
  if (sum === null) return total === null ? null : <p><small>A line has no price, so the total cannot be checked.</small></p>;
  if (total === null) return <p><small>Everything together is {show(sum)}.</small></p>;
  const check = checkTotal(amounts);
  if (check?.result === 'wrong') return <WrongTotal {...check} show={show} />;
  return (
    <Notice tone="good">
      {check?.result === 'right'
        ? 'Lines, tax, shipping and other fees add up to the total.'
        : 'The prices include the tax. Lines, shipping and other fees add up to the total.'}
    </Notice>
  );
}

export const WrongTotal = ({ sum, total, show }: { sum: number; total: number; show: (minor: number) => string }) => (
  <Notice tone="warn">
    Lines, tax, shipping and other fees add up to {show(sum)}, but the total is {show(total)}. That is {show(Math.abs(total - sum))}{' '}
    {total > sum ? 'more' : 'less'}.
  </Notice>
);
