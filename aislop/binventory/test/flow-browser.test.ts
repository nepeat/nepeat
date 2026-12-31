import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, expect, inject, it, vi } from 'vitest';
import { prepareZXingModule } from 'zxing-wasm/writer';
import { CLEAR, render } from '../bench/scene.js';
import type { Order, OrderInput } from '../src/shared/orders.js';
import type { Thing } from '../src/shared/types.js';
import { launchChromium, openChromium, serveBrowserApp } from './browser-app.js';
import { writeFeed } from './camera-feed.js';
import { photoOf } from './photo.js';
import { typeLikeScanner } from './scanner.js';

const site = inject('site');
const PPID = 'XX0ABCDE7403141P0A1B';
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let bin: Thing;
let other: Thing;
let order: Order;
let errors: string[];
const button = (name: string) => page.getByRole('button', { name, exact: true });
const field = (label: string) => page.getByLabel(label, { exact: true });
const count = (text: string) => page.locator('.flow-lines').getByText(text, { exact: true }).waitFor();
const saved = () => app.running.get<Order>(`/api/orders/${order.id}`);
const type = async (serial: string) => {
  const input = field('Serial number or bin code');
  await input.fill(serial);
  await input.press('Enter');
};
async function start(quantity = 4, more = false, name = 'Network card', partNumbers = ['0ABCDE']) {
  const product = await (await app.running.send('POST', '/api/products', {
    name, vendor: 'Sample', model: 'NC-2', partNumbers,
  })).json() as { id: number };
  const line = { description: 'Network cards', quantity, unitMinor: null, lineMinor: null, productId: product.id };
  const body: OrderInput = {
    seller: 'Example surplus', orderNumber: 'PO-108', purchaseDate: null, paymentDate: null, billingAddress: null,
    shippingAddress: null, currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [],
    lines: more ? [line, { ...line, description: 'Spare cables', productId: null }] : [line],
  };
  order = await (await app.running.send('POST', '/api/orders', body)).json() as Order;
  await page.goto(`/orders/${order.id}`);
  await button('Receive').click();
  await page.getByRole('list', { name: 'Places' }).getByRole('button', { name: /Blue tote/ }).click();
  await button('Change bin').waitFor();
}

beforeAll(() => {
  const wasm = readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/writer/zxing_writer.wasm'));
  prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(wasm).buffer } });
});
beforeEach(async () => {
  app = await serveBrowserApp(site);
  bin = await app.running.add({ type: 'bin', name: 'Blue tote' });
  other = await app.running.add({ type: 'bin', name: 'Green tote' });
  const browser = await openChromium();
  const context = await browser.newContext({ baseURL: app.address, viewport: { width: 382, height: 580 } });
  page = await context.newPage();
  errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
});
afterEach(async () => {
  await page.context().close();
  await app.close();
  expect(errors).toEqual([]);
});

it('saves the rest of a delivery after switching tabs', async () => {
  await start();
  const gate = Promise.withResolvers<void>();
  await page.route('**/api/orders/*/flow', async (route) => {
    await gate.promise;
    await route.continue();
  }, { times: 1 });
  await type('SAMPLE-1001');
  await type('SAMPLE-1002');
  await page.getByText(/2 pending/).waitFor();
  await page.locator('.tabs').getByRole('link', { name: 'Find' }).click();
  const link = page.locator(`.corner a[href="/orders/${order.id}/receive"]`);
  await link.filter({ hasText: /2 pending/ }).waitFor();
  gate.resolve();
  await expect.poll(async () => (await saved()).lines[0]!.received).toBe(2);
  await link.waitFor({ state: 'hidden' });
});

it('resumes a stuck delivery from Home on startup', async () => {
  await start();
  await page.route('**/api/orders/*/flow', (route) => route.abort());
  await type('SAMPLE-1003');
  await button('Try again').waitFor();
  await page.locator('.tabs').getByRole('link', { name: 'Find' }).click();
  await page.getByRole('link', { name: /1 not sent/ }).waitFor();
  await page.unroute('**/api/orders/*/flow');
  await page.reload();
  await expect.poll(async () => (await saved()).lines[0]!.received).toBe(1);
  expect(await app.running.scan('SAMPLE-1003')).toHaveLength(1);
});

it('lets the person discard pending checks for a deleted order', async () => {
  await start(4, true);
  await type('SAMPLE-1004');
  await page.getByText('Check before receiving · 1').waitFor();
  await page.locator('.tabs').getByRole('link', { name: 'Find' }).click();
  expect((await app.running.send('DELETE', `/api/orders/${order.id}`)).ok).toBe(true);
  await page.getByRole('link', { name: /1 to check/ }).click();
  await button('Discard delivery').click();
  await button('Discard').click();
  await page.waitForURL('/orders');
  await page.reload();
  await page.getByRole('heading', { name: 'Orders' }).waitFor();
  expect(await page.locator('.corner a').count()).toBe(0);
});

