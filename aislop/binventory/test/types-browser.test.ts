import type { Browser, Locator, Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, expect, inject, it, vi } from 'vitest';
import type { Order } from '../src/shared/orders.js';
import type { CountedProduct } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';

const site = inject('site');
const AP = { vendor: 'Example', name: 'Example AP', model: 'EX-655-RW', partNumbers: ['EX-655-RW', 'Q1A38A'] };
let browser: Browser;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let known: CountedProduct;

vi.setConfig({ testTimeout: 40_000, hookTimeout: 60_000 });

beforeAll(async () => {
  browser = await openChromium();
});
const addType = async (input: object) => (await (await app.running.send('POST', '/api/products', input)).json()) as CountedProduct;
beforeEach(async () => {
  app = await serveBrowserApp(site);
  known = await addType(AP);
  await addType({ vendor: 'Sample', name: 'Network card', model: 'NC-2', partNumbers: ['0ABCDE'] });
});
afterEach(async () => {
  await page?.context().close();
  await app.close();
});

async function open(path: string, width: number) {
  page = await (await browser.newContext({ baseURL: app.address, viewport: { width, height: 844 } })).newPage();
  await page.goto(path);
}
const types = () => app.running.get<CountedProduct[]>('/api/products');
/** The label of a field can also hold a hint. */
const field = (label: string, within: Page | Locator = page) => within.getByLabel(new RegExp(`^${label}(?![a-z])`));
const button = (name: string | RegExp, within: Page | Locator = page) => within.getByRole('button', { name, exact: true });
const match = (action = 'Use', within: Page | Locator = page) => button(new RegExp(`^${action} Example AP\\.`), within);
const chosen = () =>
  page.getByRole('combobox', { name: 'Type', exact: true }).evaluate((node) => (node as unknown as { selectedOptions: { text: string }[] }).selectedOptions[0]!.text);
const noSidewaysScroll = async () =>
  expect(await page.locator('html').evaluate((html) => html.scrollWidth <= html.clientWidth)).toBe(true);

it('narrows Types by vendor, partial model and part number without opening an edit', async () => {
  await open('/types', 382);
  const filter = page.getByLabel('Filter types');
  const rows = page.locator('main .lists a');
  await filter.fill('example ex655');
  expect(await rows.allTextContents()).toEqual([expect.stringContaining('Example AP')]);
  await filter.fill('0a-bc');
  expect(await rows.allTextContents()).toEqual([expect.stringContaining('Network card')]);
  await filter.fill('Nothing like this');
  await page.getByText('No matching types.').waitFor();
  await filter.press('Escape');
  await rows.nth(1).waitFor();
  await noSidewaysScroll();
});

it.each([382, 1400])('keeps the filter of Types after a type was opened, and starts again without it, at %i px', async (width) => {
  await open('/types', width);
  const filter = page.getByLabel('Filter types');
  const rows = page.locator('main .lists a');
  await filter.pressSequentially('example ex');
  await expect.poll(() => rows.count()).toBe(1);
  await rows.click();
  await page.waitForURL(/\/types\/\d+$/);
  await page.goBack();
  await filter.waitFor();
  expect(await filter.inputValue()).toBe('example ex');
  expect(await rows.allTextContents()).toEqual([expect.stringContaining('Example AP')]);
  await page.reload();
  await filter.waitFor();
  expect(await filter.inputValue()).toBe('example ex');
  await page.goto('/types');
  await rows.nth(1).waitFor();
  expect(await filter.inputValue()).toBe('');
});

