import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { serve, type ServerType } from '@hono/node-server';
import type { Browser, Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, expect, inject, it, vi } from 'vitest';
import { prepareZXingModule } from 'zxing-wasm/writer';
import { typeLikeScanner } from './scanner.js';
import { CLEAR, type Placed } from '../bench/scene.js';
import { createTestClaude, EMPTY_RECEIPT, refuse, reply, TEST_KEY } from '../dev/claude.js';
import { openClaude } from '../src/server/claude.js';
import type { Order, OrderInput } from '../src/shared/orders.js';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { shown } from './helpers.js';
import { photoOf } from './photo.js';

const site = inject('site');
const CARD = { vendor: 'Example', name: 'Network card', model: 'NC-2', partNumbers: ['0ABCDE'] };
const PPID = 'XX0ABCDE7403141P0A1B';
const RECEIPT = {
  ...EMPTY_RECEIPT,
  seller: 'example-surplus',
  orderNumber: '00-12345-67890',
  purchaseDate: '2025-05-06',
  shippingAddress: 'Sam Sample\n1 Invented Street',
  currency: 'EUR',
  lines: [
    { description: 'Example NC-2 card 0ABCDE', quantity: 15, unitPrice: null, lineTotal: 1200 },
    { description: 'Bracket', quantity: null, unitPrice: null, lineTotal: 3 },
  ],
  tax: 120,
  shipping: 90,
  fees: [{ name: 'Handling', amount: 4.5 }],
  total: 1420,
};
let browser: Browser;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let shelf: Thing;
let problems: string[];
let claude: ReturnType<typeof createTestClaude>;
let closeClaude: () => Promise<void>;

vi.setConfig({ testTimeout: 40_000, hookTimeout: 60_000 });