it('does not interrupt a delivery or lose the next serial number when an update arrives', async () => {
  await page.addInitScript('Object.defineProperty(navigator, "standalone", { value: true })');
  await start();
  await type('SAMPLE-1001');
  await count('1 of 4 in · 3 left');
  const next = field('Serial number or bin code');
  await next.fill('SAMPLE-10');
  vi.stubEnv('COMMIT', 'another-build');
  try {
    app.update(site);
  } finally {
    vi.unstubAllEnvs();
  }
  await page.evaluate('dispatchEvent(new Event("online"))');
  await page.locator('.update-mark').click();
  await button('Update binventory').click();
  await page.getByText('The serial number or bin code you typed would be lost.').waitFor();
  expect(await button('Reload').count()).toBe(0);
  await button('Reload anyway').waitFor();
  await button('Keep working').click();
  expect(await next.inputValue()).toBe('SAMPLE-10');
  await type('SAMPLE-1002');
  await count('2 of 4 in · 2 left');
  await page.locator('.update-mark').click();
  await button('Update binventory').click();
  await Promise.all([page.waitForEvent('load'), button('Reload').click()]);
  await button('Finish').click();
  await page.locator('.flow-group').filter({ hasText: 'Blue tote' }).getByText('SAMPLE-1002').waitFor();
});

it('keeps the bin with each scan in a burst, resumes on the open phone and groups receipts by bin', async () => {
  await start();
  await typeLikeScanner(page, `SAMPLE-1001\n${other.code}\nSAMPLE-1002\nSAMPLE-1002\n`);
  await page.getByText(/already on an order/).waitFor();
  await count('2 of 4 in · 2 left');
  expect((await app.running.scan('SAMPLE-1001'))[0]?.parent).toBe(bin.id);
  expect((await app.running.scan('SAMPLE-1002'))[0]?.parent).toBe(other.id);
  for (const [width, height] of [[669, 867], [951, 585], [1104, 820], [382, 580]] as const) {
    await page.setViewportSize({ width, height });
    await page.locator('.flow-bin').getByText(/Green tote/).first().waitFor();
    expect(await page.locator('html').evaluate((html) => html.scrollWidth <= html.clientWidth)).toBe(true);
  }
  await page.reload();
  await page.locator('.flow-bin').getByText(/Green tote/).first().waitFor();
  await button('Finish').click();
  await page.locator('.flow-group').filter({ hasText: 'Blue tote' }).getByText('SAMPLE-1001').waitFor();
  await page.locator('.flow-group').filter({ hasText: 'Green tote' }).getByText('SAMPLE-1002').waitFor();
  await button('Back to order').click();
  await button('Receive').click();
  await button('New bin').waitFor();
});

it('uses the bin on screen even if another window changed the shared delivery', async () => {
  await start();
  const second = await page.context().newPage();
  await second.goto(`/orders/${order.id}/receive`);
  await second.getByRole('button', { name: 'Change bin' }).click();
  await second.getByRole('list', { name: 'Places' }).getByRole('button', { name: /Green tote/ }).click();
  await second.locator('.flow-bin').getByText('Green tote').waitFor();
  expect(await page.locator('.flow-bin').innerText()).toContain('Blue tote');
  await type('ON-SCREEN-1');
  await count('1 of 4 in · 3 left');
  expect((await app.running.scan('ON-SCREEN-1'))[0]?.parent).toBe(bin.id);
});

it('does not apply a part selection made in another window to the next serial', async () => {
  await start(4, true);
  const second = await page.context().newPage();
  await second.goto(`/orders/${order.id}/receive`);
  const scan = second.getByLabel('Serial number or bin code');
  await scan.fill('0ABCDE');
  await scan.press('Enter');
  await second.getByText(/Scan the serial number/).waitFor();
  expect(await page.locator('.flow-note').count()).toBe(0);
  await type('UNSURE-1');
  await page.getByText('Which line does this belong to?').waitFor();
  expect((await saved()).lines.map(({ received }) => received)).toEqual([0, 0]);
});