it('keeps a stale item edit on screen without undoing a pick on another device', async () => {
  const thing = await app.running.add({ name: 'Tape', type: 'consumable', quantity: 5 });
  await open(`/${thing.code}/edit`, 382);
  await field('Name').fill('Draft name');
  await app.running.act(thing.code, 'pick', { take: 2 });
  await button('Save').click();
  const message = page.getByText(/This changed while you were editing/);
  await message.waitFor();
  const box = (await message.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThan((await button('Save').boundingBox())!.y);
  expect(await field('Name').inputValue()).toBe('Draft name');
  expect(await app.running.thing(thing.code)).toMatchObject({ name: 'Tape', quantity: 3 });
});

it.each([390, 1400])('finds a type while an asset is added, and uses it with one tap, at %i px', async (width) => {
  await open('/new?as=asset', width);
  await field('Product').fill('ap');
  await match().waitFor();
  await page.getByText('Is it one of these types? If not, just go on.').waitFor();
  await field('Product').fill('');
  await match().waitFor({ state: 'detached' });

  await field('Part numbers').fill('q1a3');
  await match().waitFor();
  expect(await page.getByText('You already have a type').count()).toBe(0);
  await field('Part numbers').fill('q1a38a\nX-9');
  await page.getByText('You already have a type with the part number Q1A38A.').waitFor();
  await page.getByText('Same part number Q1A38A').waitFor();
  await noSidewaysScroll();
  await field('Part numbers').fill('q1a3\nX-9');
  await match().click();

  expect(await chosen()).toBe('Example AP (EX-655-RW)');
  expect(await field('Part numbers').inputValue()).toBe('X-9');
  expect(await field('Name').inputValue()).toBe('');
  expect(await field('Name').getAttribute('placeholder')).toBe('Example AP');
  await button('Add').click();
  await page.waitForURL(/\/itm-/);
  const added = await app.running.newest();
  expect(added.name).toBe('Example AP');
  expect(added.product).toMatchObject({ id: known.id, partNumbers: ['EX-655-RW', 'Q1A38A', 'X-9'] });
  expect(await types()).toHaveLength(2);
  const facts = page.locator('.facts');
  await facts.getByText('Vendor').waitFor();
  expect(await facts.getByText(/Example/).allTextContents()).toEqual(['Example']);
  expect(await facts.getByText(/EX-655-RW/).allTextContents()).toEqual(['AP, EX-655-RW']);
});

it.each([390, 1400])('adds another type with the same name to an asset, at %i px', async (width) => {
  await open('/new?as=asset', width);
  await field('Name').fill('Example AP');
  await match().waitFor();
  await field('Vendor').fill('Example');
  await field('Model').fill('EX-655-RW');
  await page.getByText('You already have a type with the part number EX-655-RW.').waitFor();
  await button('Add').click();
  await page.waitForURL(/\/itm-/);
  const { product } = await app.running.newest();
  expect(product).toMatchObject({ vendor: 'Example', name: 'Example AP', model: 'EX-655-RW', partNumbers: [] });
  expect(product!.id).not.toBe(known.id);
  expect(await types()).toHaveLength(3);
});

it('finds a type for an asset that is there already, or adds one', async () => {
  const { code } = await app.running.add({ name: 'Exmaple ap 655' });
  await open(`/${code}/edit`, 390);
  await match().click();
  expect(await field('Name').inputValue()).toBe('Exmaple ap 655');
  await button('Save').click();
  await page.waitForURL(`**/${code}`);
  expect((await app.running.thing(code)).product?.id).toBe(known.id);

  await page.goto(`/${code}/edit`);
  await page.getByRole('combobox', { name: 'Type', exact: true }).selectOption('');
  await match().waitFor();
  await field('Product').fill('AP');
  await field('Vendor').fill('Example');
  await button('Save').click();
  await page.waitForURL(`**/${code}`);
  expect((await app.running.thing(code)).product).toMatchObject({ name: 'AP', vendor: 'Example', model: '' });
  expect(await types()).toHaveLength(3);
});

it.each([390, 1400])('opens a type that is there already, or adds one with the same name, at %i px', async (width) => {
  await open('/types/new', width);
  await field('Product').fill('exampel ap');
  await match('Open').click();
  await page.waitForURL(`**/types/${known.id}`);
  expect(await field('Model').inputValue()).toBe('EX-655-RW');
  expect(await page.getByText('Is it one of these').count()).toBe(0);

  await page.goto('/types/new');
  await field('Vendor').fill('Example');
  await field('Product').fill('Example AP');
  await field('Model').fill('ex655rw');
  await page.getByText('You already have a type with the part number EX-655-RW.').waitFor();
  await noSidewaysScroll();
  await button('Add').click();
  await page.waitForURL('**/types');
  await page.getByRole('link', { name: 'Example AP ex655rw' }).waitFor();
  expect(await page.getByRole('link', { name: /Example AP/ }).allTextContents()).toEqual(
    expect.arrayContaining(['Example AP EX-655-RW, Q1A38A0', 'Example AP ex655rw0']),
  );
});

it.each([390, 1400])('finds a type for a line of an order, or adds one, at %i px', async (width) => {
  await open('/orders/new', width);
  const line = page.getByRole('group', { name: 'Line 1' });
  await field('Description', line).fill('Example wireless AP Q1A38A, used');
  const dialog = page.getByRole('dialog', { name: 'New type' });
  await button('New type for line 1').click();
  await dialog.getByText('Same part number Q1A38A').waitFor();
  await noSidewaysScroll();
  await match('Use', dialog).click();
  await dialog.waitFor({ state: 'detached' });
  expect(await line.getByRole('combobox').inputValue()).toBe(String(known.id));
  expect(await types()).toHaveLength(2);

  await button('Add a line').click();
  const second = page.getByRole('group', { name: 'Line 2' });
  await field('Description', second).fill('Example AP');
  await button('New type for line 2').click();
  await match('Use', dialog).waitFor();
  await button('Add the type', dialog).click();
  await dialog.waitFor({ state: 'detached' });
  await button('Save the order').click();
  await page.waitForURL('**/orders/1');
  const { lines } = await app.running.get<Order>('/api/orders/1');
  expect(lines.map(({ product }) => product?.id === known.id)).toEqual([true, false]);
  expect(lines[1]!.product).toMatchObject({ vendor: 'Example', name: 'AP' });
  expect(await types()).toHaveLength(3);
});

it('finds a type for something that arrives', async () => {
  const shelf = await app.running.add({ type: 'bin', name: 'Shelf' });
  const line = { description: 'Example AP, used', quantity: 2, unitMinor: null, lineMinor: null, productId: null };
  const order = { seller: 'example-surplus', orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null };
  const money = { currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [] };
  await app.running.send('POST', '/api/orders', { ...order, ...money, lines: [line] });
  await open(`/orders/1/receive/1?in=${shelf.code}`, 390);
  await match().click();
  await field('Serial number').fill('A-1');
  await button('Receive').click();
  await page.getByRole('heading', { name: 'Number 2 of 2' }).waitFor();
  const { lines } = await app.running.get<Order>('/api/orders/1');
  expect(lines[0]).toMatchObject({ received: 1, product: { id: known.id } });
  expect(await types()).toHaveLength(2);
});
