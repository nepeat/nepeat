import type { BrowserContext, Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { SCANNED, type Attribute } from '../src/shared/attributes.js';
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

const button = (name: string) => page.getByRole('button', { name, exact: true });
const field = (label: string) => page.getByLabel(label, { exact: true });
const name = () => page.locator('input[name=name]');
const define = async (label: string, type: string) => {
  await button('New attribute').click();
  await field('Attribute name').fill(label);
  await page.getByRole('group', { name: 'What kind of value?' }).getByText(type, { exact: true }).click();
  await button('Create attribute').click();
  await button(`Remove ${label}`).waitFor();
};

it('expands a year typed with two digits in Bought on and date attributes', async () => {
  await page.goto('/new?as=asset');
  await name().fill('Lantern');
  await define('Inspected on', 'Date');
  for (const label of ['Bought on', 'Inspected on']) {
    await field(label).focus();
    await page.keyboard.type('110826');
    await name().focus();
    expect(await field(label).inputValue()).toBe('2026-11-08');
  }
  await button('Add').click();
  await page.waitForURL(/\/itm-/);
  const { thing, attributes } = await app.running.detail((await app.running.newest()).id);
  expect(thing.purchaseDate).toBe('2026-11-08');
  expect(attributes).toMatchObject([{ name: 'Inspected on', value: '2026-11-08' }]);
});

it('leaves saved dates alone when editing other fields', async () => {
  const date = '0026-11-08';
  const item = await app.running.add({
    name: 'Lantern', purchaseDate: date, attributes: [{ name: 'Inspected on', type: 'date', value: date }],
  });
  await page.goto(`/${item.code}/edit`);
  await field('Bought on').focus();
  await field('Inspected on').focus();
  await name().fill('Orange lantern');
  await button('Save').click();
  await page.waitForURL(`**/${item.code}`);
  const { thing, attributes } = await app.running.detail(item.id);
  expect(thing.purchaseDate).toBe(date);
  expect(attributes).toMatchObject([{ value: date }]);
});

it('starts every one-off unscanned and updates To scan and History on one tap', async () => {
  await page.goto('/new?as=one-off');
  await field('Kind').fill('Paper');
  await field('Scanned').check();
  await name().fill('Receipts');
  await name().press('Enter');
  await page.locator('.added-one-off', { hasText: 'Receipts' }).waitFor();
  expect(await field('Scanned').isChecked()).toBe(false);
  await name().fill('Schematics');
  await name().press('Enter');
  await page.locator('.added-one-off', { hasText: 'Schematics' }).waitFor();
  await page.goto('/');
  await page.getByRole('link', { name: /To scan/ }).click();
  await page.locator('.row', { hasText: 'Schematics' }).click();
  const toggle = button('Scanned');
  expect(await toggle.innerText()).toBe('No');
  await toggle.click();
  await page.getByText('Scanned: Yes', { exact: true }).waitFor();
  expect(await toggle.getAttribute('aria-pressed')).toBe('true');
  expect(await app.running.get('/api/things?list=to_scan')).toEqual([]);
  await toggle.click();
  await page.getByText('Scanned: No', { exact: true }).waitFor();
  expect(await app.running.get('/api/things?list=to_scan')).toMatchObject([{ name: 'Schematics' }]);
});

it('defines and reuses typed values, edits one, and links a web address', async () => {
  await page.goto('/new?as=asset');
  await name().fill('Sampler');
  await field('Add attribute').selectOption({ label: 'Scanned' });
  await page.getByRole('group', { name: 'Scanned' }).getByText('Yes').click();
  await define('Guide', 'Text');
  await field('Guide').fill('https://example.org/guide');
  await define('Pages', 'Number');
  await field('Pages').fill('218');
  await define('Released', 'Date');
  await field('Released').fill('1990-04-11');
  await define('Indexed', 'Yes or no');
  await page.getByRole('group', { name: 'Indexed' }).getByText('No').click();
  await button('Add').click();
  await page.getByRole('link', { name: 'https://example.org/guide', exact: true }).waitFor();
  expect(await button('Indexed').getAttribute('aria-pressed')).toBe('false');
  await button('Indexed').click();
  await page.getByText('Indexed: Yes', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Edit', exact: true }).click();
  expect(await field('Released').inputValue()).toBe('1990-04-11');
  await field('Pages').fill('220');
  await button('Remove Guide').click();
  await button('Save').click();
  await page.getByText('Pages: 220', { exact: true }).waitFor();
  const { attributes } = await app.running.detail((await app.running.newest()).code);
  expect(attributes.map(({ name }) => name)).toEqual(['Indexed', 'Pages', 'Released', 'Scanned']);
  await page.goto('/new?as=consumable');
  await field('Add attribute').selectOption({ label: 'Pages' });
  expect(await field('Pages').getAttribute('type')).toBe('number');
  await page.goto('/new?as=bin');
  await name().waitFor();
  expect(await button('New attribute').count()).toBe(0);
});

it('goes on with an attribute whose answer was lost', async () => {
  let isLost = false;
  await page.route('**/api/attributes', async (route) => {
    if (route.request().method() !== 'POST' || isLost) return route.continue();
    isLost = true;
    await route.fetch();
    await route.abort();
  });
  await page.goto('/new?as=asset');
  await name().fill('Sampler');
  await button('New attribute').click();
  await field('Attribute name').fill('Edition');
  await page.getByRole('group', { name: 'What kind of value?' }).getByText('Text', { exact: true }).click();
  await button('Create attribute').click();
  await page.getByText('No connection.').waitFor();
  await button('Create attribute').click();
  await button('Remove Edition').waitFor();
  expect(await app.running.get<Attribute[]>('/api/attributes')).toHaveLength(5);
});

it('renames in one place and asks before removing values from every item', async () => {
  const attr = await (await app.running.send('POST', '/api/attributes', { name: 'Binding', type: 'text' })).json() as Attribute;
  const attributes = [{ id: attr.id, value: 'Spiral' }];
  const book = await app.running.add({ name: 'A', attributes });
  await app.running.add({ name: 'B', attributes });
  await page.goto('/attributes');
  await page.locator('li', { hasText: 'Binding' }).getByRole('button', { name: 'Rename' }).click();
  await field('Attribute name').fill('Cover');
  await page.getByRole('dialog').getByRole('button', { name: 'Rename' }).click();
  await page.locator('li', { hasText: 'Cover' }).waitFor();
  expect((await app.running.detail(book.id)).attributes[0]?.name).toBe('Cover');
  const remove = page.locator('li', { hasText: 'Cover' }).getByRole('button', { name: 'Delete' });
  await remove.click();
  await page.getByText(/removes its value from 2 things/).waitFor();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  expect((await app.running.detail(book.id)).attributes).toHaveLength(1);
  await remove.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await page.locator('li', { hasText: 'Cover' }).waitFor({ state: 'detached' });
  expect(await app.running.get('/api/attributes')).toMatchObject([
    { name: 'Matter code' }, { id: SCANNED }, { name: 'Z-Wave DSK' }, { name: 'Zigbee install code' },
  ]);
  expect((await app.running.detail(book.id)).attributes).toEqual([]);
});