it('receives a bare B1234 as a serial but treats its old label address as a bin', async () => {
  const old = await app.running.addOld('BIN-1234', 'Old crate');
  await start();
  await typeLikeScanner(page, 'B1234\nNEXT-1\n');
  await expect.poll(async () => (await app.running.scan('NEXT-1'))[0]?.parent).toBe(bin.id);
  expect((await app.running.scan('B1234'))[0]?.parent).toBe(bin.id);
  await type(`${app.address}/B1234`);
  await page.locator('.flow-bin').getByText('Old crate').waitFor();
  await type('NEXT-2');
  await count('3 of 4 in · 1 left');
  expect((await app.running.scan('NEXT-2'))[0]?.parent).toBe(old.id);
});

it('drops a pending part selection after receiving a quantity on another line', async () => {
  await start(4, true);
  await type('0ABCDE');
  await page.getByText(/Scan the serial number/).waitFor();
  await button('Receive by quantity').click();
  await field('Order line').selectOption(String(order.lines[1]!.id));
  await field('Quantity · Spare cables').fill('2');
  await button('Receive quantity').click();
  await count('2 of 4 in · 2 left');
  await button('Back to scanning').click();
  await type('UNSURE-1');
  await page.getByText('Which line does this belong to?').waitFor();
  expect((await saved()).lines.map(({ received }) => received)).toEqual([0, 2]);
});

it('replays a lost reply after closing the page and preserves the next scan and its undo', async () => {
  await start();
  const route = `**/api/orders/${order.id}/flow`;
  const keys = new Set<string>();
  await page.context().route(route, async (request) => {
    keys.add(request.request().headers()['idempotency-key']!);
    await request.fetch();
    await request.abort();
  });
  await type('RETRY-123');
  await button('Try again').waitFor();
  await type('SECOND-012');
  await page.context().unroute(route);
  const old = page;
  page = await page.context().newPage();
  await old.close();
  await page.goto(`/orders/${order.id}/receive`);
  await count('2 of 4 in · 2 left');
  await expect.poll(() => button('Undo').count()).toBe(2);
  expect(keys.size).toBe(1);
  await page.locator('.arrivals li').filter({ hasText: 'RETRY-123' }).getByText('Undo').click();
  await count('1 of 4 in · 3 left');
  expect(await app.running.scan('RETRY-123')).toEqual([]);
  expect((await saved()).lines[0]!.arrivals[0]?.serialNumber).toBe('SECOND-012');
});

it('offers to link an existing asset, never moves or deletes it, and stops when full', async () => {
  const mine = await app.running.add({ name: 'Spare', serialNumber: 'MY-CARD', parent: other.id });
  await start(1);
  await type(mine.code);
  await button('Link to order').click();
  await count('1 of 1 in · 0 left');
  await type('EXTRA-1');
  await page.getByText(/Nothing left on this line/).waitFor();
  expect(await app.running.scan('EXTRA-1')).toEqual([]);
  await button('Skip').click();
  await button('Undo').click();
  await count('0 of 1 in · 1 left');
  expect((await app.running.detail(mine.id)).thing).toMatchObject({ parent: other.id, serialNumber: 'MY-CARD' });
});

it('takes a printed date on a new food batch and starts the next receipt without the old date', async () => {
  await start(6);
  await button('Receive by quantity').click();
  await field('Quantity · Network card').fill('4');
  await field('New food batch').check();
  await field('Lot number').fill('P-8');
  const dateType = page.getByRole('combobox', { name: 'Date type' });
  await dateType.selectOption('use_by');
  await field('Month only').check();
  await field('Date').fill('2029-08');
  await button('Receive quantity').click();
  await button('Receive 4?').click();
  await count('4 of 6 in · 2 left');
  expect(await app.running.newest()).toMatchObject({
    type: 'consumable', food: true, parent: bin.id, quantity: 4,
    lots: [{ number: 'P-8', date: '2029-08', kind: 'use_by', quantity: 4 }],
  });
  expect(await field('New food batch').isChecked()).toBe(false);
  await field('New food batch').check();
  expect(await field('Date').inputValue()).toBe('');
  expect(await field('Lot number').inputValue()).toBe('');
  expect(await dateType.inputValue()).toBe('best_by');
  await page.reload();
  await button('Undo').click();
  await count('0 of 6 in · 6 left');
  expect((await app.running.detail(bin.id)).contents).toHaveLength(0);
});

