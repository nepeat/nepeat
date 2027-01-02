import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestCluster } from '../dev/cluster.js';
import { inShared, startHousehold } from '../src/server/households.js';
import { forgetDismissed } from '../src/server/invoices.js';
import { createMetrics } from '../src/server/metrics.js';
import { openDirectory } from '../src/server/directory.js';
import { papersApp, readPapersSettings, trustCluster } from '../src/server/papers.js';
import type { Invoice, InvoiceSummary } from '../src/shared/invoices.js';
import type { Order, OrderInput } from '../src/shared/orders.js';
import { EMAIL, identityOf, MAIN, SERVER, startApp, type TestApp } from './helpers.js';
import { JPEG } from './photos.js';

const pdf = (text = 'an invented invoice') => new Uint8Array(Buffer.from(`%PDF-1.7 ${text}`));
const BILL = {
  title: 'Network cards', kind: 'Bill', seller: 'Example Surplus', number: 'EX-1001', date: '2026-04-02', currency: 'USD', total: '58.00',
  lines: [
    { kind: 'item', name: 'NC-2 network card', quantity: '2 x', unit: '20.00', amount: '40.00' },
    { kind: 'item', name: 'Copper wire', quantity: '3.5 m', unit: null, amount: '10.00' },
    { kind: 'tax', name: 'Sales tax', quantity: null, unit: null, amount: '5.00' },
    { kind: 'shipping', name: 'Post', quantity: null, unit: null, amount: '6.00' },
    { kind: 'discount', name: 'Coupon', quantity: null, unit: null, amount: '-3.00' },
  ],
};
const ME = { issuer: MAIN.issuer, subject: identityOf(EMAIL).subject, email: EMAIL };

let running: TestApp;
let cluster: Awaited<ReturnType<typeof createTestCluster>>;
let server: ReturnType<typeof serve>;
let papers: ReturnType<typeof papersApp>;
let site: ReturnType<TestApp['open']>;

beforeEach(async () => {
  running = await startApp();
  cluster = await createTestCluster();
  await new Promise<void>((resolve) => {
    server = serve({ fetch: cluster.app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolve());
  });
  papers = open();
  site = running.open({ papersUrl: 'https://papers.example.com' });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise((resolve) => server.close(resolve));
  await running.close();
});

const open = () => papersApp({
  db: running.db, files: openDirectory(running.directory), metrics: createMetrics(running.db), providers: [MAIN],
  verify: trustCluster(readPapersSettings({
    PAPERS_ACCOUNT: 'system:serviceaccount:nepeat-papers:papers-api', CLUSTER_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  })!),
});
interface Sending {
  token?: string;
  person?: object | string;
  bytes?: Uint8Array<ArrayBuffer>;
  type?: string;
  query?: string;
}
async function ask(method: 'GET' | 'PUT', paper: string, bill: object = BILL, { token, person = ME, bytes = pdf(), type = 'application/pdf', query = '' }: Sending = {}) {
  const form = new FormData();
  form.set('invoice', JSON.stringify({ file: { name: 'invoice.pdf', type, sha256: createHash('sha256').update(bytes).digest('hex') }, ...bill }));
  form.set('file', new File([bytes], 'x'));
  const headers = {
    authorization: `Bearer ${token ?? await cluster.token()}`,
    'x-person': typeof person === 'string' ? person : Buffer.from(JSON.stringify(person)).toString('base64url'),
  };
  // No request may borrow the household that the test runs in.
  const response = await inShared(() => papers.request(`/invoices/${paper}${query}`, { method, headers, ...(method === 'PUT' && { body: form }) }));
  return { status: response.status, body: await response.json() as { state?: string; order?: number; path?: string; error?: string; households?: object[] } };
}
const send = (paper: string, bill?: object, more?: Sending) => ask('PUT', paper, bill, more);
const state = (paper: string, more?: Sending) => ask('GET', paper, undefined, more);

const post = (path: string, body: unknown = {}, method = 'POST', key?: string) => running.request(path, {
  method, body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...(key && { 'idempotency-key': key }) },
}, site);
const read = async <T>(path: string) => (await running.request(path, {}, site)).json() as Promise<T>;
const waiting = () => read<InvoiceSummary[]>('/api/invoices');
const files = () => running.db.all<{ id: string; order: number | null }>('SELECT id, order_id AS "order" FROM order_files');
const emptyOrder: OrderInput = {
  seller: null, orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null, currency: null,
  taxMinor: null, shippingMinor: null, totalMinor: null, fees: [], lines: [{ description: 'NC-2 network card', quantity: 2, unitMinor: null, lineMinor: null, productId: null }],
};
const addOrder = async (more: Partial<OrderInput> = {}) => (await (await post('/api/orders', { ...emptyOrder, ...more })).json()) as Order;
async function pair(paper: string, order: Order, use: string[] = [], key?: string) {
  const { sentAt } = await read<Invoice>(`/api/invoices/${paper}`);
  return post(`/api/invoices/${paper}/pair`, { order: order.id, version: order.version, sentAt, use }, 'POST', key);
}

