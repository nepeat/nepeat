import { useState } from 'preact/hooks';
import type { Thing } from '../../shared/types.js';
import { formatMoney } from '../../shared/money.js';
import { checkTotal, landedUnitMinor, type Order, type OrderLine } from '../../shared/orders.js';
import { tagged } from '../../shared/names.js';
import { describeProduct } from '../../shared/products.js';
import { inCurrentHousehold } from '../account-storage.js';
import { api } from '../api.js';
import { ask } from '../dialog.js';
import { ThingPicker } from '../finder.js';
import { describeSerial, formatDate } from '../format.js';
import { useAction, usePendingSaves } from '../hooks.js';
import { queries, useOnce, useServer } from '../server.js';
import { prepareReceipt } from '../receipt-reader.js';
import { CheckedArrivals, Deadline, lineCard } from '../return-checks.js';
import { PhotoButton } from '../photo-button.js';
import { FileList } from '../pictures.js';
import { navigate } from '../router.js';
import { Share } from '../share.js';
import { arrival, Arrived, Facts, Name, Notice, PendingPage, Problem, Section, useTitle } from '../ui.js';
import { WrongTotal } from './order-form.js';
import { useSubjectHistory } from './history.js';
import { useMayWrite } from '../rights.js';

type Act = (work: () => Promise<unknown>) => Promise<void>;

/** With a thing, asks which line it belongs to. */
export function OrderPage({ id, link: asked }: { id: number; link: string | null }) {
  const writes = useMayWrite();
  const wanted = writes ? asked : null;
  const { data: order, error: loadError, reload } = useServer(queries.order(id));
  const history = useSubjectHistory(`orders/${id}`);
  const { data: link, error: linkError } = useOnce([wanted], wanted !== null && (async () => (await api.detail(wanted)).thing));
  const { busy, error, run } = useAction();
  const title = order?.seller ?? 'Order';
  useTitle(title);
  if (!order) return <PendingPage error={loadError} />;

  const act: Act = (work) =>
    run(async () => {
      await work();
      await reload();
    });
  const show = (minor: number | null) => (minor === null || !order.currency ? null : formatMoney(minor, order.currency));
  const cost = (minor: number | null) => {
    const amount = show(minor);
    return amount && <span class="block text-right tabular-nums">{amount}</span>;
  };
  const check = checkTotal(order);
  const remove = async () => {
    const note = 'What has arrived stays in the inventory.';
    if (!(await ask({ question: 'Delete this order and its files?', note, yes: 'Delete' }))) return;
    void run(async () => {
      await api.removeOrder(id, order.deleteVersion);
      navigate('/orders', { replace: true });
    });
  };

  return (
    <main>
      <p class="eyebrow">Order</p>
      <header class="share-head">
        <h1>{title}</h1>
        <Share title={title} path={`/orders/${order.id}`} />
        {!wanted && writes && (
          <button type="button" class="primary" onClick={() => navigate(`/orders/${id}/receive`)}>
            Receive
          </button>
        )}
      </header>
      <Facts
        facts={[
          ['Order number', order.orderNumber],
          ['Bought', order.purchaseDate && formatDate(order.purchaseDate)],
          ['Paid', order.paymentDate && formatDate(order.paymentDate)],
          ['Return by', order.returnBy && <Deadline date={order.returnBy} checks={order.checks} />],
          ['Shipping address', order.shippingAddress && <span class="whitespace-pre-line">{order.shippingAddress}</span>],
          ['Billing address', order.billingAddress && <span class="whitespace-pre-line">{order.billingAddress}</span>],
        ]}
      />
      <Problem text={error ?? linkError} reveal />
      {link && (
        <Notice tone="warn">
          Which line does <Name of={link} /> belong to?
        </Notice>
      )}
      <Section title="Lines">
        <ul class="order-lines">
          {order.lines.map((line) => (
            <Line key={line.id} order={order} line={line} link={link} busy={busy} act={act} show={show} />
          ))}
        </ul>
      </Section>
      <Section title="Costs">
        <Facts
          facts={[
            ['Tax', cost(order.taxMinor)],
            ['Shipping', cost(order.shippingMinor)],
            ...order.fees.map(({ name, amountMinor }) => [name, cost(amountMinor)] as const),
            ['Total', cost(order.totalMinor)],
          ]}
        />
        {check?.result === 'wrong' && <WrongTotal {...check} show={(minor) => show(minor) ?? ''} />}
      </Section>
      {writes && <Files order={order} busy={busy} act={act} />}
      {history}
      {writes && <div class="buttons">
        <a class="button" href={`/orders/${id}/edit`}>
          Edit
        </a>
        <button type="button" class="danger" disabled={busy} onClick={remove}>
          Delete the order
        </button>
      </div>}
    </main>
  );
}

interface LineProps {
  order: Order;
  line: OrderLine;
  /** What to link to one of the lines. */
  link: Thing | null | undefined;
  busy: boolean;
  act: Act;
  show: (minor: number | null) => string | null;
}