beforeAll(async () => {
  const wasm = readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/writer/zxing_writer.wasm'));
  prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(wasm).buffer } });
  browser = await openChromium();
});
beforeEach(async () => {
  problems = [];
  claude = createTestClaude(() => reply(RECEIPT));
  const api = await new Promise<ServerType>((resolve) => {
    const server = serve({ fetch: claude.app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolve(server));
  });
  closeClaude = () => new Promise((resolve) => api.close(() => resolve()));
  const baseUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  app = await serveBrowserApp(site, (running) => ({
    claude: openClaude({ baseUrl, model: 'claude-haiku-5-5', receiptModel: 'claude-sonnet-5-6', signIn: { apiKey: TEST_KEY } }, running.db),
  }));
  shelf = await app.running.add({ type: 'bin', name: 'Shelf' });
});
afterEach(async () => {
  await page?.context().close();
  await app.close();
  await closeClaude();
  expect(problems).toEqual([]);
});

async function open(path: string, width: number) {
  const context = await browser.newContext({ baseURL: app.address, viewport: { width, height: 844 } });
  page = await context.newPage();
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto(path);
}
const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
const field = (label: string) => page.getByLabel(label, { exact: true });
const text = (value: string) => page.getByText(value, { exact: true });
const order = (id: number) => app.running.get<Order>(`/api/orders/${id}`);
const noSidewaysScroll = async () =>
  expect(await page.locator('html').evaluate((html) => html.scrollWidth <= html.clientWidth)).toBe(true);

async function addOrder(quantity: number, more: Partial<OrderInput['lines'][number]> = {}) {
  const product = await app.running.send('POST', '/api/products', CARD).then((response) => response.json() as Promise<{ id: number }>);
  const response = await app.running.send('POST', '/api/orders', {
    seller: 'example-surplus',
    orderNumber: '00-12345-67890',
    purchaseDate: '2025-05-06',
    paymentDate: null,
    billingAddress: null,
    shippingAddress: 'Sam Sample\n1 Invented Street',
    currency: 'EUR',
    taxMinor: 1000,
    shippingMinor: 500,
    totalMinor: 1500 + 8000 * quantity,
    fees: [],
    lines: [{ description: 'Example NC-2 card 0ABCDE', quantity, unitMinor: 8000, lineMinor: null, productId: product.id, ...more }],
  } satisfies OrderInput);
  return (await response.json()) as Order;
}

function photoWith(...codes: string[]) {
  const placed = codes.map((text, index): Placed => ({
    label: { text, format: 'Code128' },
    pose: { x: 0, y: index * 300 - 150, rotation: 0, tilt: 0, tiltAxis: 0, pixelsPerModule: 3.4 },
  }));
  return photoOf({ width: 1500, height: 1000, seed: 5, placed, conditions: CLEAR });
}

it.each(['order', 'thing'])('reuses the request ID after a lost unlink reply on the %s page', async (from) => {
  const bought = await addOrder(1);
  const card = await app.running.add({ name: 'Spare card' });
  const path = `/api/orders/${bought.id}/lines/${bought.lines[0]!.id}/things`;
  expect((await app.running.send('POST', path, { thing: card.id })).status).toBe(201);
  await open(from === 'order' ? `/orders/${bought.id}` : `/${card.code}`, 390);
  const keys: (string | undefined)[] = [];
  await page.route(`**${path}/*`, (route) => {
    keys.push(route.request().headers()['idempotency-key']);
    return keys.length === 1 ? route.fulfill({ contentType: 'application/json', body: '{' }) : route.continue();
  });
  const start = button(from === 'order' ? 'Unlink Spare card' : 'Unlink from the order');
  const unlink = async () => {
    await start.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Unlink' }).click();
  };
  await unlink();
  await text('The server did not answer as expected.').waitFor();
  await unlink();
  await start.waitFor({ state: 'hidden' });
  expect(keys[0]).toBeTruthy();
  expect(keys).toEqual([keys[0], keys[0]]);
});

it.each(['order', 'thing'])('unlinks a new arrival after a lost reply and a refresh on the %s page', async (from) => {
  const bought = await addOrder(1);
  const card = await app.running.add({ name: 'Spare card' });
  const path = `/api/orders/${bought.id}/lines/${bought.lines[0]!.id}/things`;
  const link = async () => expect((await app.running.send('POST', path, { thing: card.id })).status).toBe(201);
  await link();
  await open(from === 'order' ? `/orders/${bought.id}` : `/${card.code}`, 390);
  await page.route(`**${path}/*`, async (route) => {
    await route.fetch();
    await route.fulfill({ contentType: 'application/json', body: '{' });
  }, { times: 1 });
  const start = button(from === 'order' ? 'Unlink Spare card' : 'Unlink from the order');
  const unlink = async () => {
    await start.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Unlink' }).click();
  };
  await unlink();
  await text('The server did not answer as expected.').waitFor();
  await page.evaluate('dispatchEvent(new Event("binventory:returned"))');
  await start.waitFor({ state: 'hidden' });
  await link();
  await page.evaluate('dispatchEvent(new Event("binventory:returned"))');
  await unlink();
  await start.waitFor({ state: 'hidden' });
  expect((await app.running.detail(card.id)).orders).toHaveLength(0);
});

it('only links a scan to the open order line', async () => {
  const bought = await addOrder(2);
  const first = bought.lines[0]!;
  const response = await app.running.send('PUT', `/api/orders/${bought.id}`, {
    ...bought,
    lines: [
      { ...first, productId: first.product!.id },
      { description: 'Spare', quantity: 1, unitMinor: null, lineMinor: null, productId: null },
    ],
  });
  expect(response.status).toBe(200);
  const spare = await app.running.add({ name: 'Spare card' });
  await open(`/orders/${bought.id}`, 390);
  const lines = page.locator('.order-lines > li');
  await lines.nth(1).waitFor();
  expect(await lines.locator('.scan-panel').count()).toBe(0);
  await lines.first().locator('summary').click();
  await lines.first().locator('.scan-panel').waitFor();
  await lines.nth(1).locator('summary').click();
  await lines.nth(1).locator('.scan-panel').waitFor();
  await expect.poll(() => lines.locator('.scan-panel').count()).toBe(1);
  await typeLikeScanner(page, `${spare.code}\n`);
  await lines.nth(1).getByText(spare.name, { exact: false }).first().waitFor();
  expect((await app.running.get<Order>(`/api/orders/${bought.id}`)).lines.map(({ received }) => received)).toEqual([0, 1]);
});

it.each([390, 1400])('adds an order by hand and edits it, at %i px', async (width) => {
  await open('/orders', width);
  await page.getByRole('link', { name: 'Add an order' }).click();
  await field('Seller').fill('Example Surplus');
  await field('Description').fill('Pack of cables');
  await field('Quantity').fill('4');
  await field('Line total').fill('10.00');
  expect(await field('Each').inputValue()).toBe('2.50');
  await field('Each').fill('3');
  expect(await field('Line total').inputValue()).toBe('12.00');
  await button('Add another fee or a discount').click();
  await field('Other fee').fill('Coupon');
  await field('Amount').fill('-2.00');
  await field('Total').fill('11');
  await page.getByText('add up to $10.00, but the total is $11.00. That is $1.00 more.').waitFor();
  await field('Shipping').fill('1');
  await page.getByText('add up to the total.').waitFor();
  await noSidewaysScroll();
  await button('Save the order').click();

  await page.getByRole('heading', { name: 'Example Surplus' }).waitFor();
  await text('0 of 4 arrived').waitFor();
  await text('$2.75 each with its share of tax, shipping and other fees').waitFor();
  await noSidewaysScroll();
  await page.getByRole('link', { name: 'Edit', exact: true }).click();
  await field('Paid on').fill('2025-05-07');
  await button('Save the order').click();
  await text('May 7, 2025').waitFor();
  expect(await order(1)).toMatchObject({
    paymentDate: '2025-05-07',
    fees: [{ name: 'Coupon', amountMinor: -200 }],
    lines: [{ quantity: 4, unitMinor: 300, lineMinor: 1200 }],
  });
});

it('keeps a stale draft on screen without overwriting the saved order', async () => {
  const bought = await addOrder(2);
  await open(`/orders/${bought.id}/edit`, 382);
  await field('Seller').fill('Draft seller');
  const lines = bought.lines.map(({ id, quantity, description, unitMinor, lineMinor, product }) => ({
    id, quantity, description, unitMinor, lineMinor, productId: product?.id,
  }));
  const updated = await app.running.send('PUT', `/api/orders/${bought.id}`, { ...bought, lines, seller: 'Other seller' });
  expect(updated.status).toBe(200);
  await button('Save the order').click();
  await page.getByText('This order changed.', { exact: false }).waitFor();
  expect(problems.splice(0)).toEqual([expect.stringContaining('409')]);
  expect(await field('Seller').inputValue()).toBe('Draft seller');
  expect((await order(bought.id)).seller).toBe('Other seller');
});

it('does not silently save malformed prices as zero or empty', async () => {
  await open('/orders/new', 594);
  await field('Description').fill('Cable');
  await field('Each').fill('1.2.3');
  await button('Save the order').click();
  await page.getByText('Enter a valid amount', { exact: false }).waitFor();
  expect(await app.running.get('/api/orders')).toEqual([]);
  await field('Each').fill('1,25');
  await button('Save the order').click();
  await text('1 × $1.25 = $1.25').waitFor();
});

it.each([390, 1400])('adds a type from the second line and keeps the rest of the order, at %i px', async (width) => {
  await open('/orders/new', width);
  await field('Seller').fill('Example Surplus');
  await field('Order number').fill('00-1');
  await field('Description').fill('Pack of cables');
  await field('Each').fill('3');
  await button('Add a line').click();
  const second = page.getByRole('group', { name: 'Line 2' });
  await second.getByLabel('Description').fill('Used NC-2 network card 0ABCDE, 100GBASE');
  await second.getByLabel('Quantity').fill('2');
  await second.getByLabel('Line total').fill('160');
  await field('Shipping').fill('5');
  await field('Shipping address').fill('1 Invented Street');

  const opener = button('New type for line 2');
  const dialog = page.getByRole('dialog', { name: 'New type' });
  const isFocused = (target: typeof opener) => target.evaluate((node) => node === node.ownerDocument.activeElement);
  await opener.focus();
  await page.keyboard.press('Enter');
  await dialog.waitFor();
  expect(await dialog.evaluate((node) => node.contains(node.ownerDocument.activeElement))).toBe(true);
  expect(await dialog.getByLabel('Product').inputValue()).toBe('Used NC-2 network card 100GBASE');
  expect(await dialog.getByLabel('Part numbers').inputValue()).toBe('0ABCDE');
  await noSidewaysScroll();
  await dialog.getByLabel('Product').fill('Thrown away');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Discard what you filled in?' }).getByRole('button', { name: 'Discard' }).click();
  await dialog.waitFor({ state: 'detached' });
  expect(await isFocused(opener)).toBe(true);
  expect(await second.getByRole('combobox').inputValue()).toBe('');
  expect(await app.running.get('/api/products')).toEqual([]);

  await opener.click();
  await dialog.getByLabel('Vendor').fill('Example');
  await dialog.getByLabel('Product').fill('Network card');
  await dialog.getByLabel('Model').fill('NC-2');
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'detached' });
  expect(await isFocused(opener)).toBe(true);
  const chosen = (line: typeof second) => line.getByRole('combobox').evaluate((node) => (node as { selectedOptions?: { text: string }[] }).selectedOptions?.[0]?.text);
  expect(await chosen(second)).toBe('Example Network card (NC-2)');
  const first = page.getByRole('group', { name: 'Line 1' });
  expect(await chosen(first)).toBe('Not one of my types');
  expect(await first.getByRole('option', { name: 'Example Network card (NC-2)' }).count()).toBe(1);

  await button('Save the order').click();
  await page.getByRole('heading', { name: 'Example Surplus' }).waitFor();
  expect(await order(1)).toMatchObject({
    seller: 'Example Surplus',
    orderNumber: '00-1',
    shippingAddress: '1 Invented Street',
    shippingMinor: 500,
    lines: [
      { description: 'Pack of cables', quantity: 1, unitMinor: 300, product: null },
      { description: 'Used NC-2 network card 0ABCDE, 100GBASE', quantity: 2, unitMinor: 8000, lineMinor: 16_000, product: CARD },
    ],
  });
});

