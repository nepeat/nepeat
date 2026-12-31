import { expect, it } from 'vitest';
import { parseAmount, printAmount, shiftEstimate } from '../src/shared/amount.js';
import type { Order } from '../src/shared/orders.js';
import type { Thing } from '../src/shared/types.js';
import { save, startAssistant } from './assistant.js';
import { startApp } from './helpers.js';

it('reads, prints and shifts bounds without manufacturing an exact quantity', () => {
  for (const [text, printed] of [['', ''], ['0', '0'], ['035', '35'], [' > 100 ', '>100'], [' 50 – 100 ', '50-100']] as const) {
    expect(printAmount(parseAmount(text)!)).toBe(printed);
  }
  for (const bad of ['>', '<1', '5-', '-1', '50-50', '100-50', '1.5', '1e3', '>9007199254740992']) expect(parseAmount(bad)).toBeUndefined();
  expect(shiftEstimate('>100', 12)).toBe('>112');
  expect(shiftEstimate('50-100', 12)).toBe('62-112');
  expect(shiftEstimate('50-100', -50)).toBe('0-50');
  expect(shiftEstimate('>3', -4)).toBeUndefined();
  expect(shiftEstimate('>9007199254740991', 1)).toBeUndefined();
});

it('keeps the level through use, counting, undo and edits', async ({ onTestFinished }) => {
  const app = await startApp();
  onTestFinished(() => app.close());
  const bin = await app.add({ type: 'bin', name: 'Spare parts', hideWhenEmpty: true });
  const original = { estimate: '>100', quantity: null, level: 'low' } as const;
  const { id } = await app.add({ name: 'Clips', type: 'consumable', parent: bin.id, ...original });
  const path = '/api/things/' + id;
  expect((await app.send('POST', path + '/pick', { take: 101 })).status).toBe(409);
  expect((await app.thing(bin.id)).hidden).toBeFalsy();
  expect((await app.detail(bin.id)).contents).toMatchObject([original]);
  expect(await app.search('Clips')).toMatchObject([original]);
  expect(await app.get<Thing[]>('/api/things?list=low')).toMatchObject([original]);
  expect(await app.count(bin.id, [id])).toMatchObject({ confirmed: 1 });
  expect(await app.thing(id)).toMatchObject(original);
  const { version } = await app.detail(id);
  expect(await app.act(id, 'pick', { take: 3 })).toMatchObject({ ...original, estimate: '>97' });
  expect((await app.send('PATCH', path, { version, quantity: 24 })).status).toBe(409);
  expect(await app.act(id, 'restock', { add: 3 })).toMatchObject(original);
  const out = await app.act(id, 'pick', { level: 'out' });
  expect(out).not.toHaveProperty('estimate');
  expect((await app.detail(bin.id)).contents).toHaveLength(0);
  expect((await app.thing(bin.id)).hidden).toBe(true);
  expect(await app.act(id, 'stock/undo', { usedAt: out.lastSeenAt })).toMatchObject(original);
  expect((await app.thing(bin.id)).hidden).toBeFalsy();
  for (const [patch, result] of [
    [{ quantity: null, level: 'plenty' }, { ...original, level: 'plenty' }],
    [{ quantity: 0 }, { quantity: 0, level: null }],
    [{ estimate: ' 50 – 100 ' }, { quantity: null, estimate: '50-100', level: 'plenty' }],
    [{ quantity: 12 }, { quantity: 12, level: null }],
    [{ estimate: '>2' }, { quantity: null, estimate: '>2', level: 'plenty' }],
    [{ estimate: null }, { quantity: null, level: 'plenty' }],
  ] as const) {
    expect((await app.send('PATCH', path, patch)).ok).toBe(true);
    const thing = await app.thing(id);
    expect(thing).toMatchObject(result);
    if (!('estimate' in result)) expect(thing).not.toHaveProperty('estimate');
  }
});

