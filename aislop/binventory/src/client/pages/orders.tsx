import { formatMoney } from '../../shared/money.js';
import { api } from '../api.js';
import { formatDate } from '../format.js';
import { usePaged } from '../pages.js';
import { queries, useOnce } from '../server.js';
import { Arrived, Name, Notice, Problem, useTitle } from '../ui.js';

/** With a thing, chooses the order that it came from. */
export function OrdersPage({ link }: { link: string | null }) {
  useTitle('Orders');
  const { rows: orders, more, error } = usePaged('orders', queries.orders);
  const { data: thing } = useOnce([link], link !== null && (async () => (await api.detail(link)).thing));
  return (
    <main>
      <h1>Orders</h1>
      {link ? (
        <Notice tone="warn">Which order did {thing ? <Name of={thing} /> : link} come from?</Notice>
      ) : (
        <>
          <p>Purchase orders and receipts, and how much of them has arrived.</p>
          <div class="buttons">
            <a class="button primary" href="/orders/new">
              Add an order
            </a>
          </div>
        </>
      )}
      <Problem text={error} />
      {orders && orders.length > 0 && (
        <ul class="lists orders">
          {orders.map(({ id, seller, orderNumber, purchaseDate, currency, totalMinor, description, lines, quantity, received }) => (
            <li key={id}>
              <a href={`/orders/${id}${link ? `?link=${link}` : ''}`}>
                <span>
                  <b>{description}</b>
                  {lines > 1 && <small class="block"> and {lines - 1} more</small>}
                  <small class="block">
                    {[seller, orderNumber, purchaseDate && formatDate(purchaseDate)].filter(Boolean).join(' · ')}
                  </small>
                  <Arrived received={received} quantity={quantity} />
                </span>
                {totalMinor !== null && currency && <b>{formatMoney(totalMinor, currency)}</b>}
              </a>
            </li>
          ))}
        </ul>
      )}
      {orders?.length === 0 && <p class="empty">No orders yet.</p>}
      {more}
    </main>
  );
}