it('offers an Amazon link match without choosing a type and waits for receipt confirmation', async () => {
  const product = { ...CARD, partNumbers: ['B0TESTAS01', 'B0TESTAS02'] };
  await app.running.send('POST', '/api/products', product);
  claude.state.answer = () => reply({ ...EMPTY_RECEIPT, lines: [
    { description: 'Card', retailCodes: ['b0testas02'], quantity: 1, unitPrice: null, lineTotal: null },
  ] });
  await open('/orders/new', 382);
  const file = { name: 'receipt.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 invented') };
  await page.locator('.label-photos input[type=file]:enabled').setInputFiles(file);
  const accept = button(/Yes, Line 1 .*Card B0TESTAS02/);
  await accept.waitFor();
  expect(await field('Description').inputValue()).toBe('');
  await accept.click();
  expect(await field('Description').inputValue()).toBe('Card B0TESTAS02');
  expect(await page.getByRole('group', { name: 'Line 1' }).getByRole('combobox').inputValue()).not.toBe('');
  await button('Add a line').click();
  const second = page.getByRole('group', { name: 'Line 2' });
  await second.getByLabel('Description').fill('Card https://www.amazon.com/dp/b0testas01?ref=test');
  expect(await second.getByRole('combobox').inputValue()).toBe('');
  await button('Use Example Network card (NC-2)').click();
  expect(await second.getByLabel('Description').inputValue()).toBe('Card B0TESTAS01');
  await noSidewaysScroll();
  await button('Save the order').click();
  await page.waitForURL('**/orders/1');
  expect((await order(1)).lines).toMatchObject([{ product }, { product, description: 'Card B0TESTAS01' }]);
});

