import { Actions, panel } from '@aislop/frontend/parts';
import { useEffect, useRef, useState } from 'preact/hooks';
import { compareInvoice, type Difference, type Invoice, type InvoiceSummary } from '../../shared/invoices.js';
import { formatMoney } from '../../shared/money.js';
import { lineAmounts, type Order } from '../../shared/orders.js';
import { inCurrentHousehold } from '../account-storage.js';
import { api } from '../api.js';
import { SEARCH_AFTER } from '../finder.js';
import { formatDate } from '../format.js';
import { useAction, useDraft } from '../hooks.js';
import { tell } from '../moved.js';
import { usePaged } from '../pages.js';
import { FileList } from '../pictures.js';
import { navigate } from '../router.js';
import { queries, useServer } from '../server.js';
import { Facts, Notice, PendingPage, Problem, Section, useTitle } from '../ui.js';
import { OrderList } from './orders.js';

const addressOf = (paper: string) => `/orders/invoices/${paper}`;
const money = (minor: number | null, currency: string | null) => (minor !== null && currency ? formatMoney(minor, currency) : null);

const InvoiceRows = ({ invoices }: { invoices: readonly InvoiceSummary[] }) => (
  <ul class="lists">
    {invoices.map(({ paper, title, seller, purchaseDate, currency, totalMinor }) => (
      <li key={paper}>
        <a href={addressOf(paper)}>
          <span>
            <b>{title}</b>
            <small class="block">{[seller, purchaseDate && formatDate(purchaseDate)].filter(Boolean).join(' · ')}</small>
          </span>
          {money(totalMinor, currency) && <b>{money(totalMinor, currency)}</b>}
        </a>
      </li>
    ))}
  </ul>
);

/** Above the orders, until somebody has dealt with them. */
export function WaitingInvoices() {
  const { data } = useServer(queries.invoices);
  const waiting = data?.filter(({ state }) => state === 'waiting') ?? [];
  const dismissed = data?.filter(({ state }) => state === 'dismissed') ?? [];
  if (!data?.length) return null;
  return (
    <section class="mb-6">
      {waiting.length > 0 && (
        <>
          <h2>Invoices from papers</h2>
          <InvoiceRows invoices={waiting} />
        </>
      )}
      {dismissed.length > 0 && (
        <details class="mt-3">
          <summary>Dismissed invoices ({dismissed.length})</summary>
          <InvoiceRows invoices={dismissed} />
        </details>
      )}
    </section>
  );
}

function Contents({ invoice: { paper, title, draft, file, url } }: { invoice: Invoice }) {
  const show = (minor: number | null) => money(minor, draft.currency);
  const amount = (minor: number | null) => show(minor) && <span class="block text-right tabular-nums">{show(minor)}</span>;
  return (
    <section class={`${panel} [&>:is(.files,.facts)]:mt-0`} aria-label="Invoice">
      {file && <FileList files={[{ ...file, address: inCurrentHousehold(`/api/invoices/${paper}/file`), caption: file.name }]} />}
      {url && <p class="m-0"><a href={url}>Open “{title}” in papers</a></p>}
      <ul>
        {draft.lines.map(({ description, quantity, lineMinor }, index) => (
          <li key={index} class="flex justify-between gap-3 border-t border-line py-2">
            <span class="min-w-0 wrap-anywhere">{quantity && quantity > 1 ? `${quantity} × ` : ''}{description}</span>
            {show(lineMinor) && <span class="tabular-nums">{show(lineMinor)}</span>}
          </li>
        ))}
      </ul>
      <Facts
        facts={[
          ['Seller', draft.seller],
          ['Order number', draft.orderNumber],
          ['Bought', draft.purchaseDate && formatDate(draft.purchaseDate)],
          ['Tax', amount(draft.taxMinor)],
          ['Shipping', amount(draft.shippingMinor)],
          ...draft.fees.map(({ name, amountMinor }) => [name, amount(amountMinor)] as const),
          ['Total', amount(draft.totalMinor)],
        ]}
      />
    </section>
  );
}

