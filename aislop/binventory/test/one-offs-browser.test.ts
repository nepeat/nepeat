import type { BrowserContext, Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let context: BrowserContext;
let page: Page;

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  context = await (await openChromium()).newContext({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
  page = await context.newPage();
});
afterEach(async () => {
  await context.close();
  await app.close();
});

const name = () => page.locator('input[name=name]');
const kind = () => page.getByLabel('Kind', { exact: true });
const choose = (text: string) => page.getByRole('group', { name: 'What is it?' }).getByText(text, { exact: true }).click();

it('adds titles with Enter, keeping just the place and kind, even if labels are normally printed', async () => {
  const box = await app.running.add({ type: 'bin', name: 'Paperbacks' });
  await page.addInitScript(() => localStorage.setItem('print-added', JSON.stringify({ asset: true })));
  await page.goto(`/${box.code}`);
  await page.getByRole('button', { name: 'New item' }).click();
  await choose('One-off');
  await expect.poll(() => page.locator('datalist option').evaluateAll((items) => items.map((item) => item.getAttribute('value')))).toEqual(['Manual', 'Paper']);
  expect(await page.getByText(/Serial number|Vendor|Model|Print its label/).count()).toBe(0);
  await kind().fill('manuals');
  await page.locator('.optional-details summary').click();
  await page.getByLabel('Seller').fill('Stationery shop');
  for (let n = 1; n <= 20; n++) {
    await name().fill(`Volume ${n}`);
    await name().press('Enter');
    await expect.poll(() => name().inputValue()).toBe('');
    expect(await name().evaluate((input) => input.matches(':focus'))).toBe(true);
    expect(await kind().inputValue()).toBe('Manual');
  }
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  const { contents } = await app.running.detail(box.code);
  expect(contents).toHaveLength(20);
  expect(contents.filter((thing) => thing.seller)).toHaveLength(1);
  expect(contents.every((thing) => thing.oneOffKind === 'Manual')).toBe(true);
  await expect.poll(() => page.locator('.row-kind').count()).toBe(20);
});

it('keeps the Add page open, suggests previous kinds, and finds them with a title', async () => {
  await app.running.add({ name: 'Forest', oneOffKind: 'Map' });
  const place = await app.running.add({ name: 'Archive', type: 'location' });
  await page.goto(`/new?in=${place.code}`);
  await choose('One-off');
  await page.locator('datalist option[value=Map]').waitFor({ state: 'attached' });
  await kind().fill('Maps');
  await name().fill('TI-99 ports');
  await name().press('Enter');
  await page.locator('.added-one-off a').waitFor();
  expect(await name().inputValue()).toBe('');
  expect(await kind().inputValue()).toBe('Map');
  expect((await app.running.newest()).parent).toBe(place.id);
  for (const width of [382, 669, 1104]) {
    await page.setViewportSize({ width, height: 650 });
    await page.goto('/?q=map+ti-99');
    await page.locator('.row-kind', { hasText: 'Map' }).first().waitFor();
    await page.locator('.row', { hasText: 'TI-99 ports' }).first().click();
    await page.locator('p.kind', { hasText: 'Map' }).waitFor();
  }
});

it('keeps a corrected spelling of the only thing of its kind', async () => {
  const book = await app.running.add({ name: 'Atlas', oneOffKind: 'book' });
  await page.goto(`/${book.code}/edit`);
  await page.locator('datalist option[value=book]').waitFor({ state: 'attached' });
  await kind().fill('Book');
  await name().focus();
  expect(await kind().inputValue()).toBe('Book');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.locator('p.kind', { hasText: 'Book' }).waitFor();
  expect((await app.running.thing(book.code)).oneOffKind).toBe('Book');
});

it('adds a title once when the answer to it was lost', async () => {
  let isLost = false;
  await page.route('**/api/things', async (route) => {
    if (route.request().method() !== 'POST' || isLost) return route.continue();
    isLost = true;
    await route.fetch();
    await route.abort();
  });
  await page.goto('/new?as=one-off');
  await kind().fill('Paper');
  await name().fill('Field notes');
  await name().press('Enter');
  await page.getByText('Try this save again').waitFor();
  expect(await name().inputValue()).toBe('Field notes');
  await name().press('Enter');
  await page.locator('.added-one-off', { hasText: 'Field notes' }).waitFor();
  await name().fill('Field notes');
  await name().press('Enter');
  await expect.poll(() => app.running.search('field notes')).toHaveLength(2);
});

it('says why nothing can be added yet, also when the details are folded', async () => {
  await page.goto('/new?as=one-off');
  await kind().fill('Paper');
  await name().fill('Field notes');
  const details = page.locator('.optional-details summary');
  await details.click();
  const hint = page.locator('.optional-details .ticks', { hasText: 'Other things can go inside' }).locator('small');
  expect(await hint.evaluate((text) => text.ownerDocument.defaultView!.getComputedStyle(text).display)).toBe('block');
  await page.getByRole('button', { name: 'New attribute', exact: true }).click();
  await details.click();
  expect(await page.getByRole('button', { name: 'Finish the new attribute first' }).isDisabled()).toBe(true);
  await details.click();
  await page.locator('.new-attribute').getByRole('button', { name: 'Cancel' }).click();
  expect(await page.getByRole('button', { name: 'Add', exact: true }).isEnabled()).toBe(true);
});

it('edits an untyped asset both ways without asking for or losing its numbers', async () => {
  const asset = await app.running.add({ name: 'Assembly', serialNumber: 'DEMO-22', assetTag: 'LAB-2', identifiers: ['DEMO-ID'] });
  await page.goto(`/${asset.code}/edit`);
  await choose('One-off');
  await kind().fill('Paper');
  expect(await page.getByText('Serial number', { exact: true }).count()).toBe(0);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.locator('p.kind', { hasText: 'Paper' }).waitFor();
  await page.getByRole('link', { name: 'Edit', exact: true }).click();
  await choose('Asset');
  expect(await page.getByLabel('Serial number', { exact: true }).inputValue()).toBe('DEMO-22');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.locator('p.kind', { hasText: 'Asset' }).waitFor();
  expect(await app.running.thing(asset.code)).toEqual(asset);
});
