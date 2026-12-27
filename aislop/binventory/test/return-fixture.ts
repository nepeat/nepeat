import type { Order, OrderInput } from '../src/shared/orders.js';
import type { Thing } from '../src/shared/types.js';
import type { TestApp } from './helpers.js';

export const purchase: OrderInput = {
  seller: 'Willow Audio',
  orderNumber: 'DEMO-204',
  purchaseDate: '2026-12-18',
  paymentDate: null,
  billingAddress: null,
  shippingAddress: null,
  currency: 'USD',
  taxMinor: null,
  shippingMinor: null,
  totalMinor: null,
  fees: [],
  lines: [{ description: 'Studio monitors', quantity: 4, unitMinor: 8500, lineMinor: null, productId: null }],
};

export async function bought(app: TestApp, returnBy?: string) {
  const response = await app.send('POST', '/api/orders', { ...purchase, returnBy });
  if (!response.ok) throw new Error(await response.text());
  const order = await response.json() as Order;
  const path = `/api/orders/${order.id}`;
  const line = `${path}/lines/${order.lines[0]!.id}`;
  const read = () => app.get<Order>(path);
  const change = (date?: string | null) => app.send('PUT', path, {
    ...purchase, lines: [{ ...purchase.lines[0], id: order.lines[0]!.id }], returnBy: date,
  });
  const receive = async (parent: string, unit: string | number) => {
    const result = await app.send('POST', `${line}/receive`, typeof unit === 'string'
      ? { as: 'asset', name: 'Monitor', serialNumber: unit, parent }
      : { as: 'consumable', name: 'Cables', quantity: unit, parent });
    if (!result.ok) throw new Error(await result.text());
    return result.json() as Promise<Thing>;
  };
  const mark = async (result: string, note?: string, index = 0) => {
    const { arrival, version } = (await read()).checks![index]!;
    return app.send('POST', `${path}/checks`, { arrival, version, result, note });
  };
  return { order, path, line, read, change, receive, mark };
}