function ChooseOrder({ invoice: { paper, likely } }: { invoice: Invoice }) {
  const [text, setText] = useState('');
  const [words, setWords] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setWords(text.trim()), SEARCH_AFTER);
    return () => clearTimeout(timer);
  }, [text]);
  const { rows, more, error } = usePaged(`invoice orders:${words}`, queries.ordersWith(words), false);
  const address = (id: number) => `${addressOf(paper)}/${id}`;
  const others = words ? rows : rows?.filter(({ id }) => !likely.some((order) => order.id === id));
  return (
    <Section title="Existing order">
      <input
        class="mt-2 w-full" type="search" aria-label="Search orders" placeholder="Seller, number or item" autocomplete="off" value={text}
        onInput={(event) => setText(event.currentTarget.value)}
      />
      <Problem text={error} />
      {!words && likely.length > 0 && (
        <>
          <h3 class="mt-4 mb-0">Likely</h3>
          <OrderList orders={likely} address={address} />
        </>
      )}
      {others && others.length > 0 && (
        <>
          {!words && likely.length > 0 && <h3 class="mt-4 mb-0">All others</h3>}
          <OrderList orders={others} address={address} />
          {more}
        </>
      )}
      {rows?.length === 0 && <p class="empty">{words ? `Nothing matches “${words}”.` : 'No orders yet.'}</p>}
    </Section>
  );
}

export function InvoicePage({ paper }: { paper: string }) {
  const { data: invoice, error: loadError } = useServer(queries.invoice(paper));
  const { busy, error, run } = useAction();
  const existing = useRef<HTMLDivElement>(null);
  useTitle(invoice?.title ?? 'Invoice');
  if (!invoice) return <PendingPage error={loadError} />;
  const { title, state } = invoice;
  const dismiss = () => run(async () => {
    await api.dismissInvoice(paper);
    const undo = () => {
      tell(undefined);
      void api.restoreInvoice(paper).catch(() => tell({ text: `“${title}” was not put back.`, tone: 'bad', stays: true }));
    };
    tell({ text: `“${title}” is dismissed.`, tone: 'good', undo });
    navigate('/orders', { replace: true });
  });
  const putBack = () => run(async () => {
    await api.restoreInvoice(paper);
    tell(undefined);
  });
  return (
    <main>
      <p class="eyebrow">Invoice</p>
      <h1>{title}</h1>
      <Problem text={error} reveal />
      <Actions class="mt-4">
        {state === 'paired' && <a class="button primary" href={`/orders/${invoice.order}`}>Open its order</a>}
        {state === 'dismissed' && (
          <>
            <b>Dismissed</b>
            <button type="button" class="primary" disabled={busy} onClick={putBack}>Put back</button>
          </>
        )}
        {state === 'waiting' && (
          <>
            <a class="button primary" href={`${addressOf(paper)}/new`}>New order</a>
            <button type="button" class="fold:hidden" onClick={() => existing.current?.scrollIntoView()}>Existing order</button>
            <button type="button" disabled={busy} onClick={dismiss}>Dismiss</button>
          </>
        )}
      </Actions>
      <div class={`mt-4 grid grid-cols-1 items-start gap-6 ${state === 'waiting' ? 'fold:grid-cols-2' : ''}`}>
        <Contents invoice={invoice} />
        {state === 'waiting' && <div ref={existing} class="min-w-0 scroll-mt-4 [&_section]:mt-0"><ChooseOrder invoice={invoice} /></div>}
      </div>
    </main>
  );
}

const LABELS = {
  seller: 'Seller', orderNumber: 'Order number', purchaseDate: 'Bought', paymentDate: 'Paid', taxMinor: 'Tax', shippingMinor: 'Shipping', totalMinor: 'Total',
} as const;

/** What a difference is about, and how it is on each side. */
function describe(each: Difference, currency: string | null): { label: string; order: string; invoice: string } {
  const text = (value: string | null, field?: string) => (value && field?.endsWith('Date') ? formatDate(value) : value ?? '');
  const line = (one: { quantity: number | null; unitMinor: number | null; lineMinor: number | null }) => {
    const { lineMinor } = lineAmounts(one);
    return [`${one.quantity ?? 1} ×`, money(one.unitMinor, currency), lineMinor !== null && `= ${money(lineMinor, currency)}`].filter(Boolean).join(' ');
  };
  switch (each.kind) {
    case 'text': return { label: LABELS[each.field], order: text(each.order, each.field), invoice: text(each.invoice, each.field) };
    case 'currency': return { label: 'Currency', order: each.order ?? '', invoice: each.invoice };
    case 'amount': return { label: LABELS[each.field], order: money(each.order, currency) ?? '', invoice: money(each.invoice, currency) ?? '' };
    case 'line': return { label: each.order.description, order: line(each.order), invoice: line({ ...each.invoice, quantity: each.invoice.quantity ?? each.order.quantity }) };
    case 'new line': return { label: each.invoice.description, order: '', invoice: line(each.invoice) };
    case 'new fee': return { label: each.invoice.name, order: '', invoice: money(each.invoice.amountMinor, currency) ?? '' };
  }
}