describe('who may send', () => {
  it('takes only a fresh token of papers that is meant for this', async () => {
    const wrong = {
      'another account': await cluster.token({ subject: 'system:serviceaccount:nepeat-papers:default' }),
      'another audience': await cluster.token({ audience: 'https://api.anthropic.com' }),
      'another issuer': await cluster.token({ issuer: 'https://elsewhere.example.com' }),
      expired: await cluster.token({ issued: -700, expires: -60 }),
      'too old': await cluster.token({ issued: -7200, expires: 600 }),
      forged: await cluster.token({ forged: true }),
      'no token': 'x.y.z',
    };
    for (const [name, token] of Object.entries(wrong)) {
      expect(await send('1', BILL, { token }), name).toEqual({ status: 401, body: { error: 'Only papers can send invoices' } });
      expect((await state('1', { token })).status, name).toBe(401);
    }
    expect(await waiting()).toEqual([]);
    expect(await files()).toEqual([]);
    expect((await send('1')).status).toBe(200);
  });

  it('refuses a session of a person, and offers nothing else', async () => {
    const response = await papers.request('/invoices/1', { headers: { cookie: (await running.db.first<{ id: string }>('SELECT token_hash AS id FROM sessions'))!.id } });
    expect(response.status).toBe(401);
    const headers = { authorization: `Bearer ${await cluster.token()}`, 'x-person': Buffer.from(JSON.stringify(ME)).toString('base64url') };
    for (const path of ['/api/orders', '/orders', '/invoices', '/healthz', '/api/session']) expect((await papers.request(path, { headers })).status, path).toBe(404);
    expect((await papers.request('/invoices/1', { method: 'DELETE', headers })).status).toBe(404);
    // And the site for people knows nothing of such a token.
    expect((await site.request('/api/orders', { headers })).status).toBe(401);
  });

  it('follows a new key of the cluster, and says so when the cluster does not answer', async () => {
    expect((await send('1')).status).toBe(200);
    await cluster.replaceKey();
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 31_000);
    // The check of a token has a clock of its own, which stays.
    const token = (ahead = 31) => cluster.token({ issued: -ahead, expires: 600 - ahead });
    expect((await send('1', BILL, { token: await token() })).status).toBe(200);
    const asked = cluster.state.asked;
    for (let i = 0; i < 5; i++) await send('1', BILL, { token: await cluster.token({ issued: -31, forged: true }) });
    expect(cluster.state.asked).toBe(asked);

    vi.spyOn(console, 'error').mockImplementation(() => {});
    cluster.state.isDown = true;
    vi.spyOn(Date, 'now').mockReturnValue(now + 50 * 60_000);
    expect((await send('1', BILL, { token: await token(50 * 60) })).status).toBe(200);
    // For longer nobody can say that a key still counts.
    vi.spyOn(Date, 'now').mockReturnValue(now + 62 * 60_000);
    expect((await send('1', BILL, { token: await token(62 * 60) })).status).toBe(503);
    vi.spyOn(Date, 'now').mockReturnValue(now + 31_000);
    papers = open();
    expect(await send('1', BILL, { token: await token() })).toEqual({ status: 503, body: { error: 'Inventory is not available right now' } });
  });

  it('matches the person by account and address, and never guesses', async () => {
    const none = { status: 403, body: { error: 'This account is not a member of any space in inventory' } };
    expect(await send('1', BILL, { person: { ...ME, email: 'other@example.com' } })).toEqual(none);
    expect(await send('1', BILL, { person: { ...ME, subject: 'somebody else' } })).toEqual(none);
    expect(await send('1', BILL, { person: { ...ME, issuer: 'https://other.example.com' } })).toEqual(none);
    expect((await send('1', BILL, { person: 'nonsense' })).status).toBe(400);
    expect((await send('1', BILL, { person: { ...ME, email: EMAIL.toUpperCase() } })).status).toBe(200);
    await running.db.run('DELETE FROM members');
    expect(await send('2')).toEqual(none);
  });

  it.skipIf(!SERVER)('asks which household, and keeps the others out of it', async () => {
    const second = await startHousehold(running.db, 'Elm Street', (await running.db.first<{ id: number }>('SELECT id FROM users'))!.id);
    const { status, body } = await send('1');
    expect({ status, body }).toMatchObject({ status: 409, body: { households: [{ id: 1 }, { id: second, name: 'Elm Street' }] } });
    expect((await send('1', BILL, { query: '?household=99' })).status).toBe(409);
    expect(await send('1', BILL, { query: `?household=${second}` })).toEqual({ status: 200, body: { state: 'waiting', path: `/orders/invoices/1?household=${second}` } });
    expect(await waiting()).toEqual([]);
    // Once it is somewhere, it is corrected there.
    expect((await send('1', { ...BILL, title: 'Again' })).body.path).toBe(`/orders/invoices/1?household=${second}`);
    expect((await state('1')).body.state).toBe('waiting');
  });
});