it('uses exact part numbers, asks about unknown lines, and persists corrections across reloads', async () => {
  await start(4, true);
  await type(PPID);
  await count('1 of 4 in · 3 left');
  await type('0ABCDE');
  await page.getByText(/Scan the serial number/).waitFor();
  await type('SERIAL-2');
  await count('2 of 4 in · 2 left');
  await type('UNSURE-1');
  await field('Order line').selectOption(String(order.lines[1]!.id));
  await field('Serial number').fill('CORRECT-1');
  await field('Other numbers · one per line').fill('TAG-1');
  await page.reload();
  await expect.poll(() => field('Serial number').inputValue()).toBe('CORRECT-1');
  await expect.poll(() => page.locator('.flow-review textarea').inputValue()).toBe('TAG-1');
  await button('Confirm and receive').click();
  await expect.poll(async () => (await saved()).lines.map((line) => line.received)).toEqual([2, 1]);
  expect(await app.running.scan('TAG-1')).toMatchObject([{ serialNumber: 'CORRECT-1' }]);
});

it('keeps a committed correction across reload after an earlier edit failed to save', async () => {
  await start(4, true);
  await type('UNSURE-2');
  await field('Order line').selectOption(String(order.lines[1]!.id));
  const confirm = button('Confirm and receive');
  await expect.poll(() => confirm.isEnabled()).toBe(true);
  await page.evaluate(`{
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (this.name === 'orders') {
        IDBObjectStore.prototype.put = put;
        this.transaction.abort();
      }
      return request;
    };
  }`);
  const serial = field('Serial number');
  const error = page.getByText(/Could not save on this device/);
  await serial.fill('A');
  await error.waitFor();
  await serial.fill('AB');
  await error.waitFor({ state: 'hidden' });
  await page.reload();
  await confirm.click();
  await expect.poll(async () => (await saved()).lines[1]!.arrivals[0]?.serialNumber).toBe('AB');
});

it('asks about a box whose part number is not the one of the line', async () => {
  await start();
  await type('XX0ZZZZZ7403141P0C2D');
  await page.getByText('The label says 0ZZZZZ, but this line is for 0ABCDE. Check the line.').waitFor();
  expect((await saved()).lines[0]!.received).toBe(0);
  await button('Confirm and receive').click();
  await count('1 of 4 in · 3 left');
});

it('does not take the name of a bin for a serial number', async () => {
  await start();
  await type('green tote');
  await page.getByText('green tote is the name of a place.').waitFor();
  await page.getByRole('list', { name: 'Places' }).getByRole('button', { name: /Green tote/ }).click();
  await type('NEXT-1');
  await count('1 of 4 in · 3 left');
  expect((await app.running.scan('NEXT-1'))[0]?.parent).toBe(other.id);
});

it('rolls an editable bin name during a delivery without creating anything until confirmed', async () => {
  await start();
  await button('Change bin').click();
  await button('New bin').click();
  const die = button('Roll a random name');
  await die.press('Enter');
  const first = await field('Bin name').inputValue();
  expect(first).toMatch(/^\S+ \S+$/);
  await die.click();
  const next = await field('Bin name').inputValue();
  expect(next).not.toBe(first);
  expect((await app.running.newest()).id).toBe(other.id);
  await field('Bin name').fill(`${next} II`);
  await button('Create and use bin').click();
  await page.locator('.flow-bin').getByText(`${next} II`).waitFor();
  expect(await app.running.newest()).toMatchObject({ type: 'bin', portable: true, name: `${next} II` });
});

it('keeps a typed serial while cancelling or scanning a change of bin', async () => {
  await start();
  const serial = field('Serial number or bin code');
  await serial.fill('TYPED-75767');
  await button('Change bin').click();
  await button('Cancel').click();
  expect(await serial.inputValue()).toBe('TYPED-75767');
  await button('Change bin').click();
  await typeLikeScanner(page, `${other.code}\n`);
  await page.locator('.flow-bin').getByText('Green tote').waitFor();
  expect(await serial.inputValue()).toBe('TYPED-75767');
  expect((await saved()).lines[0]!.received).toBe(0);
  await serial.press('Enter');
  await count('1 of 4 in · 3 left');
  expect((await app.running.scan('TYPED-75767'))[0]?.parent).toBe(other.id);
});

it('keeps the line and quantity when cancelling a change of bin', async () => {
  await start(12, true);
  await button('Receive by quantity').click();
  await field('Order line').selectOption(String(order.lines[1]!.id));
  const amount = field('Quantity · Spare cables');
  await amount.fill('7');
  await button('Change bin').click();
  await button('Cancel').click();
  expect(await amount.isVisible()).toBe(true);
  expect(await amount.inputValue()).toBe('7');
  await button('Receive quantity').click();
  await count('7 of 12 in · 5 left');
  expect((await saved()).lines.map(({ received }) => received)).toEqual([0, 7]);
  expect((await app.running.newest()).parent).toBe(bin.id);
});

