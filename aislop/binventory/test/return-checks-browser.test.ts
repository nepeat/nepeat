import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it, vi } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { JPEG } from './photos.js';
import { bought, purchase } from './return-fixture.js';

vi.setConfig({ testTimeout: 40_000 });
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
const errors: string[] = [];
const button = (name: string) => page.getByRole('button', { name, exact: true });
const deadline = () => page.getByLabel('Return by', { exact: true });
const attention = () => page.locator('a[href="/return-checks"]:visible');
const selected = (name: string) => page.getByRole('button', { name, pressed: true, exact: true });
const noChecks = async () => {
  expect(await page.getByText(/Return by|Return checks|Untested|Test result|Window closed|days left/i).count()).toBe(0);
  expect(await page.locator('.check-row, .check-summary, .check-buttons, [href="/return-checks"]').count()).toBe(0);
  expect(await deadline().count()).toBe(0);
  expect(await button('More dates').count()).toBe(0);
};

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  const context = await (await openChromium()).newContext({ baseURL: app.address, viewport: { width: 382, height: 580 } });
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
});
afterEach(async () => {
  await page.context().close();
  await app.close();
  expect(errors.splice(0)).toEqual([]);
});

it.each([382, 1104])('shows no return UI anywhere for a received order without a date at %i px', async (width) => {
  await page.setViewportSize({ width, height: 580 });
  const bin = await app.running.add({ type: 'bin', name: 'Studio' });
  const order = await bought(app.running);
  const unit = await order.receive(bin.id, 'Willow-A');
  const path = `/orders/${order.order.id}`;
  for (const [url, ready] of [
    ['/', 'Studio'],
    ['/?q=Willow-A', 'Willow-A'],
    ['/orders', 'Studio monitors'],
    ['/orders/new', 'Save the order'],
    [path, 'Willow-A'],
    [`${path}/edit`, 'Save the order'],
    [`${path}/receive`, 'Receive into which bin?'],
    [`${path}/receive/${order.order.lines[0]!.id}`, 'Studio monitors'],
    [`/${unit.code}`, 'DEMO-204'],
  ] as const) {
    await page.goto(url);
    await page.getByText(ready).first().waitFor();
    await noChecks();
    const add = button('Add a return date');
    if (url === '/orders/new' || url === `${path}/edit`) {
      await add.click();
      expect(await deadline().evaluate((field) => field.matches(':focus'))).toBe(true);
      expect(await add.count()).toBe(0);
      await button('Remove date').click();
      await add.waitFor();
      await noChecks();
    } else expect(await add.count()).toBe(0);
  }
});

it('adds a date on request, checks a unit, brings evidence together and clears attention without losing the result', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Listening room' });
  const order = await bought(app.running);
  const unit = await order.receive(bin.id, 'Willow-A');
  expect((await app.running.upload(unit.code, 'image/jpeg', JPEG)).ok).toBe(true);
  const body = '%PDF-1.7 invented';
  expect((await app.running.request(`${order.path}/files?name=invoice.pdf`, {
    method: 'POST', body, headers: { 'content-type': 'application/pdf', 'content-length': String(body.length) },
  })).ok).toBe(true);
  const path = `/orders/${order.order.id}`;
  await page.goto(`${path}/edit`);
  await button('Add a return date').click();
  await deadline().fill('2099-01-01');
  await button('Save the order').click();
  await selected('Untested').waitFor();
  expect(await page.getByRole('group', { name: 'Test result' }).count()).toBe(1);
  await page.getByText(/days left/).waitFor();
  await button('Problem').click();
  await page.getByLabel('What went wrong?').fill('Input is silent');
  await button('Save problem').click();
  const evidence = page.locator('.check-evidence');
  await evidence.getByText('Input is silent').waitFor();
  expect(await evidence.textContent()).toContain('DEMO-204');
  expect(await evidence.getByRole('link').count()).toBe(2);
  await expect.poll(() => evidence.locator('img').evaluate((img) => (img as { naturalWidth: number }).naturalWidth)).toBeGreaterThan(0);
  expect(await page.locator('html').evaluate((html) => html.scrollWidth <= html.clientWidth)).toBe(true);
  await page.goto('/');
  await attention().click();
  await page.getByText('Input is silent', { exact: false }).first().waitFor();
  await page.getByText('Willow-A').waitFor();
  await page.getByText('Listening room', { exact: false }).first().waitFor();
  await page.locator('.check-order').click();
  await button('Untested').click();
  await selected('Untested').waitFor();
  await button('Passed').click();
  await selected('Passed').waitFor();
  await page.goto('/');
  await page.getByText('Listening room', { exact: false }).first().waitFor();
  expect(await attention().count()).toBe(0);
  await page.goto(`/${unit.code}`);
  await page.getByText('Passed', { exact: true }).waitFor();
  await page.locator('.check-summary').getByText(/demo · /).waitFor();
  await page.goto(`${path}/edit`);
  expect(await deadline().inputValue()).toBe('2099-01-01');
  expect(await button('Add a return date').count()).toBe(0);
  await button('Remove date').click();
  await button('Save the order').click();
  await page.getByText('Willow-A').waitFor();
  await noChecks();
});

