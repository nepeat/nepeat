import { createHash } from 'node:crypto';
import { webkit, type Browser, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, it, vi } from 'vitest';
import { openDirectory } from '../src/server/directory.js';
import { asMember } from '../src/server/households.js';
import { keepSent, sentState } from '../src/server/invoices.js';
import { sentInvoice } from '../src/shared/invoices.js';
import type { Order, OrderInput } from '../src/shared/orders.js';
import { launchChromium, serveBrowserApp } from './browser-app.js';
import { JPEG } from './photos.js';

const site = inject('site');
let browser: Browser;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let problems: string[];

vi.setConfig({ testTimeout: 40_000, hookTimeout: 60_000 });

const SIZES = [[382, 580], [669, 867], [1400, 844]] as const;

beforeAll(async () => {
  browser = await (process.env['BINVENTORY_WEBKIT'] === '1' ? webkit.launch() : launchChromium());
});
afterAll(() => browser.close());
beforeEach(async () => {
  problems = [];
  app = await serveBrowserApp(site, { papersUrl: 'https://papers.example.com' });
  await send('7');
});
afterEach(async () => {
  await page?.context().close();
  await app.close();
  expect(problems).toEqual([]);
});

const BILL = {
  title: 'Network cards and wire', kind: 'Bill', seller: 'Example Surplus', number: 'EX-1001', date: '2026-04-02', currency: 'USD', total: '58.00',
  lines: [
    { kind: 'item', name: 'NC-2 network card', quantity: '2 x', unit: '20.00', amount: '40.00' },
    { kind: 'item', name: 'Copper wire', quantity: null, unit: null, amount: '10.00' },
    { kind: 'tax', name: 'Sales tax', quantity: null, unit: null, amount: '5.00' },
    { kind: 'shipping', name: 'Post', quantity: null, unit: null, amount: '6.00' },
    { kind: 'discount', name: 'Coupon', quantity: null, unit: null, amount: '-3.00' },
  ],
};
const member = <T>(work: () => T) => asMember(1, 1, work);
const send = (paper: string, more: object = {}) => {
  const bytes = new Uint8Array(JPEG);
  const file = { name: 'invoice.jpg', type: 'image/jpeg', sha256: createHash('sha256').update(bytes).digest('hex') };
  return member(() => keepSent({ db: app.running.db, userId: 1, now: Date.now() }, openDirectory(app.running.directory), {
    paper, invoice: sentInvoice.parse({ ...BILL, file, ...more }), file: { size: bytes.length, body: new Blob([bytes]).stream() },
  }));
};
const stateOf = (paper: string) => member(() => sentState(app.running.db, paper));

async function open(path: string, [width, height]: readonly [number, number]) {
  const context = await browser.newContext({ baseURL: app.address, viewport: { width, height } });
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto(path);
}
const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
const field = (label: string) => page.getByLabel(label, { exact: true });
const addOrder = async (more: Partial<OrderInput> = {}) => (await (await app.running.send('POST', '/api/orders', {
  seller: null, orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null, currency: null,
  taxMinor: null, shippingMinor: null, totalMinor: null, fees: [], lines: [{ description: 'NC-2 network card', quantity: 2, unitMinor: null, lineMinor: null, productId: null }], ...more,
} satisfies OrderInput)).json()) as Order;
const noSidewaysScroll = async () => expect(await page.locator('html').evaluate((html) => html.scrollWidth <= html.clientWidth)).toBe(true);