it('wraps an unbroken name above the quantity field on a phone', async () => {
  const name = 'FX39GHSV7900EQ9999323000044763CTB36GNNA0704';
  await start(12, false, name);
  await button('Receive by quantity').click();
  await field(`Quantity · ${name}`).fill('2');
  expect(await page.locator('.flow-quantity .field').evaluate((field) => field.scrollWidth <= field.clientWidth)).toBe(true);
  expect(await page.locator('html').evaluate((html) => html.scrollWidth <= html.clientWidth)).toBe(true);
});

it('creates a bin in place, receives consumables by quantity and checks the remainder before saving', async () => {
  await start(15);
  await button('Change bin').click();
  await button('New bin').click();
  await field('Bin name').fill('Loose parts');
  await button('Create and use bin').click();
  await page.locator('.flow-bin').getByText(/Loose parts/).first().waitFor();
  await button('Receive by quantity').click();
  await field('Quantity · Network card').fill('12');
  await button('Receive quantity').click();
  await count('12 of 15 in · 3 left');
  const batch = await app.running.newest();
  expect(batch.quantity).toBe(12);
  expect(batch.path.at(-1)?.name).toBe('Loose parts');
  await field('Quantity · Network card').fill('4');
  expect(await button('Receive quantity').isDisabled()).toBe(true);
  await button('Undo').click();
  await count('0 of 15 in · 15 left');
});

it('takes a bin scan in Quantity without typing digits or submitting the form', async () => {
  await start(50);
  await button('Receive by quantity').click();
  const amount = field('Quantity · Network card');
  await amount.fill('3');
  await button('Receive quantity').click();
  await count('3 of 50 in · 47 left');
  expect(await button('Back to scanning').count()).toBe(0);
  await amount.focus();
  await typeLikeScanner(page, 'RCC7NC\n');
  await page.getByText('Scan a bin label or enter the quantity by hand.').or(page.locator('.arrivals li').nth(1)).waitFor();
  expect((await saved()).lines[0]!.received).toBe(3);
  expect(await amount.inputValue()).toBe('');
  await amount.fill('2');
  await typeLikeScanner(page, `${other.code.slice(4)}\n`);
  await page.locator('.flow-bin').getByText('Green tote').waitFor();
  expect(await amount.inputValue()).toBe('2');
  expect((await saved()).lines[0]!.received).toBe(3);
  await amount.press('Enter');
  await count('5 of 50 in · 45 left');
  expect(await app.running.newest()).toMatchObject({ parent: other.id, quantity: 2 });
});

it('fills just the remaining quantity on the selected line without receiving it or carrying it to another line', async () => {
  await start(12, true);
  await button('Receive by quantity').click();
  const line = field('Order line');
  await line.selectOption(String(order.lines[0]!.id));
  await button('All 12').click();
  expect(await field('Quantity · Network card').inputValue()).toBe('12');
  expect((await saved()).lines[0]!.received).toBe(0);
  await line.selectOption(String(order.lines[1]!.id));
  const quantity = field('Quantity · Spare cables');
  expect(await quantity.inputValue()).toBe('');
  expect(await button('Receive quantity').isDisabled()).toBe(true);
  await quantity.fill('5');
  await button('Receive quantity').click();
  await count('5 of 12 in · 7 left');
  await button('All 7').press('Enter');
  expect(await quantity.inputValue()).toBe('7');
  await button('Receive quantity').click();
  await count('12 of 12 in · 0 left');
  expect((await saved()).lines.map(({ received }) => received)).toEqual([0, 12]);
  expect(await field('Quantity · Network card').inputValue()).toBe('');
});

it('sends labels to the queue only when explicitly requested', async () => {
  const requests: string[] = [];
  await page.route('**/api/print/jobs', (route) => {
    requests.push((route.request().postDataJSON() as { thing: string }).thing);
    return route.fulfill({ json: { id: requests.length } });
  });
  await start();
  await type('NO-PRINT');
  await button('Undo').waitFor();
  expect(requests).toEqual([]);
  await page.locator('summary').filter({ hasText: 'Labels' }).click();
  await button('Print bin label').click();
  await expect.poll(() => requests).toEqual([bin.id]);
  await page.getByRole('checkbox', { name: /each item/ }).check();
  await type('YES-PRINT');
  await count('2 of 4 in · 2 left');
  const item = await app.running.newest();
  await expect.poll(() => requests).toEqual([bin.id, item.id]);
});

const SECOND = 'XX0ABCDE7403141P0C2D';
const AZ = 'AZ:TESTUNIT0123456789ABCDEFGH';
const ASIN = 'B0TEST1234';
const UPC = '087654321095';