it('keeps a problem note through a second tap and a result saved elsewhere', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Listening room' });
  const order = await bought(app.running, '2099-01-01');
  await order.receive(bin.id, 'Willow-A');
  await page.goto(`/orders/${order.order.id}`);
  await button('Problem').click();
  const field = page.getByLabel('What went wrong?');
  await field.fill('Left input is silent');
  await button('Problem').click();
  expect(await field.inputValue()).toBe('Left input is silent');
  expect((await order.mark('passed')).ok).toBe(true);
  await page.evaluate("window.dispatchEvent(new Event('binventory:returned'))");
  await selected('Passed').waitFor();
  expect(await field.inputValue()).toBe('Left input is silent');
  await button('Save problem').click();
  await page.getByText(/This check changed/).waitFor();
  expect((await order.read()).checks![0]!.result).toBe('passed');
});

it('shows a result that was saved although its answer got lost, and a retry does not contradict it', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Listening room' });
  const order = await bought(app.running, '2099-01-01');
  await order.receive(bin.id, 'Willow-A');
  await page.goto(`/orders/${order.order.id}`);
  await selected('Untested').waitFor();
  const keys: string[] = [];
  let reachable = false;
  await page.route('**/checks', async (route) => {
    keys.push(route.request().headers()['idempotency-key']!);
    if (keys.length === 2) return route.continue();
    await route.fetch();
    await route.abort();
  });
  await page.route(`**${order.path}`, (route) => (reachable ? route.continue() : route.abort()));
  await button('Passed').click();
  await page.getByRole('alert').getByText('No connection').waitFor();
  reachable = true;
  await button('Passed').click();
  await selected('Passed').waitFor();
  expect(keys[1]).toBe(keys[0]);
  await button('Problem').click();
  await page.getByLabel('What went wrong?').fill('Input is silent');
  await button('Save problem').click();
  await page.locator('.check-evidence').getByText('Input is silent').waitFor();
  expect(await page.getByRole('alert').count()).toBe(0);
  expect(keys).toHaveLength(3);
  expect(keys[2]).not.toBe(keys[0]);
});

it('explains an offered date, waits for a decision and lets the person change it before saving', async () => {
  await page.route('**/api/labels', (route) => route.fulfill({ json: { host: 'reader.example' } }));
  await page.route('**/api/receipt-reading', (route) => route.fulfill({ json: {
    ...purchase, lines: [], returnBy: '2027-01-17', returnByNote: '30 days after delivery on Dec 18, 2026.',
  } }));
  await page.goto('/orders/new');
  const file = { name: 'invoice.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 invented') };
  await page.locator('.label-photos input[type=file]:enabled').setInputFiles(file);
  await page.getByText('30 days after delivery on Dec 18, 2026.').waitFor();
  expect(await deadline().count()).toBe(0);
  await button('No, Return by Jan 17, 2027').click();
  expect(await deadline().count()).toBe(0);
  await button('Yes, Return by Jan 17, 2027').click();
  expect(await deadline().inputValue()).toBe('2027-01-17');
  await deadline().clear();
  await deadline().fill('2027-01-16');
  await page.getByLabel('Description').fill('Willow monitor');
  await button('Save the order').click();
  await page.getByText('Jan 16, 2027').waitFor();
  expect(await page.getByText('Untested').count()).toBe(0);
});