it.each([390, 1400])('reads a PDF, asks about every value and saves only what was confirmed, at %i px', async (width) => {
  await app.running.send('POST', '/api/products', CARD);
  await open('/orders/new', width);
  const file = { name: 'receipt.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 invented') };
  await page.locator('.label-photos input[type=file]:enabled').setInputFiles(file);
  await button('Yes, Seller example-surplus').waitFor();
  expect(claude.requests[0]!.body.model).toBe('claude-sonnet-5-6');
  expect(await field('Seller').inputValue()).toBe('');
  expect(await page.getByText(/Paid on|Billing address/).count()).toBe(2);
  await page.getByText('€80.00 each, €1,200.00 in total. Type: Example Network card').waitFor();
  await page.getByText('No quantity shown, so 1.').waitFor();

  await button('No, Shipping address Sam Sample 1 Invented Street').click();
  await button(/^Yes to all/).click();
  expect(await field('Each').first().inputValue()).toBe('80.00');
  expect(await field('Currency').inputValue()).toBe('EUR');
  await page.getByText('add up to €1,417.50, but the total is €1,420.00. That is €2.50 more.').waitFor();
  await noSidewaysScroll();
  await button('No, Handling €4.50').click();
  await page.getByText('add up to €1,413.00').waitFor();
  await button('Yes, Handling €4.50').click();
  await field('Amount').fill('7.00');
  await page.getByText('add up to the total.').waitFor();
  await button('Save the order').click();

  await page.getByRole('heading', { name: 'example-surplus' }).waitFor();
  await page.getByRole('link', { name: 'receipt.pdf' }).waitFor();
  expect(await order(1)).toMatchObject({
    seller: 'example-surplus',
    orderNumber: '00-12345-67890',
    purchaseDate: '2025-05-06',
    paymentDate: null,
    billingAddress: null,
    shippingAddress: null,
    currency: 'EUR',
    taxMinor: 12_000,
    shippingMinor: 9000,
    totalMinor: 142_000,
    fees: [{ name: 'Handling', amountMinor: 700 }],
    lines: [
      { quantity: 15, unitMinor: 8000, lineMinor: 120_000, product: CARD },
      { description: 'Bracket', quantity: 1, unitMinor: 300, product: null },
    ],
    files: [{ name: 'receipt.pdf', contentType: 'application/pdf' }],
  });
});

it('leaves typed order values out of Yes to all and restores them on undo or a new receipt', async () => {
  await open('/orders/new', 382);
  await field('Seller').fill('Workshop');
  await field('Currency').selectOption('CAD');
  const input = page.locator('.label-photos input[type=file]:enabled');
  const file = { name: 'order.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 invented') };
  await input.setInputFiles(file);
  const yes = button('Yes, Seller example-surplus');
  await text('The form has “Workshop”. Yes replaces it.').waitFor();
  await field('Order number').fill('PO-48');
  await button(/^Yes to the /).click();
  expect(await field('Total').inputValue()).toBe('');
  expect(await field('Seller').inputValue()).toBe('Workshop');
  expect(await field('Currency').inputValue()).toBe('CAD');
  expect(await field('Order number').inputValue()).toBe('PO-48');
  expect(await field('Bought on').inputValue()).toBe('2025-05-06');
  await yes.click();
  expect(await field('Seller').inputValue()).toBe('example-surplus');
  await yes.click();
  expect(await field('Seller').inputValue()).toBe('Workshop');
  await yes.click();
  await input.setInputFiles({ ...file, name: 'corrected.pdf' });
  await text('The form has “Workshop”. Yes replaces it.').waitFor();
  expect(await field('Seller').inputValue()).toBe('Workshop');
  await noSidewaysScroll();
});

it('goes back to the first currency when the receipt is taken back, and asks for one while its prices are left', async () => {
  await open('/orders/new', 382);
  const input = page.locator('.label-photos input[type=file]:enabled');
  const file = { name: 'order.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 invented') };
  await input.setInputFiles(file);
  await button(/^Yes to all/).click();
  expect(await field('Currency').inputValue()).toBe('EUR');
  await button('Yes, Currency EUR').click();
  expect(await field('Currency').inputValue()).toBe('');
  await text('Choose the currency of the prices.').waitFor();
  const taken = page.locator('.label-photos button[aria-pressed=true]');
  while (await taken.count()) await taken.first().click();
  expect(await field('Total').inputValue()).toBe('');
  expect(await field('Currency').inputValue()).toBe('USD');

  await button(/^Yes to all/).click();
  expect(await field('Currency').inputValue()).toBe('EUR');
  await input.setInputFiles({ ...file, name: 'corrected.pdf' });
  await button(/^Yes to all/).waitFor();
  expect(await field('Currency').inputValue()).toBe('USD');
});

