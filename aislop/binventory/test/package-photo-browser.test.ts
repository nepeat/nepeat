import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { CLEAR } from '../bench/scene.js';
import type { LabelReading } from '../src/shared/label-values.js';
import type { Order, OrderInput } from '../src/shared/orders.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { photoOf } from './photo.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
const button = (name: string) => page.getByRole('button', { name, exact: true });
const field = (name: string) => page.getByLabel(name, { exact: true });

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
});
afterEach(async () => {
  await page.close();
  await app.close();
});

async function photograph(result: Partial<LabelReading>) {
  const requests: string[] = [];
  await page.route('**/api/labels', async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.continue();
    const body = request.postDataBuffer()!.toString('latin1');
    const sent = body.includes('photo.jpg');
    if (sent) requests.push(body);
    await route.fulfill({ json: {
      findings: [], extras: [], guesses: [], products: [], existing: [], receiptPhotos: [], problems: [], isIncomplete: true,
      usedClaude: false, ...(sent && result),
    } });
  });
  const photo = await photoOf({ width: 600, height: 400, seed: 8, placed: [], conditions: CLEAR });
  await page.locator('.label-photos input[type=file]').setInputFiles(photo);
  await page.locator('.label-photos input[type=file]:enabled').waitFor({ state: 'attached' });
  expect(requests).toHaveLength(1);
  return requests[0]!;
}

it('shows only the barcode on an untracked consumable and waits for Yes', async () => {
  await page.goto('/new?as=consumable');
  const body = await photograph({
    localCodes: [{ text: '200000000004', format: 'UPCA', box: { x: 0, y: 0, width: 1, height: 1 } }],
    extras: [{ field: 'packageDate', value: 'expires:2029-03' }],
  });
  expect(body).toContain('"retail":true');
  expect(body).toContain('"mode":"ideas"');
  expect(await page.locator('.proposals li').count()).toBe(1);
  expect(await field('Barcode').inputValue()).toBe('');
  await button('Yes, Barcode 200000000004').click();
  expect(await field('Barcode').inputValue()).toBe('200000000004');
});

it('forgets the old photo answers when a different lot becomes Lot 1', async () => {
  await page.goto('/new?as=food');
  await field('Lot number').fill('A-12');
  await field('Date').fill('2029-09-05');
  await button('Add lot').click();
  await field('Lot number').nth(1).fill('B-34');
  await field('Date').nth(1).fill('2029-06-17');
  await photograph({ extras: [{ field: 'packageDate', value: 'best_by:2029-06-17' }] });
  const yes = button('Yes, Package date Best by Jun 17, 2029');
  await yes.click();
  expect(await field('Date').first().inputValue()).toBe('2029-06-17');
  await button('Remove lot 1').click();
  await yes.click();
  expect(await field('Date').inputValue()).toBe('2029-06-17');
  await yes.click();
  expect(await field('Date').inputValue()).toBe('2029-06-17');
  expect(await field('Lot number').inputValue()).toBe('B-34');
});

it('shows a shared stamp for ambiguous dates and receives only the date chosen for this batch', async () => {
  await app.running.add({ type: 'bin', name: 'Pantry' });
  const order: OrderInput = {
    seller: 'Example market', orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null,
    currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [],
    lines: [{ description: 'Peas', quantity: 3, unitMinor: null, lineMinor: null, productId: null }],
  };
  const { id } = await (await app.running.send('POST', '/api/orders', order)).json() as Order;
  await page.goto(`/orders/${id}`);
  await button('Receive').click();
  await page.getByRole('list', { name: 'Places' }).getByRole('button', { name: /Pantry/ }).click();
  await button('Receive by quantity').click();
  await field('Quantity · Peas').fill('2');
  await field('New food batch').check();
  const crop = await page.evaluate(`document.createElement("canvas").toDataURL("image/jpeg")`) as string;
  const origin = 'Faint stamp. Which date does it mean?';
  const body = await photograph({ extras: [
    { field: 'packageDate', value: 'best_by:2029-03-04', origin, crop },
    { field: 'packageDate', value: 'best_by:2029-04-03', origin, crop },
  ] });
  expect(body).toContain('"mode":"package"');
  expect(await field('Date').inputValue()).toBe('');
  expect(await page.getByText(origin).count()).toBe(1);
  const image = page.getByRole('img', { name: 'Date stamp on the package' });
  await image.waitFor();
  for (const [width, height] of [[382, 580], [669, 867], [951, 585], [1280, 800]] as const) {
    await page.setViewportSize({ width, height });
    const box = (await image.boundingBox())!;
    expect(box.width).toBeGreaterThan(240);
    expect(box.x + box.width).toBeLessThan(width);
    expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(width);
  }
  await button('No, Package date Best by Mar 4, 2029').click();
  expect(await field('Date').inputValue()).toBe('');
  await button('Yes, Package date Best by Apr 3, 2029').click();
  expect(await field('Date').inputValue()).toBe('2029-04-03');
  await button('Receive quantity').click();
  await button('Confirm receive 2?').click();
  await page.getByText('2 of 3 in', { exact: false }).waitFor();
  expect((await app.running.newest()).lots).toMatchObject([{ date: '2029-04-03', kind: 'best_by', quantity: 2 }]);
  await field('New food batch').check();
  expect(await field('Date').inputValue()).toBe('');
  expect(await image.count()).toBe(0);
});