it('rejects mixed, invalid and non-consumable amounts', async ({ onTestFinished }) => {
  const app = await startApp();
  onTestFinished(() => app.close());
  for (const patch of [{ type: 'asset' }, { quantity: 5 }, { estimate: '200' }, { level: 'out' },
    { food: true, lots: [{ quantity: 5, number: 'A', date: '', kind: 'best_by' }] }]) {
    const response = await app.send('POST', '/api/things', { name: 'Clips', type: 'consumable', estimate: '>100', ...patch });
    expect([400, 409]).toContain(response.status);
  }
});

it('adds an exact delivery to a range and reverses it on unlink', async ({ onTestFinished }) => {
  const app = await startApp();
  onTestFinished(() => app.close());
  const { id } = await app.add({ name: 'Clips', type: 'consumable', estimate: '50-100', level: 'low' });
  const response = await app.send('POST', '/api/orders', {
    seller: 'Sample Supply', orderNumber: 'F-32', purchaseDate: '2026-01-01', paymentDate: null,
    billingAddress: null, shippingAddress: null, currency: 'USD', taxMinor: null, shippingMinor: null, totalMinor: 1200, fees: [],
    lines: [{ description: 'Clips', quantity: 12, unitMinor: 100, lineMinor: 1200, productId: null }],
  });
  const order = await response.json() as Order;
  const path = `/api/orders/${order.id}/lines/${order.lines[0]!.id}`;
  expect((await app.send('POST', path + '/receive', { as: 'restock', thing: id, quantity: 12 })).ok).toBe(true);
  expect(await app.thing(id)).toMatchObject({ quantity: null, estimate: '62-112', level: 'low' });
  expect((await app.get<Order>('/api/orders/' + order.id)).lines[0]?.received).toBe(12);
  expect((await app.send('PATCH', '/api/things/' + id, { estimate: null })).status).toBe(409);
  expect((await app.send('DELETE', path + '/things/' + id + '?quantity=12')).ok).toBe(true);
  expect(await app.thing(id)).toMatchObject({ quantity: null, estimate: '50-100', level: 'low' });
});

it('returns estimates separately in MCP tools, including history and previews', async ({ onTestFinished }) => {
  const { assistant, close } = await startAssistant();
  onTestFinished(close);
  const { added } = await assistant<{ added: Thing[] }>('add', {
    things: [{ name: 'Binding clips', type: 'consumable', estimate: '>100' }], ...save(),
  });
  const { code } = added[0]!;
  expect(added[0]).not.toHaveProperty('quantity');
  const edits = [{ code, patch: { estimate: '50-100', level: 'low' } }];
  const preview = await assistant<{ digest: string }>('edit', { edits });
  expect(preview).toMatchObject({ edited: [{ from: { estimate: '>100' }, to: { estimate: '50-100' } }] });
  await assistant('edit', { edits, digest: preview.digest, ...save() });
  const result = await assistant<{ things: Thing[] }>('find', { query: 'Binding clips' });
  expect(result.things[0]).toMatchObject({ estimate: '50-100', level: 'low' });
  expect(result.things[0]).not.toHaveProperty('quantity');
  await assistant('stock', { changes: [{ code, take: 2 }], ...save() });
  const seen = await assistant('look', { code });
  expect(seen).toMatchObject({ estimate: '48-98', history: expect.arrayContaining([expect.objectContaining({ take: 2, estimate: '48-98' })]) });
  expect(seen).not.toHaveProperty('quantity');
  await assistant('edit', { edits: [{ code, patch: { quantity: 5 } }], ...save() });
  const exact = await assistant('look', { code });
  expect(exact.quantity).toBe(5);
  expect(exact).not.toHaveProperty('estimate');

  const attributes = [{ name: 'Rough count', type: 'text', value: '>100' }];
  await assistant('edit', { edits: [{ code, patch: { attributes } }], ...save() });
  const old = await assistant<{ attributes: { id: number }[] }>('look', { code });
  const migrate = [{ code, patch: { estimate: '>100', level: 'plenty', attributes: [{ id: old.attributes[0]!.id, value: null }] } }];
  const checked = await assistant<{ digest: string }>('edit', { edits: migrate });
  expect(await assistant('edit', { edits: migrate, digest: checked.digest, ...save() })).toMatchObject({ saved: true });
  expect(await assistant('look', { code })).toMatchObject({ estimate: '>100', level: 'plenty', attributes: [] });
});