describe('what is sent', () => {
  it('waits with its values, its file and a link, and nothing is an order yet', async () => {
    expect((await state('7')).body).toEqual({ state: 'none' });
    expect(await send('7')).toEqual({ status: 200, body: { state: 'waiting', path: '/orders/invoices/7?household=1' } });
    expect(await waiting()).toMatchObject([{ paper: '7', title: 'Network cards', seller: 'Example Surplus', totalMinor: 5800, currency: 'USD', state: 'waiting' }]);
    const invoice = await read<Invoice>('/api/invoices/7');
    expect(invoice).toMatchObject({ url: 'https://papers.example.com/papers/7', file: { name: 'invoice.pdf', contentType: 'application/pdf' }, likely: [] });
    expect(invoice.draft).toEqual({
      seller: 'Example Surplus', orderNumber: 'EX-1001', purchaseDate: '2026-04-02', paymentDate: null, billingAddress: null, shippingAddress: null,
      currency: 'USD', taxMinor: 500, shippingMinor: 600, totalMinor: 5800, fees: [{ name: 'Coupon', amountMinor: -300 }],
      lines: [
        { description: 'NC-2 network card', quantity: 2, unitMinor: 2000, lineMinor: 4000, productId: null },
        { description: 'Copper wire, 3.5 m', quantity: null, unitMinor: null, lineMinor: 1000, productId: null },
      ],
    });
    const file = await running.request('/api/invoices/7/file', {}, site);
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(pdf());
    expect(await read('/api/orders')).toEqual([]);
  });

  it('makes one entry of a double sending, also of two at the same moment', async () => {
    const answers = await Promise.all([send('7'), send('7')]);
    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    await send('7');
    expect(await waiting()).toHaveLength(1);
    expect(await files()).toHaveLength(1);
  });

  it('takes a correction while it waits, also of the file, and leaves nothing behind', async () => {
    await send('7');
    const { id } = (await files())[0]!;
    await send('7', { ...BILL, total: '60.00' });
    expect((await files())[0]!.id).toBe(id);
    expect((await waiting())[0]!.totalMinor).toBe(6000);
    await send('7', BILL, { bytes: new Uint8Array(JPEG), type: 'image/jpeg' });
    const [now, ...more] = await files();
    expect(more).toEqual([]);
    expect(now!.id).not.toBe(id);
    expect(await openDirectory(running.directory).get(`files/${id}`)).toBeNull();
    expect(await running.db.all('SELECT * FROM pending_files')).toEqual([]);
  });

  it('treats texts as data and refuses what is too much', async () => {
    const lines = Array.from({ length: 201 }, () => BILL.lines[0]!);
    expect(await send('1', { ...BILL, lines })).toEqual({ status: 413, body: { error: 'The invoice has too many lines for inventory' } });
    expect((await send('1', BILL, { bytes: new Uint8Array(16 * 1024 * 1024) })).status).toBe(413);
    expect((await send('1', BILL, { type: 'text/html' })).status).toBe(415);
    expect((await send('1', BILL, { bytes: new Uint8Array(Buffer.from('<script>')) })).status).toBe(415);
    expect((await send('1', { ...BILL, file: { name: 'a.pdf', type: 'application/pdf', sha256: 'a'.repeat(64) } })).status).toBe(400);
    expect((await send('..%2F1')).status).toBe(400);
    expect(await files()).toEqual([]);
    await send('1', { ...BILL, title: '<b>Bill\u202e\u0000\n of</b>', seller: `x'; DROP TABLE orders; --`, currency: 'ZZZ' });
    expect(await waiting()).toMatchObject([{ title: '<b>Bill of</b>', seller: `x'; DROP TABLE orders; --`, currency: null, totalMinor: null }]);
  });

  it.each([['2 x 3.99', 2], ['2点', 2], ['3 × $1.29', 3], ['12 pcs', 12], ['1.18 kg x 1.99', null], ['338 kWh', null], ['0', null]])('counts the pieces in “%s”', async (quantity, count) => {
    await send('1', { ...BILL, lines: [{ kind: 'item', name: 'Tea', quantity, unit: null, amount: '7.98' }] });
    const [line] = (await read<Invoice>('/api/invoices/1')).draft.lines;
    expect(line).toMatchObject({ quantity: count, description: count ? 'Tea' : `Tea, ${quantity}` });
  });

  it('gives a paper without lines one line with its total', async () => {
    await send('1', { ...BILL, lines: [], number: null });
    expect((await read<Invoice>('/api/invoices/1')).draft.lines).toEqual([{ description: 'Network cards', quantity: 1, unitMinor: 5800, lineMinor: 5800, productId: null }]);
  });

  it('stops at 200 that wait, and at sixty requests in a minute', async () => {
    for (let i = 0; i < 200; i++) {
      await running.db.run("INSERT INTO sent_invoices (paper, title, kind, draft, file_hash, sent_by, sent_at) VALUES (?, 'x', 'Bill', '{}', 'x', 1, 1)", `w${i}`);
    }
    expect((await send('1')).body.error).toContain('200 invoices are waiting');
    expect(await running.db.all("SELECT 1 FROM order_files")).toEqual([]);
    for (let i = 1; i < 60; i++) await state('1');
    expect((await state('1')).status).toBe(429);
  });

  it.skipIf(!SERVER)("counts the files in the household's storage", async () => {
    const user = (await running.db.first<{ id: number }>("INSERT INTO users (name, created_at) VALUES ('friend', 1) RETURNING id"))!.id;
    const second = await startHousehold(running.db, 'Elm Street', user);
    const friend = identityOf('friend@example.com');
    await running.db.run('INSERT INTO logins (user_id, issuer, subject, email, created_at, last_used_at) VALUES (?, ?, ?, ?, 1, 1)', user, MAIN.key, friend.subject, friend.email);
    const person = { issuer: MAIN.issuer, subject: friend.subject, email: friend.email };
    expect((await send('1', BILL, { person })).status).toBe(200);
    await running.db.run(`UPDATE household_${second}.order_files SET size = 1999999990`);
    expect((await send('2', BILL, { person })).status).toBe(413);
    // The same paper number in another household is another entry.
    expect((await state('1')).body).toEqual({ state: 'none' });
    expect(await waiting()).toEqual([]);
  });
});