it('pairs a piece with a matching product in either order, persists review and catches repeats', async () => {
  await start(4, true, 'Network card', [ASIN, UPC]);
  await typeLikeScanner(page, `${AZ}\n${AZ}\n`);
  await page.getByText('Same piece. Nothing added.').waitFor();
  await page.getByText('Scan the product barcode or ASIN.').waitFor();
  await type('B0OTHER123');
  await page.getByText('No order line matches B0OTHER123.').waitFor();
  expect(await button('Confirm and receive').isDisabled()).toBe(true);
  await page.reload();
  await type(`https://www.amazon.com/dp/${ASIN.toLowerCase()}`);
  await page.locator('.flow-review').getByText(ASIN, { exact: false }).waitFor();
  expect((await saved()).lines.map((line) => line.received)).toEqual([0, 0]);
  await button('Confirm and receive').click();
  await count('1 of 4 in · 3 left');
  expect(await app.running.scan(AZ)).toMatchObject([{ serialNumber: '', identifiers: [AZ], parent: bin.id }]);
  await type(AZ);
  await page.getByText('Same piece. Nothing added.').waitFor();
  expect(await page.locator('.flow-review').count()).toBe(0);
  const next = AZ.slice(0, -1) + 'J';
  await typeLikeScanner(page, `${UPC}\n${next}\n`);
  await page.locator('.flow-review').getByText(UPC, { exact: false }).waitFor();
  await button('Confirm and receive').click();
  await count('2 of 4 in · 2 left');
  await button('Finish').click();
  await button('Back to order').click();
  await button('Receive').click();
  await page.getByRole('list', { name: 'Places' }).getByRole('button', { name: /Blue tote/ }).click();
  await type(next);
  await page.getByText('Same piece. Nothing added.').waitFor();
  expect((await saved()).lines.map((line) => line.received)).toEqual([2, 0]);
});

it('asks which piece a product belongs to when several wait, and never gives it to a later one', async () => {
  const other = AZ.slice(0, -1) + 'J';
  const third = AZ.slice(0, -1) + 'K';
  const fan = await (await app.running.send('POST', '/api/products', { name: 'Fan', partNumbers: ['B0FAN00002'] })).json() as { id: number };
  const lamp = await (await app.running.send('POST', '/api/products', { name: 'Lamp', partNumbers: ['B0LAMP0001'] })).json() as { id: number };
  const line = { quantity: 2, unitMinor: null, lineMinor: null };
  order = await (await app.running.send('POST', '/api/orders', {
    seller: 'Example shop', orderNumber: 'PO-109', purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null,
    currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [],
    lines: [{ ...line, description: 'Lamps', productId: lamp.id }, { ...line, description: 'Fans', productId: fan.id }],
  })).json() as Order;
  await page.goto(`/orders/${order.id}`);
  await button('Receive').click();
  await page.getByRole('list', { name: 'Places' }).getByRole('button', { name: /Blue tote/ }).click();
  await button('Change bin').waitFor();
  await typeLikeScanner(page, `${AZ}\n${other}\nB0FAN00002\n`);
  await page.getByText('2 pieces wait for their product. Which one is B0FAN00002?').waitFor();
  const card = (label: string) => page.locator('.flow-review').filter({ hasText: label });
  expect(await button('Confirm and receive').evaluateAll((all) => all.every((each) => each.matches(':disabled')))).toBe(true);
  await typeLikeScanner(page, `${third}\n`);
  await card(third).waitFor();
  expect(await card(third).getByText('B0FAN00002').count()).toBe(0);
  await typeLikeScanner(page, 'B0FAN00002\n');
  await card(other).getByRole('button', { name: 'This is B0FAN00002' }).click();
  await card(other).getByRole('button', { name: 'Confirm and receive' }).click();
  await expect.poll(async () => (await saved()).lines.map(({ received }) => received)).toEqual([0, 1]);
  expect(await app.running.scan(other)).toMatchObject([{ product: { id: fan.id } }]);
  await card(third).getByRole('button', { name: 'Skip' }).click();
  await type('B0LAMP0001');
  await card(AZ).getByRole('button', { name: 'Confirm and receive' }).click();
  await expect.poll(async () => (await saved()).lines.map(({ received }) => received)).toEqual([1, 1]);
  expect(await app.running.scan(AZ)).toMatchObject([{ product: { id: lamp.id } }]);
});

