import { webkit, type Browser, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, it } from 'vitest';
import type { Order, OrderInput } from '../src/shared/orders.js';
import { launchChromium, serveBrowserApp } from './browser-app.js';

let browser: Browser;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let order: Order;
const button = (name: string) => page.getByRole('button', { name, exact: true });
const field = (name: string) => page.getByLabel(name, { exact: true });
const saved = async () => (await app.running.get<Order>(`/api/orders/${order.id}`)).lines.map((line) => line.received);

beforeAll(async () => {
  browser = await (process.env['BINVENTORY_WEBKIT'] === '1' ? webkit.launch() : launchChromium());
});
afterAll(() => browser.close());
beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  await app.running.add({ type: 'bin', name: 'Blue tote' });
  order = await (await app.running.send('POST', '/api/orders', {
    seller: 'Example surplus', orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null,
    shippingAddress: null, currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [],
    lines: ['Cards', 'Clips'].map((description) => ({ description, quantity: 8, unitMinor: null, lineMinor: null, productId: null })),
  } satisfies OrderInput)).json() as Order;
  page = await browser.newPage({ baseURL: app.address, viewport: { width: 382, height: 580 } });
  await page.goto(`/orders/${order.id}/receive`);
  await page.getByRole('list', { name: 'Places' }).getByRole('button', { name: /Blue tote/ }).click();
  await button('Change bin').waitFor();
});
afterEach(async () => {
  await page.close();
  await app.close();
});

it('lists ordinary bins before drawers for receiving and stowing, and gives the destination its own lines', async () => {
  const frame = await app.running.add({ type: 'bin', name: 'Small parts', organizer: [{ columns: 4, height: 1 }] });
  await app.running.add({ type: 'bin', name: 'Nuts', parent: frame.id, drawer: 'A1' });
  await app.running.add({ type: 'bin', name: 'Adapter pouch' });
  await button('Change bin').click();
  const places = page.getByRole('list', { name: 'Places' });
  await places.getByText('Adapter pouch').click();
  const header = page.locator('.flow-bin h1');
  const words = header.getByText('Adapter pouch', { exact: true });
  await words.waitFor();
  await page.evaluate('document.fonts.ready');
  expect(await words.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  const box = (await words.boundingBox())!;
  expect((await header.locator('.name-tag').boundingBox())!.y).toBeGreaterThanOrEqual(box.y + box.height);
  await button('Change bin').click();
  for (const path of ['receive', 'stow']) {
    if (path === 'stow') await page.goto('/stow');
    await places.getByText(/Nuts/).waitFor();
    expect(await places.locator('.row-title').first().innerText(), path).toContain('Adapter pouch');
  }
});

it('keeps the typed serial through a bin change, reload and review without submitting until confirmed', async () => {
  const serial = field('Serial number or bin code');
  await serial.fill('SAMPLE-225');
  await button('Change bin').click();
  await button('New bin').click();
  await field('Bin name').fill('Red box');
  await page.reload();
  expect(await field('Bin name').inputValue()).toBe('Red box');
  await button('Cancel').click();
  expect(await serial.inputValue()).toBe('SAMPLE-225');
  expect(await saved()).toEqual([0, 0]);
  await serial.press('Enter');
  await field('Order line').selectOption(String(order.lines[1]!.id));
  await page.getByRole('button', { name: 'Confirm and receive' }).waitFor();
  expect(await button('Finish').isDisabled()).toBe(true);
  await button('Confirm and receive').click();
  await button('Undo').waitFor();
  await button('Finish').click();
  await page.getByRole('heading', { name: 'Received this time · 1' }).waitFor();
  await button('Keep receiving').click();
  expect(await serial.inputValue()).toBe('');
  expect(await saved()).toEqual([0, 1]);
  await button('Finish').click();
  await button('Back to order').click();
  await button('Receive').click();
  await page.getByRole('heading', { name: 'Receive into which bin?' }).waitFor();
});

it('keeps the line, amount and food batch on return and does not submit them again after a reload', async () => {
  await button('Receive by quantity').click();
  await field('Order line').selectOption(String(order.lines[1]!.id));
  const amount = field('Quantity · Clips');
  await amount.fill('3');
  await page.getByRole('checkbox', { name: 'New food batch' }).check();
  await field('Lot number').fill('SAMPLE-LOT');
  await page.getByRole('link', { name: /Example surplus/ }).click();
  await button('Receive').click();
  expect(await amount.inputValue()).toBe('3');
  expect(await field('Lot number').inputValue()).toBe('SAMPLE-LOT');
  expect(await saved()).toEqual([0, 0]);
  await button('Receive quantity').click();
  await button('Receive 3?').click();
  await button('Undo').waitFor();
  await page.reload();
  expect(await amount.inputValue()).toBe('');
  expect(await saved()).toEqual([0, 3]);
});

it('uses the outbox key through a failed print and never replaces a retired key automatically', async () => {
  const requests: string[] = [];
  await page.route('**/api/print/jobs', async (route) => {
    requests.push((route.request().postDataJSON() as { request: string }).request);
    if (requests.length === 1) return route.abort();
    await route.fulfill({ status: 410, json: { error: 'This request was retired.' } });
  });
  await page.locator('summary').filter({ hasText: 'Labels' }).click();
  await button('Print bin label').click();
  await page.getByText(/Still on this device/).waitFor();
  await button('Try again').click();
  await page.getByText('This request was retired.').waitFor();
  expect(requests[0]).toBeTruthy();
  expect(requests).toEqual([requests[0], requests[0]]);
  await page.reload();
  await button('Change bin').waitFor();
  expect(requests).toHaveLength(2);
});