it('keeps the order editable and names the reset day when all readings are used', async () => {
  await app.running.db.run(
    `WITH RECURSIVE calls(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM calls WHERE n < 500)
     INSERT INTO claude_calls (household_id, started_at, sonnet, pooled, reserved, nanodollars)
     SELECT 1, ?, 0, 0, 0, 10 FROM calls`, Date.now(),
  );
  await open('/orders/new', 382);
  const file = { name: 'example.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 invented') };
  await page.locator('.label-photos input[type=file]:enabled').setInputFiles(file);
  await page.getByText(/500 readings until [A-Z][a-z]+ 1; type it in or scan a barcode instead/).waitFor();
  expect(claude.requests).toHaveLength(0);
  expect(problems.splice(0)).toEqual([expect.stringContaining('429')]);
  await field('Description').fill('Typed after');
  await button('Save the order').click();
  await page.getByRole('link', { name: 'example.pdf' }).waitFor();
  expect(await order(1)).toMatchObject({ lines: [{ description: 'Typed after' }] });
});

it('keeps the file and the form when a receipt cannot be read', async () => {
  claude.state.answer = () => refuse(400, 'invalid_request_error');
  await open('/orders/new', 390);
  await field('Description').fill('Typed before');
  const picture = await photoWith('0ABCDE');
  await page.locator('.label-photos input[type=file]:enabled').setInputFiles(picture);
  await page.getByText('The AI service could not open this file.').waitFor();
  expect(problems.splice(0)).toEqual([expect.stringContaining('502')]);
  await button('Save the order').click();
  await page.getByRole('link', { name: 'label.jpg' }).waitFor();
  expect(await order(1)).toMatchObject({ seller: null, lines: [{ description: 'Typed before' }], files: [{ contentType: 'image/jpeg' }] });
});

it('respects a declined currency and clears old suggestions if a replacement receipt fails', async () => {
  await open('/orders/new', 669);
  const input = page.locator('.label-photos input[type=file]:enabled');
  const file = { name: 'first.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 invented') };
  const pending = Promise.withResolvers<Response>();
  claude.state.answer = () => pending.promise;
  try {
    await input.setInputFiles(file);
    await page.getByText('Reading the receipt…').waitFor();
    expect(await button('Save the order').isDisabled()).toBe(true);
  } finally {
    pending.resolve(reply(RECEIPT));
  }
  await button('No, Currency EUR').click();
  await button(/^Yes to all/).click();
  expect(await field('Currency').inputValue()).toBe('');
  await text('Choose the currency of the prices.').waitFor();
  expect(await field('Seller').inputValue()).toBe('example-surplus');
  await field('Seller').fill('Manually corrected');
  await field('Amount').fill('5.00');
  claude.state.answer = () => refuse(400, 'invalid_request_error');
  await input.setInputFiles({ ...file, name: 'second.pdf' });
  await page.getByText('The AI service could not open this file.').waitFor();
  expect(problems.splice(0)).toEqual([expect.stringContaining('502')]);
  expect(await button('Yes, Seller example-surplus').count()).toBe(0);
  expect(await field('Seller').inputValue()).toBe('Manually corrected');
  expect(await field('Amount').inputValue()).toBe('5.00');
  expect(await field('Description').inputValue()).toBe('');
  expect(await field('Total').inputValue()).toBe('');
  await noSidewaysScroll();
});

it('refreshes a failed read after receiving without offering to receive the same unit again', async () => {
  const bought = await addOrder(1);
  await open(`/orders/${bought.id}/receive/${bought.lines[0]!.id}?in=${shelf.code}`, 382);
  await button('It has no serial number').waitFor();
  const path = `**/api/orders/${bought.id}`;
  await page.route(path, (route) => route.fulfill({ contentType: 'application/json', body: '{' }));
  await button('It has no serial number').click();
  await button('Refresh the order').waitFor();
  await text('The server did not answer as expected.').waitFor();
  await page.unroute(path);
  expect(await button('It has no serial number').count()).toBe(0);
  await button('Refresh the order').click();
  await text('Everything on this line has arrived.').waitFor();
  expect((await order(bought.id)).lines[0]!.received).toBe(1);
});

it('does not receive into the previous place while loading the new one', async () => {
  const bought = await addOrder(2);
  const other = await app.running.add({ type: 'bin', name: 'Other place' });
  await open(`/orders/${bought.id}/receive/${bought.lines[0]!.id}?in=${shelf.code}`, 951);
  await field('Serial number').fill('Example number');
  const path = `**/api/things/${other.code}`;
  const pending = Promise.withResolvers<void>();
  await page.route(path, async (route) => {
    await pending.promise;
    await route.continue();
  });
  await button('Change').click();
  try {
    const loading = page.waitForRequest(path);
    await page.getByRole('list', { name: 'Places' }).getByRole('button', { name: /Other place/ }).click();
    await loading;
    await button('Receive').click();
    await text('Choose a place first.').waitFor();
  } finally {
    pending.resolve();
  }
  await button('Change').waitFor();
  expect(await field('Serial number').inputValue()).toBe('Example number');
  expect((await order(bought.id)).lines[0]!.received).toBe(0);
  await button('Receive').click();
  await page.getByRole('heading', { name: 'Number 2 of 2' }).waitFor();
  expect((await app.running.thing(other.code)).contentCount).toBe(1);
});