it('reviews a serialized GTIN from a local photo against the matching UPC', async () => {
  await start(4, true, 'Network card', [UPC]);
  const file = await photoOf({
    width: 900, height: 720, seed: 11, conditions: CLEAR, placed: [{
      label: { text: '010008765432109521TESTUNIT89', format: 'DataMatrix' },
      pose: { x: 0, y: 0, rotation: 0, tilt: 0, tiltAxis: 0, pixelsPerModule: 10 },
    }],
  });
  await field('Photos of labels').setInputFiles(file);
  await page.getByText('(01)00087654321095(21)TESTUNIT89').waitFor();
  expect((await saved()).lines[0]!.received).toBe(0);
  await button('Confirm and receive').click();
  await count('1 of 4 in · 3 left');
  await field('Photos of labels').setInputFiles(file);
  await page.getByText('Same piece. Nothing added.').waitFor();
  expect((await saved()).lines.map((line) => line.received)).toEqual([1, 0]);
});

it('pairs separate local photos and waits for confirmation of the ASIN', async () => {
  await start(4, true, 'Network card', [ASIN]);
  const files = await Promise.all([ASIN, AZ].map((text) => photoOf({
    width: 900, height: 720, seed: 11, conditions: CLEAR, placed: [{
      label: { text, format: 'DataMatrix' },
      pose: { x: 0, y: 0, rotation: 0, tilt: 0, tiltAxis: 0, pixelsPerModule: 10 },
    }],
  })));
  await field('Photos of labels').setInputFiles(files);
  const card = page.locator('.flow-review');
  await card.getByText(AZ).waitFor();
  await card.getByText(ASIN).waitFor();
  expect((await saved()).lines[0]!.received).toBe(0);
  await button('Confirm and receive').click();
  await count('1 of 4 in · 3 left');
});
function boxes() {
  const codes = [PPID, 'NV1234X45678', SECOND, 'NV1234X90123'];
  return photoOf({
    width: 1500, height: 2600, seed: 11, conditions: CLEAR, placed: codes.map((text, index) => ({
      label: { text, format: 'Code128' },
      pose: { x: 0, y: (index % 2) * 330 + Math.floor(index / 2) * 1450 - 890, rotation: 0, tilt: 0, tiltAxis: 0, pixelsPerModule: 3.4 },
    })),
  });
}

it('receives several labels from a photo and never counts the same photo twice', async () => {
  await start();
  const file = await boxes();
  await field('Photos of labels').setInputFiles(file);
  await count('2 of 4 in · 2 left');
  expect((await app.running.scan(PPID))[0]?.identifiers).toEqual(['NV1234X45678']);
  await field('Photos of labels').setInputFiles(file);
  await page.getByText(/already on an order/).waitFor();
  expect((await saved()).lines[0]!.arrivals.map((entry) => entry.serialNumber).sort()).toEqual([PPID, SECOND].sort());
});

it('checks a queued photo against what remains after an earlier save', async () => {
  await start(2);
  const file = await boxes();
  const gate = Promise.withResolvers<void>();
  await page.route('**/api/orders/*/flow', async (route) => {
    await gate.promise;
    await route.continue();
  }, { times: 1 });
  await type('SAMPLE-1005');
  await page.getByText(/1 pending/).waitFor();
  await field('Photos of labels').setInputFiles(file);
  await page.getByText(/2 pending/).waitFor();
  gate.resolve();
  await page.getByText('Check before receiving · 2').waitFor();
  expect((await saved()).lines[0]!.received).toBe(1);
});

it('stops before receiving any box from a photo that exceeds the remainder', async () => {
  await start(1);
  await field('Photos of labels').setInputFiles(await boxes());
  await page.getByText('Check before receiving · 2').waitFor();
  expect((await saved()).lines[0]!.received).toBe(0);
  await button('Skip').first().click();
  await page.getByText('Check before receiving · 1').waitFor();
  await button('Confirm and receive').click();
  await count('1 of 1 in · 0 left');
});

it('keeps the chosen bin and only counts the unit once on two devices', async () => {
  await start();
  const browser = await openChromium();
  const second = await browser.newPage({ baseURL: app.address });
  try {
    await second.goto(`/orders/${order.id}/receive`);
    await second.getByRole('list', { name: 'Places' }).getByRole('button', { name: /Green tote/ }).click();
    await second.getByRole('button', { name: 'Change bin' }).waitFor();
    await Promise.all([page, second].map((device) => typeLikeScanner(device, 'SAME-1001\n')));
    await Promise.all([page, second].map((device) => device.getByText('1 of 4 in · 3 left').waitFor()));
    await expect.poll(async () => (await Promise.all([page, second].map((device) => device.locator('.flow-note').count()))).sort()).toEqual([0, 1]);
    expect((await saved()).lines[0]!.received).toBe(1);
    expect(await app.running.scan('SAME-1001')).toHaveLength(1);
  } finally {
    await second.close();
  }
});

