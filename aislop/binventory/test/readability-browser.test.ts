import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';

const site = inject('site');
const closed = { width: 382, height: 580 };
const desktop = { width: 1104, height: 800 };
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;

beforeEach(async () => {
  app = await serveBrowserApp(site);
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: closed });
});
afterEach(async () => {
  await page?.context().close();
  await app?.close();
});

it('cycles between shelf styles without changing the wheels or the kind of item', async () => {
  await page.goto('/new?as=shelf');
  const choice = (name: string) => page.getByRole('radio', { name, exact: true });
  await choice('Steel rack').press('ArrowLeft');
  expect(await choice('Wire shelf').isChecked()).toBe(true);
  expect(await choice('No').isChecked()).toBe(true);
  await choice('No').press('ArrowLeft');
  expect(await choice('Yes').isChecked()).toBe(true);
  expect(await choice('Shelf').isChecked()).toBe(true);
});

it.for([closed, desktop])('keeps the next field clear of the tabs and sticky buttons at $width px', async (viewport) => {
  await page.setViewportSize(viewport);
  for (const path of ['/new?as=asset', '/stow']) {
    await page.goto(path);
    if (path === '/stow') await page.getByRole('button', { name: 'New item' }).click();
    const field = page.locator('input[name=name]');
    await field.waitFor();
    await field.blur();
    await field.evaluate((name) => {
      const area = name.closest('dialog, main')!;
      const doc = name.ownerDocument;
      const scroller = doc.defaultView!.getComputedStyle(area).overflowY === 'auto' ? area : doc.scrollingElement!;
      const save = area.querySelector('.sticky')!.getBoundingClientRect();
      scroller.scrollTop += name.getBoundingClientRect().top - save.top - 4;
    });
    await field.focus();
    await expect.poll(() => field.evaluate((node) => {
      const { left, right, top, bottom } = node.getBoundingClientRect();
      return [top + 2, bottom - 2].every((y) => node.ownerDocument.elementFromPoint((left + right) / 2, y) === node);
    })).toBe(true);
  }
});

it.for(['/new?as=asset', '/stow'])('makes room for the last field when the keyboard opens on %s', async (path) => {
  await page.goto(path);
  if (path === '/stow') await page.getByRole('button', { name: 'New item' }).click();
  const field = page.getByRole('textbox', { name: 'Description', exact: true });
  await field.focus();
  await page.evaluate(`Object.defineProperty(visualViewport, 'height', { value: 270 });
    visualViewport.dispatchEvent(new Event('resize'))`);
  await expect.poll(() => field.evaluate((node) => {
    const { top, bottom } = node.getBoundingClientRect();
    return top >= 0 && bottom <= 270;
  })).toBe(true);
});

it('leaves room around a dialog for the phone controls', async () => {
  await page.goto('/stow');
  await page.evaluate(`document.documentElement.style = '--inset-top: 47px; --inset-bottom: 34px'`);
  await page.getByRole('button', { name: 'New item' }).click();
  const { y, height } = (await page.getByRole('dialog').boundingBox())!;
  expect(y).toBeGreaterThanOrEqual(47);
  expect(y + height).toBeLessThanOrEqual(closed.height - 34);
});

it('can retry the type list on the asset form without losing typed values', async () => {
  await app.running.send('POST', '/api/products', { name: 'Radio', vendor: 'Example', model: 'R-12', partNumbers: [] });
  await page.route('**/api/products', (route) => route.abort(), { times: 1 });
  await page.goto('/new?as=asset');
  await page.locator('input[name=name]').fill('My radio');
  await page.getByText(/Could not check existing types/).waitFor();
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByRole('combobox', { name: 'Type', exact: true }).waitFor();
  expect(await page.locator('input[name=name]').inputValue()).toBe('My radio');
});

it('announces a slow page instead of leaving the screen blank', async () => {
  const { code } = await app.running.add({ name: 'Meter' });
  const pending = Promise.withResolvers<void>();
  await page.route('**/api/things/**', async (route) => {
    await pending.promise;
    await route.continue();
  });
  try {
    await page.goto(`/${code}`);
    await page.getByRole('status').filter({ hasText: 'Loading' }).waitFor();
  } finally {
    pending.resolve();
  }
  await page.getByRole('heading', { name: 'Meter' }).waitFor();
  expect(await page.getByText('Loading…').count()).toBe(0);
});

it('keeps long names within the count, the shelf locator and the shelf form', async () => {
  const name = 'WestWingPartsStore'.repeat(9);
  const room = await app.running.add({ type: 'location', name });
  await app.running.add({ name: 'Radio', parent: room.id });
  const response = await app.running.send('POST', '/api/shelves', { name, parent: room.id, tiers: 2 });
  const [rack, level] = await response.json() as [{ code: string }, { code: string }];
  for (const [path, selector] of [
    ['/count', '.suggestion'],
    [`/${level.code}`, '.reach'],
    [`/${rack.code}/edit`, 'button.danger'],
  ] as const) {
    await page.goto(path);
    await page.locator(selector).waitFor();
    expect(await page.locator('html').evaluate((html) => html.scrollWidth - html.clientWidth)).toBe(0);
  }
});

it('keeps the total on one line beside a long order number', async () => {
  const order = await app.running.send('POST', '/api/orders', {
    seller: 'Example', orderNumber: 'Reference'.repeat(20), purchaseDate: null, paymentDate: null,
    billingAddress: null, shippingAddress: null, currency: 'EUR', taxMinor: null, shippingMinor: null, totalMinor: 25500,
    fees: [], lines: [{ description: 'Radio kit', quantity: 3, unitMinor: 8500, lineMinor: null, productId: null }],
  });
  expect(order.ok).toBe(true);
  await page.goto('/orders');
  const lines = await page.locator('.orders a > b').evaluate((total) => {
    const range = total.ownerDocument.createRange();
    range.selectNodeContents(total);
    return range.getClientRects().length;
  });
  expect(lines).toBe(1);
});

it('lines up places in search across serial numbers and different stock quantities', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Parts' });
  for (const quantity of [0, 8, 1250, 1000000]) {
    await app.running.add({ type: 'consumable', parent: bin.id, name: 'Network cable', quantity });
  }
  await app.running.add({ parent: bin.id, name: 'Network switch', serialNumber: 'EX-103', assetTag: 'KIT-4' });
  await page.goto('/?q=Network');
  const paths = page.locator('.rows-search .path');
  await paths.nth(4).waitFor();
  for (const size of [{ width: 669, height: 867 }, { width: 951, height: 585 }]) {
    await page.setViewportSize(size);
    const starts = await paths.evaluateAll((parts) => parts.map((part) => Math.round(part.getBoundingClientRect().left)));
    expect(new Set(starts).size).toBe(1);
  }
});