it('receives an unknown serial separately from no serial, and restores it when a label decision is undone', async () => {
  const bought = await addOrder(3);
  await open(`/orders/${bought.id}/receive/${bought.lines[0]!.id}?in=${shelf.code}`, 382);
  const unknown = page.getByRole('checkbox', { name: 'Unknown' });
  await field('Serial number').fill('Partially legible');
  await unknown.check();
  expect(await field('Serial number').isDisabled()).toBe(true);
  expect(await button('It has no serial number').isDisabled()).toBe(true);
  await page.locator('.label-photos input[type=file]').setInputFiles(await photoWith('0ABCDE', PPID));
  await button(`Yes, Serial number ${PPID}`).click();
  expect(await unknown.isChecked()).toBe(false);
  expect(await field('Serial number').inputValue()).toBe(PPID);
  await button(`Yes, Serial number ${PPID}`).click();
  expect(await unknown.isChecked()).toBe(true);
  await unknown.uncheck();
  expect(await field('Serial number').inputValue()).toBe('Partially legible');
  await unknown.check();
  await button('Receive').click();
  await page.getByRole('heading', { name: 'Number 2 of 3' }).waitFor();
  expect(await unknown.isChecked()).toBe(false);
  expect(await field('Serial number').inputValue()).toBe('');
  await button('It has no serial number').click();
  await page.getByRole('heading', { name: 'Number 3 of 3' }).waitFor();
  expect((await order(bought.id)).lines[0]!.arrivals).toMatchObject([
    { serialNumber: '', serialUnknown: true }, { serialNumber: '', serialUnknown: false },
  ]);
  await noSidewaysScroll();
});

it('takes a scan for the new place without replacing the serial number', async () => {
  const bought = await addOrder(2);
  const other = await app.running.add({ type: 'bin', name: 'Other place' });
  await open(`/orders/${bought.id}/receive/${bought.lines[0]!.id}?in=${shelf.code}`, 951);
  const serial = field('Serial number');
  await serial.fill('Example number');
  await button('Change').click();
  const blocked = await button('Receive').isDisabled();
  await typeLikeScanner(page, `${other.code}\n`);
  await expect.poll(async () => [new URL(page.url()).searchParams.get('in'), await serial.inputValue()]).toEqual([other.code, 'Example number']);
  expect(blocked).toBe(true);
  await button('Change').waitFor();
  await button('Receive').click();
  await page.getByText('Received just now (1)').waitFor();
  expect(await app.running.newest()).toMatchObject({ parent: other.id, serialNumber: 'Example number' });
});

it.each([390, 1400])('receives cards one after another and continues later, at %i px', async (width) => {
  const bought = await addOrder(4);
  await open(`/orders/${bought.id}`, width);
  await page.getByRole('link', { name: 'Receive' }).click();
  await page.getByRole('list', { name: 'Places' }).getByRole('button', { name: /Shelf/ }).click();

  await page.getByRole('heading', { name: 'Number 1 of 4' }).waitFor();
  await field('Serial number').fill('A-0001');
  await button('Receive').click();
  await page.getByRole('heading', { name: 'Number 2 of 4' }).waitFor();
  await page.locator('.label-photos input[type=file]').setInputFiles(await photoWith('0ABCDE', PPID));
  await button(`Yes, Serial number ${PPID}`).click();
  expect(await page.getByText('Same type as').count()).toBe(0);
  await noSidewaysScroll();
  await button('Receive').click();
  await page.getByRole('heading', { name: 'Number 3 of 4' }).waitFor();
  expect(await field('Serial number').inputValue()).toBe('');

  await field('Serial number').fill('A-0001');
  await button('Receive').click();
  await page.getByText('You have already received this one.').waitFor();
  expect((await order(bought.id)).lines[0]!.received).toBe(2);

  await page.reload();
  await page.getByRole('heading', { name: 'Number 3 of 4' }).waitFor();
  await button('It has no serial number').click();
  await page.getByRole('heading', { name: 'Number 4 of 4' }).waitFor();
  const owned = await app.running.add({ name: 'Old card', serialNumber: 'B-0009' });
  await field('Serial number').fill('B-0009');
  await button('Receive').click();
  await page.getByText('Is it the same thing?').waitFor();
  await button('Yes, link it').click();
  await page.getByText('Everything on this line has arrived.').waitFor();

  const { lines } = await order(bought.id);
  expect(lines[0]!.arrivals.map(({ serialNumber }) => serialNumber)).toEqual(['A-0001', PPID, '', 'B-0009']);
  const { thing, files, orders } = await app.running.detail(lines[0]!.arrivals[1]!.code);
  expect(thing).toMatchObject({ name: 'Example Network card', parent: shelf.id, product: CARD });
  expect(files).toHaveLength(1);
  expect(orders).toHaveLength(1);

  await page.goto(`/${owned.code}`);
  await text('€80.00').waitFor();
  await button('Unlink from the order').click();
  await page.getByRole('dialog', { name: 'Unlink ' }).getByRole('button', { name: 'Unlink' }).click();
  await page.getByRole('link', { name: 'Link to an order' }).click();
  await page.getByRole('link', { name: /NC-2 card/ }).click();
  await button(`Link ${shown(owned)} here`).click();
  await text('4 of 4 arrived').waitFor();
});