async function watch(pictures: { texts: string[]; seconds: number }[]) {
  const feed = join(app.running.directory, 'flow-labels.y4m');
  const scenes = pictures.map(async ({ texts, seconds }) => ({
    seconds,
    picture: await render({
      width: 1280, height: 720, seed: 11, conditions: CLEAR,
      placed: texts.map((text, index) => ({
        label: { text, format: text.startsWith('AZ:') ? 'DataMatrix' : 'Code128' },
        pose: { x: 0, y: index * -230, rotation: 0, tilt: 0, tiltAxis: 0, pixelsPerModule: text.startsWith('AZ:') ? 9 : 3.6 },
      })),
    }),
  }));
  writeFeed(feed, await Promise.all(scenes));
  const camera = await launchChromium([
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${feed}`,
  ]);
  const device = await camera.newPage({ baseURL: app.address, viewport: { width: 382, height: 580 } });
  await device.goto(`/orders/${order.id}/receive`);
  await device.getByRole('list', { name: 'Places' }).getByRole('button', { name: /Blue tote/ }).click();
  await device.getByRole('button', { name: 'Open camera' }).click();
  return device;
}

it('holds a live Transparency and ASIN read for confirmation', async () => {
  await start(4, true, 'Network card', [ASIN]);
  const device = await watch([{ texts: [AZ, ASIN], seconds: 2 }]);
  try {
    const card = device.locator('.flow-review');
    await card.getByText(AZ).waitFor();
    await card.getByText(ASIN).waitFor();
    expect((await saved()).lines[0]!.received).toBe(0);
    await card.getByRole('button', { name: 'Confirm and receive' }).click();
    await device.getByText('1 of 4 in · 3 left').waitFor();
    expect(await app.running.scan(AZ)).toMatchObject([{ serialNumber: '', identifiers: [AZ] }]);
  } finally {
    await device.context().browser()!.close();
  }
});

it('uses a part number from the camera for the next box only', async () => {
  await start(4, true);
  const device = await watch([{ texts: ['cables'], seconds: 1 }, { texts: ['NV1234X45678', 'XX0ZZZZZ7403141P0C2D'], seconds: 1 }, { texts: [], seconds: 9 }]);
  try {
    await expect.poll(async () => (await saved()).lines.map((line) => line.received)).toEqual([0, 1]);
    await device.getByRole('button', { name: 'Close the camera' }).click();
    await device.getByLabel('Serial number or bin code', { exact: true }).fill('PLAIN-7');
    await device.getByRole('button', { name: 'Receive', exact: true }).click();
    await device.getByText('Which line does this belong to?').waitFor();
    expect((await saved()).lines.map((line) => line.received)).toEqual([0, 1]);
  } finally {
    await device.context().browser()!.close();
  }
});

it('leaves the mark in front of a serial number out when the camera sees a marked part number beside it', async () => {
  await start();
  const device = await watch([{ texts: ['SAB1234CD', '1PWS-24T'], seconds: 1 }]);
  try {
    await expect.poll(async () => (await saved()).lines[0]!.arrivals.map((arrival) => arrival.serialNumber)).toEqual(['AB1234CD']);
  } finally {
    await device.context().browser()!.close();
  }
});

it('reads an aimed label on the live camera and keeps the camera on for the next one', async () => {
  await start();
  const feed = join(app.running.directory, 'flow-camera.y4m');
  const picture = await render({
    width: 1280, height: 720, seed: 11, conditions: CLEAR,
    placed: [PPID, 'NV1234X45678'].map((text, index) => ({
      label: { text, format: 'Code128' },
      pose: { x: 0, y: index * 220, rotation: 0, tilt: 0, tiltAxis: 0, pixelsPerModule: 3.2 },
    })),
  });
  writeFeed(feed, [{ picture, seconds: 1 }]);
  const camera = await launchChromium([
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${feed}`,
  ]);
  try {
    const device = await camera.newPage({ baseURL: app.address, viewport: { width: 382, height: 580 } });
    await device.goto(`/orders/${order.id}/receive`);
    await device.getByRole('list', { name: 'Places' }).getByRole('button', { name: /Blue tote/ }).click();
    await device.getByRole('button', { name: 'Change bin' }).waitFor();
    await device.getByRole('button', { name: 'Open camera' }).click();
    await device.getByText('1 of 4 in · 3 left').waitFor();
    expect((await app.running.scan(PPID))[0]?.identifiers).toEqual(['NV1234X45678']);
    expect(await device.locator('video').count()).toBe(1);
  } finally {
    await camera.close();
  }
});
