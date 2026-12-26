import type { Thing } from '../../shared/types.js';
import { formatMoney } from '../../shared/money.js';
import { checkTotal, landedUnitMinor, type Order, type OrderLine } from '../../shared/orders.js';
import { describeProduct } from '../../shared/products.js';
import { api } from '../api.js';
import { ThingPicker } from '../finder.js';
import { formatDate } from '../format.js';
import { useAction, useLive } from '../hooks.js';
import { prepareReceipt } from '../receipt-reader.js';
import { navigate } from '../router.js';
import { Arrived, Facts, Notice, Problem, Section, Tag, useTitle } from '../ui.js';
import { WrongTotal } from './order-form.js';

type Act = (work: () => Promise<unknown>) => Promise<void>;

/** With a thing, asks which line it belongs to. */
export function OrderPage({ id, link }: { id: number; link: string | null }) {
  const { data: order, error: loadError, reload } = useLive(() => api.order(id), [id]);
  const { busy, error, run } = useAction();
  const title = order?.seller ?? 'Order';
  useTitle(title);
  if (!order) return <main>{loadError && <Problem text={loadError} />}</main>;

  const act: Act = (work) =>
    run(async () => {
      await work();
      await reload();
    });
  const show = (minor: number | null) => (minor === null || !order.currency ? null : formatMoney(minor, order.currency));
  const check = checkTotal(order);
  const remove = () => {
    if (!confirm('Delete this order and its files? What has arrived stays in the inventory.')) return;
    void run(async () => {
      await api.removeOrder(id, order.deleteVersion);
      navigate('/orders', { replace: true });
    });
  };

  return (
    <main>
      <p class="eyebrow">Order</p>
      <h1>{title}</h1>
      <Facts
        facts={[
          ['Order number', order.orderNumber],
          ['Bought', order.purchaseDate && formatDate(order.purchaseDate)],
          ['Paid', order.paymentDate && formatDate(order.paymentDate)],
          ['Shipping address', order.shippingAddress && <span class="address">{order.shippingAddress}</span>],
          ['Billing address', order.billingAddress && <span class="address">{order.billingAddress}</span>],
        ]}
      />
      <Problem text={error} />
      {link && <Notice tone="warn">Which line does {link} belong to?</Notice>}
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
            ['Tax', show(order.taxMinor)],
            ['Shipping', show(order.shippingMinor)],
            ...order.fees.map(({ name, amountMinor }) => [name, show(amountMinor)] as const),
            ['Total', show(order.totalMinor)],
          ]}
        />
        {check?.result === 'wrong' && <WrongTotal {...check} show={(minor) => show(minor) ?? ''} />}
      </Section>
      <Files order={order} busy={busy} act={act} />
      <div class="buttons">
        <a class="button" href={`/orders/${id}/edit`}>
          Edit
        </a>
        <button type="button" class="danger" disabled={busy} onClick={remove}>
          Delete the order
        </button>
      </div>
    </main>
  );
}

interface LineProps {
  order: Order;
  line: OrderLine;
  link: string | null;
  busy: boolean;
  act: Act;
  show: (minor: number | null) => string | null;
}

function Line({ order, line, link, busy, act, show }: LineProps) {
  const { id, description, quantity, product, received, arrivals } = line;
  const isOpen = received < quantity;
  const each = show(line.unitMinor);
  const landed = show(landedUnitMinor(order, line));
  const connect = (thing: string) =>
    act(async () => {
      await api.link(order.id, id, thing);
      if (link) navigate(`/orders/${order.id}`, { replace: true });
    });
  const problemOf = (thing: Thing) => {
    if (thing.type !== 'asset') return { text: 'Only an asset can be linked.' };
    return arrivals.some(({ code }) => code === thing.code) ? { text: 'It is already linked to this line.' } : null;
  };
  const unlink = ({ code, name, type, quantity: added }: OrderLine['arrivals'][number]) => {
    const question = type === 'consumable' ? `Take the ${added} that arrived out of ${name} again?` : `Unlink ${name} (${code}) from this order?`;
    if (confirm(question)) void act(() => api.unlink(order.id, id, code, added));
  };
  return (
    <li>
      <h3>{description}</h3>
      {product && (
        <p>
          <a href={`/types/${product.id}`}>{describeProduct(product)}</a>
        </p>
      )}
      <p>
        {quantity} × {each ?? 'no price'}
        {each && ` = ${show(line.lineMinor)}`}
        {landed && landed !== each && <small class="landed">{landed} each with its share of tax, shipping and other fees</small>}
      </p>
      <Arrived received={received} quantity={quantity} />
      {isOpen && link && (
        <button type="button" class="primary wide" disabled={busy} onClick={() => connect(link)}>
          Link {link} here
        </button>
      )}
      {isOpen && !link && (
        <>
          <div class="buttons">
            <a class="button primary" href={`/orders/${order.id}/receive/${id}`}>
              Receive
            </a>
          </div>
          <details>
            <summary>Link something you already have</summary>
            <ThingPicker camera label="Code, name or serial number" check={problemOf} onPick={(thing) => connect(thing.code)} />
          </details>
        </>
      )}
      {arrivals.length > 0 && (
        <ul class="arrivals" aria-label="Arrived">
          {arrivals.map((arrival) => (
            <li key={arrival.code}>
              <a href={`/${arrival.code}`}>
                <Tag code={arrival.code} /> {arrival.name}
                <small>{arrival.type === 'consumable' ? `${arrival.quantity} added` : arrival.serialNumber || 'No serial number'}</small>
              </a>
              <button type="button" class="link" disabled={busy} aria-label={`Unlink ${arrival.code}`} onClick={() => unlink(arrival)}>
                Unlink
              </button>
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
      {order.files.length > 0 && (
        <ul class="files">
          {order.files.map(({ id, name, contentType }) => (
            <li key={id}>
              <a href={`/api/orders/${order.id}/files/${id}`} target="_blank" rel="noreferrer">
                {contentType.startsWith('image/') ? (
                  <img src={`/api/orders/${order.id}/files/${id}`} alt={name} loading="lazy" />
                ) : (
                  <span class="document">PDF</span>
                )}
                <small>{name}</small>
              </a>
              <button
                type="button"
                class="link"
                disabled={busy}
                aria-label={`Delete ${name}`}
                onClick={() => confirm(`Delete ${name}?`) && void act(() => api.detachFromOrder(order.id, id))}
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
      <div class="buttons">
        <label class="button">
          Add a file
          <input
            type="file"
            accept="image/*,application/pdf"
            multiple
            disabled={busy}
            onChange={async (event) => {
              const input = event.currentTarget;
              const chosen = [...(input.files ?? [])];
              await act(async () => {
                for (const file of chosen) {
                  const receipt = await prepareReceipt(file);
                  await api.attachToOrder(order.id, receipt.name, receipt.file);
                }
              });
              input.value = '';
            }}
          />
        </label>
      </div>
    </Section>
  );
}