it('accepts the next unit only after the previous one has finished saving', async () => {
  const bought = await addOrder(2);
  await open(`/orders/${bought.id}/receive/${bought.lines[0]!.id}?in=${shelf.code}`, 390);
  const serial = field('Serial number');
  await serial.fill('First');
  const receive = `**/api/orders/${bought.id}/lines/*/receive`;
  const save = Promise.withResolvers<void>();
  await page.route(receive, async (route) => {
    await save.promise;
    await route.continue();
  });
  let scans = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/labels')) scans++;
  });
  const pause = Promise.withResolvers<void>();
  await page.route(`**/api/orders/${bought.id}`, async (route) => {
    await pause.promise;
    await route.continue();
  });
  try {
    const saving = page.waitForRequest(receive);
    await button('Receive').click();
    await saving;
    expect(await serial.isDisabled()).toBe(true);
    expect(await button('Receive').isDisabled()).toBe(true);
    await typeLikeScanner(page, 'Next-002\n');
    expect(await serial.inputValue()).toBe('First');
    save.resolve();
    await page.getByText('Updating the order…').waitFor();
    expect(await serial.count()).toBe(0);
    expect(await page.getByText('Received just now (1)').count()).toBe(0);
  } finally {
    save.resolve();
    pause.resolve();
  }
  await page.getByText('Received just now (1)').waitFor();
  expect(scans).toBe(0);
  expect(await app.running.newest()).toMatchObject({ serialNumber: 'First' });
  expect(await serial.inputValue()).toBe('');
  await serial.fill('Next');
  await page.getByRole('heading', { name: 'Number 2 of 2' }).waitFor();
  expect(await serial.inputValue()).toBe('Next');
});

it('asks which serial number on a scanned label belongs to this unit', async () => {
  const bought = await addOrder(1);
  await open(`/orders/${bought.id}/receive/${bought.lines[0]!.id}?in=${shelf.code}`, 390);
  const serial = field('Serial number');
  await serial.fill('Draft');
  await typeLikeScanner(page, '[)> 06 SJ0AB12C SJ0AB12D\n');
  await expect.poll(async () => [await serial.inputValue(), await button(/J0AB12C/).count()]).toEqual(['Draft', 1]);
  await button('Cancel').click();
  expect(await serial.inputValue()).toBe('Draft');
  await typeLikeScanner(page, '[)> 06 SJ0AB12C SJ0AB12D\n');
  await button(/J0AB12D/).click();
  expect(await serial.inputValue()).toBe('J0AB12D');
  await button('Receive').click();
  await text('Everything on this line has arrived.').waitFor();
  expect(await app.running.newest()).toMatchObject({ serialNumber: 'J0AB12D' });
});

it('asks which of the asset tags to use when a script finds more than one', async () => {
  const source = 'return { serialNumber: ["EX-008", "EX-009"], assetTag: ["TAG-A", "TAG-B"] };';
  await app.running.send('POST', '/api/scripts', { name: 'Two tags', source, enabled: true });
  const bought = await addOrder(1);
  await open(`/orders/${bought.id}/receive/${bought.lines[0]!.id}?in=${shelf.code}`, 390);
  await field('Serial number').waitFor();
  await typeLikeScanner(page, 'COMBINED-008\n');
  await button(/EX-008/).click();
  const tag = page.getByLabel(/^Asset tag/);
  await expect.poll(async () => [await tag.inputValue(), await button(/TAG-A/).count()]).toEqual(['', 1]);
  await button(/TAG-B/).click();
  await button('Receive').click();
  await text('Everything on this line has arrived.').waitFor();
  expect(await app.running.newest()).toMatchObject({ serialNumber: 'EX-008', assetTag: 'TAG-B' });
});

it('keeps both the serial number and the asset tag from one scan', async () => {
  const source = 'return { serialNumber: "EX-007", assetTag: "TAG-007" };';
  await app.running.send('POST', '/api/scripts', { name: 'Combined sticker', source, enabled: true });
  const bought = await addOrder(1);
  await open(`/orders/${bought.id}/receive/${bought.lines[0]!.id}?in=${shelf.code}`, 1400);
  await field('Serial number').waitFor();
  await typeLikeScanner(page, 'COMBINED-007\n');
  await expect.poll(() => field('Serial number').inputValue()).toBe('EX-007');
  expect(await page.getByLabel(/^Asset tag/).inputValue()).toBe('TAG-007');
  await button('Receive').click();
  await text('Everything on this line has arrived.').waitFor();
  expect(await app.running.newest()).toMatchObject({ serialNumber: 'EX-007', assetTag: 'TAG-007' });
});

it('receives a Transparency label with details and never offers another copy', async () => {
  const az = 'AZ:TESTUNIT0123456789ABCDEFGH';
  const bought = await addOrder(2, { description: 'Network card B0TEST1234' });
  await open(`/orders/${bought.id}/receive/${bought.lines[0]!.id}?in=${shelf.code}`, 382);
  await field('Serial number').waitFor();
  await typeLikeScanner(page, `B0TEST1234\n${az}\n`);
  await button('Receive this piece').click();
  await page.getByRole('heading', { name: 'Number 2 of 2' }).waitFor();
  expect(await app.running.scan(az)).toMatchObject([{ serialNumber: '', identifiers: [az] }]);
  await field('Serial number').fill(az);
  await field('Serial number').press('Enter');
  await button('Receive this piece').click();
  await text('Same piece. Already received.').waitFor();
  expect(await button('No, it is another one').count()).toBe(0);
  expect((await order(bought.id)).lines[0]?.received).toBe(1);
  await noSidewaysScroll();
});