function LinkPicker({ check, connect }: { check: (thing: Thing) => { text: string } | null; connect: (id: string) => Promise<void> }) {
  const [linking, setLinking] = useState(false);
  return (
    <details name="link-order-line" onToggle={(event) => setLinking(event.currentTarget.open)}>
      <summary>Link something you already have</summary>
      {linking && <ThingPicker camera label="Code, name or serial number" check={check} onPick={(thing) => connect(thing.id)} />}
    </details>
  );
}

function Line({ order, line, link, busy, act, show }: LineProps) {
  const { id, description, quantity, product, received, arrivals } = line;
  const target = (arrival: OrderLine['arrivals'][number]) => `${arrival.id}:${arrival.quantity}`;
  const save = usePendingSaves(`unlink ${id}`, arrivals.map(target));
  const writes = useMayWrite();
  const isOpen = writes && received < quantity;
  const each = show(line.unitMinor);
  const landed = show(landedUnitMinor(order, line));
  const connect = (thing: string) =>
    act(async () => {
      await api.link(order.id, id, thing);
      if (link) navigate(`/orders/${order.id}`, { replace: true });
    });
  const problemOf = (thing: Thing) => {
    if (thing.type !== 'asset') return { text: 'Only an asset can be linked.' };
    return arrivals.some(({ id }) => id === thing.id) ? { text: 'It is already linked to this line.' } : null;
  };
  const unlink = async (arrival: OrderLine['arrivals'][number]) => {
    const { type, quantity: added } = arrival;
    const question = type === 'consumable' ? `Take the ${added} that arrived out of ${tagged(arrival)} again?` : `Unlink ${tagged(arrival)} from this order?`;
    if (!(await ask({ question, yes: type === 'consumable' ? 'Take out' : 'Unlink' }))) return;
    void act(() => save(target(arrival), (key) => api.unlink(order.id, id, arrival.id, added, key)));
  };
  return (
    <li class={lineCard}>
      <h3>{description}</h3>
      {product && (
        <p>
          <a href={`/types/${product.id}`}>{describeProduct(product)}</a>
        </p>
      )}
      <p>
        {quantity} × {each ?? 'no price'}
        {each && ` = ${show(line.lineMinor)}`}
        {landed && landed !== each && <small class="block">{landed} each with its share of tax, shipping and other fees</small>}
      </p>
      <Arrived received={received} quantity={quantity} />
      {isOpen && link && (
        <button type="button" class="primary wide" disabled={busy} onClick={() => connect(link.id)}>
          Link <Name of={link} /> here
        </button>
      )}
      {isOpen && !link && (
        <>
          <div class="buttons">
            <a class="button" href={`/orders/${order.id}/receive/${id}`}>
              Receive with details
            </a>
          </div>
          <LinkPicker check={problemOf} connect={connect} />
        </>
      )}
      {order.returnBy && order.checks ? (
        <CheckedArrivals order={order} line={id} busy={busy} unlink={unlink} />
      ) : arrivals.length > 0 && (
        <ul class="arrivals" aria-label="Arrived">
          {arrivals.map((unit) => (
            <li key={unit.id} class={`${arrival} last:pb-0`}>
              <a href={`/${unit.code}`}>
                <Name of={unit} />
                <small>{unit.type === 'consumable' ? `${unit.quantity} added` : unit.oneOffKind ?? describeSerial(unit)}</small>
              </a>
              {writes && <button type="button" class="link" disabled={busy} aria-label={`Unlink ${unit.name}`} onClick={() => unlink(unit)}>
                Unlink
              </button>}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function Files({ order, busy, act }: { order: Order; busy: boolean; act: Act }) {
  return (
    <Section title="Files">
      <FileList
        files={order.files.map((file) => ({ ...file, address: inCurrentHousehold(`/api/orders/${order.id}/files/${file.id}`), caption: file.name }))}
        busy={busy}
        onDelete={async ({ id, name }) => {
          if (await ask({ question: `Delete ${name}?`, yes: 'Delete' })) void act(() => api.detachFromOrder(order.id, id));
        }}
      />
      <div class="buttons">
        <PhotoButton multiple pdf disabled={busy} onFiles={(chosen) => act(async () => {
          for (const file of chosen) {
            const receipt = await prepareReceipt(file);
            await api.attachToOrder(order.id, receipt.name, receipt.file);
          }
        })}>
          Add a file
        </PhotoButton>
      </div>
      {order.invoices?.map(({ paper, title, url }) => (
        <div key={paper} class="mt-4 flex items-center justify-between gap-3 rounded-md bg-surface px-4 py-2">
          <span class="min-w-0 wrap-anywhere">
            <small class="block">Invoice in papers</small>
            {url ? <a href={url}>{title}</a> : title}
          </span>
          <button
            type="button" class="link" disabled={busy} aria-label={`Unpair ${title}`}
            onClick={async () => {
              const note = 'The order keeps its values. The invoice waits under Orders again, with its file.';
              if (await ask({ question: `Unpair “${title}”?`, note, yes: 'Unpair' })) void act(() => api.unpairInvoice(paper, order.id));
            }}
          >
            Unpair
          </button>
        </div>
      ))}
    </Section>
  );
}