const side = 'grid min-h-touch cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 rounded-md border-2 border-line px-3 py-2 wrap-anywhere has-checked:border-ink has-focus-visible:outline-3 has-focus-visible:outline-ink';
const dot = 'm-0 size-5 min-h-0! accent-ink';

function Sides({ each, currency, chosen, onChoose }: { each: Difference; currency: string | null; chosen: boolean; onChoose: (invoice: boolean) => void }) {
  const { label, order, invoice } = describe(each, currency);
  return (
    <fieldset class="m-0 min-w-0 border-0 p-0">
      <legend class="mb-1 p-0 font-semibold wrap-anywhere">{label}</legend>
      <div class="grid grid-cols-2 gap-2">
        {([['Order', order, false], ['Invoice', invoice, true]] as const).map(([name, value, isInvoice]) => (
          <label key={name} class={side}>
            <input class={dot} type="radio" name={each.key} checked={chosen === isInvoice} onChange={() => onChoose(isInvoice)} />
            <span><small class="block">{name}</small>{value}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** What pairing would change. The order keeps its own side unless the person takes the other. */
export function PairPage({ paper, id }: { paper: string; id: number }) {
  const { data: invoice, error: invoiceError } = useServer(queries.invoice(paper));
  const { data: order, error: orderError } = useServer(queries.order(id));
  useTitle('Pair the invoice');
  if (!invoice || !order) return <PendingPage error={invoiceError ?? orderError} />;
  if (invoice.state === 'paired') return <PendingPage error="This invoice already belongs to an order." />;
  return <Pair key={`${order.version}:${invoice.sentAt}`} invoice={invoice} order={order} />;
}

function Pair({ invoice, order }: { invoice: Invoice; order: Order }) {
  const { paper, draft, sentAt, title } = invoice;
  const [use, setUse] = useState<readonly string[]>([]);
  const [requestId] = useDraft('pair request', crypto.randomUUID());
  const { busy, error, run } = useAction();
  const { filled, differing, otherCurrency } = compareInvoice(order, draft);
  const currency = order.currency ?? draft.currency;
  const isExtra = ({ kind }: Difference) => kind === 'new line' || kind === 'new fee';
  const [sides, extras] = [differing.filter((each) => !isExtra(each)), differing.filter(isExtra)];
  const choose = (key: string, isUsed: boolean) => setUse((before) => (isUsed ? [...before.filter((each) => each !== key), key] : before.filter((each) => each !== key)));
  const pair = () => run(async () => {
    await api.pairInvoice(paper, { order: order.id, version: order.version!, sentAt, use: [...use] }, requestId);
    navigate(`/orders/${order.id}`, { replace: true });
  });
  return (
    <main>
      <p class="eyebrow">Pair the invoice</p>
      <h1>{title}</h1>
      <p>
        <a href={`/orders/${order.id}`}>{[order.seller ?? 'Order', order.orderNumber, order.purchaseDate && formatDate(order.purchaseDate)].filter(Boolean).join(' · ')}</a>
      </p>
      {otherCurrency && <Notice tone="warn">The order is in {order.currency} and the invoice in {draft.currency}. The prices of the order stay as they are.</Notice>}
      {sides.length > 0 && (
        <Section title="Different">
          <div class={`${panel} mt-2`}>
            {sides.map((each) => <Sides key={each.key} each={each} currency={currency} chosen={use.includes(each.key)} onChoose={(isInvoice) => choose(each.key, isInvoice)} />)}
          </div>
        </Section>
      )}
      {extras.length > 0 && (
        <Section title="Only on the invoice">
          <div class={`${panel} mt-2`}>
            {extras.map((each) => {
              const { label, invoice: value } = describe(each, currency);
              return (
                <label key={each.key} class="grid min-h-touch grid-cols-[auto_minmax(0,1fr)] items-center gap-3 wrap-anywhere">
                  <input class={dot} type="checkbox" checked={use.includes(each.key)} onChange={(event) => choose(each.key, event.currentTarget.checked)} />
                  <span>Add {label}<small class="block">{value}</small></span>
                </label>
              );
            })}
          </div>
        </Section>
      )}
      {filled.length > 0 && (
        <Section title="Filled in">
          <Facts facts={filled.map((each) => {
            const { label, invoice: value } = describe(each, currency);
            return [label, value] as const;
          })} />
        </Section>
      )}
      <Problem text={error} reveal />
      <div class="buttons sticky">
        <button type="button" class="primary wide" disabled={busy} onClick={pair}>Pair</button>
      </div>
    </main>
  );
}