it('takes the barcode of a line that only has an ASIN, and a typed serial number with a check digit', async () => {
  const bought = await addOrder(1, { description: 'Network card B0TEST1234' });
  await open(`/orders/${bought.id}/receive/${bought.lines[0]!.id}?in=${shelf.code}`, 382);
  await field('Serial number').waitFor();
  await typeLikeScanner(page, 'B0TEST9999\n');
  await text('Check the order line. B0TEST9999 does not match.').waitFor();
  await typeLikeScanner(page, '087654321095\n');
  await text('Product · 087654321095').waitFor();
  await field('Serial number').fill('12345670');
  await field('Serial number').press('Enter');
  await text('Everything on this line has arrived.').waitFor();
  expect(await app.running.newest()).toMatchObject({ serialNumber: '12345670' });
});

it('fills in the serial number from a scanner, and refuses the part number', async () => {
  const bought = await addOrder(2);
  await open(`/orders/${bought.id}/receive/${bought.lines[0]!.id}?in=${shelf.code}`, 1400);
  await page.getByRole('heading', { name: 'Number 1 of 2' }).waitFor();
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  const scan = async (code: string) => {
    await page.keyboard.type(code, { delay: 2 });
    await page.keyboard.press('Enter');
  };
  await scan('0ABCDE');
  await page.getByText('0ABCDE is the part number').waitFor();
  expect(await field('Serial number').inputValue()).toBe('');
  await scan(PPID);
  await expect.poll(() => field('Serial number').inputValue()).toBe(PPID);
  await page.waitForTimeout(200);
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Number 2 of 2' }).waitFor();
});

it('puts what a script calls an asset tag there, and still waits for the serial number', async () => {
  const source = 'return codes.length === 1 && /^\\d{10}$/.test(codes[0].text) ? { assetTag: codes[0].text } : null;';
  await app.running.send('POST', '/api/scripts', { name: 'Stickers', source, enabled: true });
  const bought = await addOrder(1);
  await open(`/orders/${bought.id}/receive/${bought.lines[0]!.id}?in=${shelf.code}`, 1400);
  await page.getByRole('heading', { name: 'Number 1 of 1' }).waitFor();
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.type('8840217365', { delay: 2 });
  await page.keyboard.press('Enter');
  await page.getByText('8840217365 is the asset tag. Scan the serial number.').waitFor();
  expect(await field('Serial number').inputValue()).toBe('');
  await page.keyboard.type(PPID, { delay: 2 });
  await page.keyboard.press('Enter');
  await expect.poll(() => field('Serial number').inputValue()).toBe(PPID);
  await button('Receive').click();
  await page.getByText('Everything on this line has arrived.').waitFor();
  expect((await app.running.scan(PPID))[0]).toMatchObject({ serialNumber: PPID, assetTag: '8840217365' });
});

it('follows the kind another device received instead of a stale choice', async () => {
  const bought = await addOrder(5);
  const line = bought.lines[0]!.id;
  await open(`/orders/${bought.id}/receive/${line}?in=${shelf.code}`, 382);
  await text('A consumable').click();
  await field('amount').fill('2');
  const first = await app.running.send('POST', `/api/orders/${bought.id}/lines/${line}/receive`, {
    as: 'asset', parent: shelf.id, serialNumber: 'FIRST-1',
  });
  expect(first.status).toBe(201);
  await page.evaluate('dispatchEvent(new Event("online"))');
  await text('1 of 5 arrived').waitFor();
  expect(await field('amount').count()).toBe(0);
  await field('Serial number').fill('SECOND-2');
  await button('Receive').click();
  await text('2 of 5 arrived').waitFor();
  expect((await order(bought.id)).lines[0]!.arrivals.map(({ type }) => type)).toEqual(['asset', 'asset']);
});

it('describes the type once, with the first unit', async () => {
  const bought = await addOrder(2, { productId: null });
  await open(`/orders/${bought.id}/receive/${bought.lines[0]!.id}?in=${shelf.code}`, 390);
  await field('Name').fill('Tiny card');
  await page.getByLabel(/^Product/).fill('Tiny card');
  await field('Vendor').fill('Other maker');
  await field('Serial number').fill('T-1');
  await button('Receive').click();
  await page.getByRole('heading', { name: 'Number 2 of 2' }).waitFor();
  expect(await page.getByLabel(/^Product/).count()).toBe(0);
  expect(await field('Name').inputValue()).toBe('Tiny card');
  await field('Serial number').fill('T-2');
  await button('Receive').click();
  await page.getByText('Everything on this line has arrived.').waitFor();
  const [second] = await app.running.scan('T-2');
  expect(second).toMatchObject({ name: 'Tiny card', product: { vendor: 'Other maker', name: 'Tiny card' } });
});

it.each([390, 1400])('adds a consumable, and more of it later, at %i px', async (width) => {
  const bought = await addOrder(20, { description: 'Batteries', productId: null });
  await open(`/orders/${bought.id}/receive/${bought.lines[0]!.id}?in=${shelf.code}`, width);
  await text('A consumable').click();
  await field('amount').fill('8');
  await button(`Add 8 to ${shown(shelf)}`).click();
  await text('8 of 20 arrived').waitFor();
  await noSidewaysScroll();
  await button(`Add 12 to ${shown(await app.running.newest())}`).click();
  await page.getByText('Everything on this line has arrived.').waitFor();
  const [batteries] = await app.running.search('batteries');
  expect(batteries).toMatchObject({ type: 'consumable', quantity: 20, parent: shelf.id });
});