describe('pairing', () => {
  it('fills what is empty, keeps what differs, and moves the file and a link to the order', async () => {
    const order = await addOrder({ seller: 'Surplus shop', totalMinor: 6100, currency: 'USD' });
    await send('7');
    const paired = await pair('7', order);
    expect(paired.status).toBe(200);
    const now = await read<Order>(`/api/orders/${order.id}`);
    expect(now).toMatchObject({
      seller: 'Surplus shop', totalMinor: 6100, orderNumber: 'EX-1001', purchaseDate: '2026-04-02', taxMinor: 500, shippingMinor: 600,
      fees: [{ name: 'Coupon', amountMinor: -300 }], invoices: [{ paper: '7', title: 'Network cards', url: 'https://papers.example.com/papers/7' }],
      files: [{ name: 'invoice.pdf' }],
    });
    expect(now.lines).toMatchObject([{ id: order.lines[0]!.id, quantity: 2, unitMinor: 2000, lineMinor: 4000 }]);
    expect((await state('7')).body).toEqual({ state: 'paired', order: order.id, path: `/orders/${order.id}?household=1` });
    expect(await waiting()).toEqual([]);
  });

  it('takes the side of the invoice only where the person chose it', async () => {
    const order = await addOrder({ seller: 'Surplus shop', totalMinor: 6100, currency: 'USD', lines: [{ ...emptyOrder.lines[0]!, quantity: 3 }] });
    await send('7');
    const line = `line:${order.lines[0]!.id}`;
    expect((await pair('7', order, ['nothing'])).status).toBe(400);
    expect((await pair('7', order, ['seller', line, 'new-line:1'])).status).toBe(200);
    const now = await read<Order>(`/api/orders/${order.id}`);
    expect(now).toMatchObject({ seller: 'Example Surplus', totalMinor: 6100 });
    expect(now.lines).toMatchObject([{ quantity: 2, lineMinor: 4000 }, { description: 'Copper wire, 3.5 m', quantity: 1, lineMinor: 1000 }]);
  });

  it('does not take another item or fee for the same because it costs as much', async () => {
    const lines = [{ description: 'Desk', quantity: 1, unitMinor: 1000, lineMinor: 1000, productId: null }];
    const order = await addOrder({ currency: 'USD', lines, fees: [{ name: 'Handling', amountMinor: 200 }] });
    await send('7', { ...BILL, lines: [
      { kind: 'item', name: 'Laptop', quantity: null, unit: null, amount: '10.00' }, { kind: 'fee', name: 'Packaging', quantity: null, unit: null, amount: '2.00' },
    ] });
    expect((await pair('7', order, ['new-line:0', 'new-fee:0'])).status).toBe(200);
    expect(await read(`/api/orders/${order.id}`)).toMatchObject({
      lines: [{ description: 'Desk' }, { description: 'Laptop' }], fees: [{ name: 'Handling' }, { name: 'Packaging' }],
    });
  });

  it('does not put a price on a line whose name is only alike', async () => {
    const order = await addOrder({ currency: 'USD', lines: [{ description: 'Apple', quantity: 1, unitMinor: null, lineMinor: null, productId: null }] });
    await send('7', { ...BILL, lines: [{ kind: 'item', name: 'Apple Watch', quantity: null, unit: null, amount: '399.00' }] });
    expect((await pair('7', order)).status).toBe(200);
    expect((await read<Order>(`/api/orders/${order.id}`)).lines).toMatchObject([{ description: 'Apple', lineMinor: null }]);
  });

  it('leaves out an amount that no order can have', async () => {
    expect((await send('7', { ...BILL, total: '1000000000000.00' })).status).toBe(200);
    expect((await read<Invoice>('/api/invoices/7')).draft.totalMinor).toBeNull();
    expect((await send('7', { ...BILL, currency: 'JPY', total: '9223372036854775807', lines: [] })).status).toBe(200);
    expect((await read<Invoice>('/api/invoices/7')).draft.totalMinor).toBeNull();
  });

  it('refuses values that nobody saw, also when they came in the same millisecond', async () => {
    const order = await addOrder();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    await send('7');
    const { sentAt } = await read<Invoice>('/api/invoices/7');
    await send('7', { ...BILL, seller: 'New vendor' });
    expect((await post('/api/invoices/7/pair', { order: order.id, version: order.version, sentAt, use: [] })).status).toBe(409);
  });

  it('leaves prices in another currency alone', async () => {
    const order = await addOrder({ currency: 'EUR', totalMinor: 5000 });
    await send('7');
    expect((await pair('7', order)).status).toBe(200);
    expect(await read(`/api/orders/${order.id}`)).toMatchObject({ currency: 'EUR', totalMinor: 5000, taxMinor: null, fees: [], lines: [{ lineMinor: null }] });
  });

  it('refuses when the order or the invoice changed, and saves nothing then', async () => {
    const order = await addOrder();
    await send('7');
    const { sentAt } = await read<Invoice>('/api/invoices/7');
    await post(`/api/orders/${order.id}`, { ...emptyOrder, seller: 'New' }, 'PUT');
    expect((await pair('7', order)).status).toBe(409);
    const fresh = await read<Order>(`/api/orders/${order.id}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
    await send('7', { ...BILL, total: '1.00' });
    expect((await post('/api/invoices/7/pair', { order: order.id, version: fresh.version, sentAt, use: [] })).status).toBe(409);
    expect(await read<Order>(`/api/orders/${order.id}`)).toEqual(fresh);
    expect((await state('7')).body.state).toBe('waiting');
  });

  it('is not sent twice, and answers a repeated request with the same order', async () => {
    const order = await addOrder();
    await send('7');
    const { sentAt } = await read<Invoice>('/api/invoices/7');
    const body = { order: order.id, version: order.version, sentAt, use: [] };
    const key = crypto.randomUUID();
    for (let i = 0; i < 2; i++) expect((await post('/api/invoices/7/pair', body, 'POST', key)).status).toBe(200);
    expect((await post('/api/invoices/7/pair', body)).status).toBe(409);
    expect((await send('7', { ...BILL, title: 'Corrected' }, { bytes: pdf('another') })).body.state).toBe('paired');
    expect(await read(`/api/orders/${order.id}`)).toMatchObject({ invoices: [{ title: 'Network cards' }], files: [{ name: 'invoice.pdf' }] });
    expect(await files()).toHaveLength(1);
  });

  it('can be taken back, and the invoice waits again with its file', async () => {
    const order = await addOrder();
    await send('7');
    await pair('7', order);
    expect((await post(`/api/invoices/7/order/${order.id + 1}`, {}, 'DELETE')).status).toBe(409);
    expect((await post(`/api/invoices/7/order/${order.id}`, {}, 'DELETE')).status).toBe(204);
    expect((await state('7')).body.state).toBe('waiting');
    const after = await read<Order>(`/api/orders/${order.id}`);
    expect(after).toMatchObject({ seller: 'Example Surplus', files: [] });
    expect(after.invoices).toBeUndefined();
    expect((await running.request('/api/invoices/7/file', {}, site)).status).toBe(200);
  });

  it('makes a new order once, with what the person changed', async () => {
    await send('7');
    const { draft } = await read<Invoice>('/api/invoices/7');
    const input = { ...draft, seller: 'Corrected', lines: draft.lines.map((line) => ({ ...line, quantity: line.quantity ?? 1 })) };
    const key = crypto.randomUUID();
    const answers = [await post('/api/invoices/7/order', input, 'POST', key), await post('/api/invoices/7/order', input, 'POST', key)];
    expect(answers.map(({ status }) => status)).toEqual([201, 201]);
    expect(await read('/api/orders')).toMatchObject([{ seller: 'Corrected' }]);
    expect((await post('/api/invoices/7/order', input)).status).toBe(409);
    expect((await state('7')).body.state).toBe('paired');
  });

  it('lets papers send it again after the order is deleted', async () => {
    const order = await addOrder();
    await send('7');
    await pair('7', order);
    await running.request(`/api/orders/${order.id}`, { method: 'DELETE' }, site);
    expect((await state('7')).body).toEqual({ state: 'none' });
    expect(await files()).toEqual([]);
    expect((await send('7')).body.state).toBe('waiting');
  });

  it('offers the likely orders first, and finds any other', async () => {
    const far = await addOrder({ seller: 'Someone', purchaseDate: '2026-04-02' });
    const same = await addOrder({ seller: 'Example Surplus Ltd', purchaseDate: '2026-04-01' });
    const best = await addOrder({ seller: 'Example Surplus', purchaseDate: '2025-01-01', orderNumber: 'ex-1001' });
    const total = await addOrder({ purchaseDate: '2025-04-02', currency: 'USD', totalMinor: 5800 });
    await send('7');
    expect((await read<Invoice>('/api/invoices/7')).likely.map(({ id }) => id)).toEqual([best.id, same.id, total.id]);
    expect((await read<{ id: number }[]>('/api/orders?q=someone%20NC-2')).map(({ id }) => id)).toEqual([far.id]);
    expect(await read('/api/orders?q=100%25')).toEqual([]);
  });
});

it('can be dismissed, put back, sent again, and goes after a month', async () => {
  await send('7');
  expect((await post('/api/invoices/7/dismiss')).status).toBe(204);
  expect((await state('7')).body.state).toBe('dismissed');
  expect((await waiting())[0]!.state).toBe('dismissed');
  await post('/api/invoices/7/restore');
  expect((await state('7')).body.state).toBe('waiting');
  await post('/api/invoices/7/dismiss');
  expect((await send('7')).body.state).toBe('waiting');
  await post('/api/invoices/7/dismiss');
  const store = openDirectory(running.directory);
  await forgetDismissed(running.db, store);
  expect(await waiting()).toHaveLength(1);
  await forgetDismissed(running.db, store, Date.now() + 31 * 24 * 60 * 60 * 1000);
  expect(await waiting()).toEqual([]);
  expect(await files()).toEqual([]);
});

it('does not take the settings for a cluster by halves', () => {
  expect(readPapersSettings({})).toBeNull();
  expect(() => readPapersSettings({ PAPERS_ACCOUNT: 'papers-api' })).toThrow('PAPERS_ACCOUNT');
});