it.each(SIZES)('makes a new order from an invoice, at %i × %i', async (...size) => {
  await open('/orders', size);
  await page.getByRole('link', { name: /Network cards and wire/ }).click();
  await page.getByRole('link', { name: 'New order' }).waitFor();
  await noSidewaysScroll();
  expect(await page.getByRole('link', { name: /in papers/ }).getAttribute('href')).toBe('https://papers.example.com/papers/7');
  await page.getByRole('link', { name: 'New order' }).click();
  await expect.poll(() => field('Seller').inputValue()).toBe('Example Surplus');
  const values = ['Order number', 'Bought on', 'Tax', 'Shipping', 'Total', 'Currency'].map(async (label) => field(label).inputValue());
  expect(await Promise.all(values)).toEqual(['EX-1001', '2026-04-02', '5.00', '6.00', '58.00', 'USD']);
  expect(await page.getByLabel('Description', { exact: true }).evaluateAll((all) => all.map((one) => (one as unknown as { value: string }).value))).toEqual(['NC-2 network card', 'Copper wire']);
  await page.getByText('add up to the total').waitFor();
  await noSidewaysScroll();
  expect(await app.running.get('/api/orders')).toEqual([]);

  await field('Seller').fill('Example Surplus Ltd');
  await button('Save the order').click();
  await page.getByRole('heading', { name: 'Example Surplus Ltd' }).waitFor();
  await page.getByRole('link', { name: 'Network cards and wire' }).waitFor();
  await page.getByRole('img', { name: 'invoice.jpg' }).waitFor();
  const [order, ...more] = await app.running.get<{ id: number }[]>('/api/orders');
  expect(more).toEqual([]);
  expect(await stateOf('7')).toEqual({ state: 'paired', order: order!.id });
  await noSidewaysScroll();
});

it.each(SIZES)('pairs with a likely order and shows both sides, at %i × %i', async (...size) => {
  await addOrder({ seller: 'Someone else', lines: [{ description: 'Garden hose', quantity: 1, unitMinor: null, lineMinor: null, productId: null }] });
  const order = await addOrder({ seller: 'Example Surplus', purchaseDate: '2026-04-01', currency: 'USD', totalMinor: 6100 });
  await open('/orders/invoices/7', size);
  await page.getByRole('heading', { name: 'Likely' }).waitFor();
  expect(await page.locator('.orders a').first().getAttribute('href')).toBe(`/orders/invoices/7/${order.id}`);
  await field('Search orders').fill('garden');
  await expect.poll(() => page.locator('.orders a').count()).toBe(1);
  await page.getByText('Garden hose').waitFor();
  await field('Search orders').fill('');
  await page.getByRole('heading', { name: 'Likely' }).waitFor();
  await page.locator('.orders a').first().click();

  const total = page.getByRole('group', { name: 'Total' });
  await total.waitFor();
  expect(await total.getByRole('radio', { name: 'Order $61.00' }).isChecked()).toBe(true);
  await page.getByRole('group', { name: 'Bought' }).getByRole('radio', { name: /^Invoice/ }).check();
  await page.getByRole('checkbox', { name: /Add Copper wire/ }).check();
  await noSidewaysScroll();
  await button('Pair').click();
  await page.getByRole('heading', { name: 'Example Surplus' }).waitFor();
  expect(await app.running.get<Order>(`/api/orders/${order.id}`)).toMatchObject({
    totalMinor: 6100, purchaseDate: '2026-04-02', orderNumber: 'EX-1001', taxMinor: 500,
    lines: [{ quantity: 2, lineMinor: 4000 }, { description: 'Copper wire', lineMinor: 1000 }], files: [{ name: 'invoice.jpg' }],
  });

  await button('Unpair Network cards and wire').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Unpair' }).click();
  await expect.poll(() => stateOf('7')).toEqual({ state: 'waiting' });
});

it.each(SIZES)('dismisses an invoice and takes that back, at %i × %i', async (...size) => {
  await open('/orders/invoices/7', size);
  await button('Dismiss').click();
  await page.getByText('is dismissed.').waitFor();
  expect(await stateOf('7')).toEqual({ state: 'dismissed' });
  await button('Undo').click();
  await page.getByRole('heading', { name: 'Invoices from papers' }).waitFor();
  expect(await stateOf('7')).toEqual({ state: 'waiting' });

  await page.getByRole('link', { name: /Network cards and wire/ }).click();
  await button('Dismiss').click();
  await page.getByText('Dismissed invoices (1)').click();
  await page.getByRole('link', { name: /Network cards and wire/ }).click();
  await button('Put back').click();
  await page.getByRole('link', { name: 'New order' }).waitFor();
  await noSidewaysScroll();
});

it('shows an invoice that arrives while the page is open', async () => {
  await open('/orders', SIZES[0]);
  await page.getByRole('link', { name: /Network cards and wire/ }).waitFor();
  await send('8', { title: 'Garden hose' });
  await member(() => app.running.db.announce(''));
  await page.getByRole('link', { name: /Garden hose/ }).waitFor();
});
