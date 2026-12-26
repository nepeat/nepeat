import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { Order, OrderInput } from '../src/shared/orders.js';
import type { CountedProduct, Thing } from '../src/shared/types.js';
import { launchChromium, serveBrowserApp } from './browser-app.js';
import { typeLikeScanner } from './scanner.js';

const directory = mkdtempSync(join(tmpdir(), 'binventory-names-'));
const RADIO = { vendor: 'Example', name: 'Access point EX-655', model: 'EX-655' };
let browser: Browser;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let shelf: Thing;

vi.setConfig({ testTimeout: 40_000, hookTimeout: 60_000 });

beforeAll(async () => {
  await build({ logLevel: 'error', build: { outDir: directory } });
  browser = await launchChromium();
});
afterAll(async () => {
  await browser?.close();
  rmSync(directory, { recursive: true });
});
beforeEach(async () => {
  app = await serveBrowserApp(directory);
  shelf = await app.running.add({ type: 'bin', name: 'Shelf' });
});
afterEach(async () => {
  await page?.context().close();
  await app.close();
});

async function open(path: string, width: number) {
  page = await (await browser.newContext({ baseURL: app.address, viewport: { width, height: 844 } })).newPage();
  page.setDefaultTimeout(8000);
  await page.goto(path);
}
const field = (label: string) => page.getByLabel(new RegExp(`^${label}(?![a-z])`));
const name = () => page.getByRole('textbox', { name: 'Name', exact: true });
const button = (label: string) => page.getByRole('button', { name: label, exact: true });
const placeholder = (text: string) => expect.poll(() => name().getAttribute('placeholder')).toBe(text);
const thing = (code: string) => app.running.thing(code);
const types = () => app.running.get<CountedProduct[]>('/api/products');

it.each([390, 1400])('shows what something without a name will be called, and saves that, at %i px', async (width) => {
  await open(`/new?as=asset&in=${shelf.code}`, width);
  await placeholder('Asset ITM-0001');
  await page.getByText('Portable bin', { exact: true }).click();
  await placeholder('Bin BIN-002');
  await page.getByText('Asset', { exact: true }).click();
  await field('Vendor').fill('Example');
  await placeholder('Example');
  await field('Part numbers').fill('0ABCDE');
  await placeholder('Example 0ABCDE');
  await field('Model').fill('EX-655');
  await placeholder('Example EX-655');
  await field('Product').fill('Example access point');
  await placeholder('Example access point');
  await field('Product').fill('');
  await button('Add').click();
  await page.waitForURL(/ITM-0001/);
  expect(await thing('ITM-0001')).toMatchObject({
    name: 'Example EX-655',
    product: { vendor: 'Example', name: 'EX-655', model: 'EX-655', partNumbers: ['0ABCDE'] },
  });
});

it.each([390, 1400])('gives the default name again when the name is emptied, at %i px', async (width) => {
  const radio = await app.running.add({ name: 'Upstairs radio', product: RADIO, parent: shelf.code });
  await open(`/${radio.code}/edit`, width);
  expect(await name().inputValue()).toBe('Upstairs radio');
  await name().fill('');
  await placeholder('Example Access point EX-655');
  await button('Save').click();
  await page.getByRole('heading', { name: 'Example Access point EX-655', level: 1 }).waitFor();

  await page.goto(`/${shelf.code}/edit`);
  await name().fill('');
  await placeholder(`Bin ${shelf.code}`);
  await button('Save').click();
  await page.getByRole('heading', { name: `Bin ${shelf.code}`, level: 1 }).waitFor();
});

it('draws the default name on the label', async () => {
  await open('/new?as=asset', 390);
  await page.getByRole('checkbox', { name: 'Print its label' }).check();
  await page.getByRole('img', { name: 'Label for ITM-0001' }).waitFor();
  const settled = async () => {
    await page.waitForTimeout(500);
    return page.locator('canvas').evaluate((canvas) => (canvas as unknown as { toDataURL(): string }).toDataURL());
  };
  const unnamed = await settled();
  await name().fill('Asset ITM-0001');
  expect(await settled()).toBe(unnamed);
  await name().fill('');
  await field('Vendor').fill('Example');
  await field('Product').fill('Access point');
  const described = await settled();
  expect(described).not.toBe(unnamed);
  await name().fill('Example Access point');
  expect(await settled()).toBe(described);
});

it('does not save at the Enter of a scanner before it is known what this is', async () => {
  await app.running.send('POST', '/api/products', RADIO);
  await open('/stow', 1400);
  await button('New item').click();
  const dialog = page.getByRole('dialog', { name: 'New item' });
  const focused = () => name().evaluate((node) => node === node.ownerDocument.activeElement);
  await expect.poll(focused).toBe(true);
  const serial = dialog.getByRole('textbox', { name: 'Serial number', exact: true });
  await serial.focus();
  await typeLikeScanner(page, 'SN-5512\n');
  await page.waitForTimeout(300);
  expect([await serial.inputValue(), await app.running.search('SN-5512')]).toEqual(['SN-5512', []]);

  await dialog.getByRole('combobox', { name: 'Type', exact: true }).selectOption({ index: 1 });
  await serial.press('Enter');
  await dialog.waitFor({ state: 'detached' });
  expect(await thing('ITM-0001')).toMatchObject({ name: 'Example Access point EX-655', serialNumber: 'SN-5512' });
});

it('stows something unknown without asking for more than its code', async () => {
  await open(`/stow/${shelf.code}`, 390);
  await page.getByRole('textbox', { name: 'What are you putting in?' }).fill('SN-5512');
  await page.getByRole('button', { name: /^Add something with the serial number/ }).click();
  await button('Add it here').click();
  await page.getByText('Stowed just now (1)').waitFor();
  expect(await thing('ITM-0001')).toMatchObject({ name: 'Asset ITM-0001', serialNumber: 'SN-5512', parent: shelf.code });
});

it.each([390, 1400])('names what arrives with an order, at %i px', async (width) => {
  const [{ id }] = await app.running.send('POST', '/api/products', RADIO).then(types) as [CountedProduct];
  const line = { description: 'Two used radios', unitMinor: null, lineMinor: null, productId: null };
  const { lines } = (await (await app.running.send('POST', '/api/orders', {
    seller: 'example-surplus', orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null,
    currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [],
    lines: [{ ...line, quantity: 1, productId: id }, { ...line, quantity: 1 }, { ...line, quantity: 5 }, { ...line, quantity: 1, productId: id }],
  } satisfies OrderInput)).json()) as Order;
  const receive = (index: number) => page.goto(`/orders/1/receive/${lines[index]!.id}?in=${shelf.code}`);

  await open('/', width);
  await receive(0);
  await placeholder('Example Access point EX-655');
  expect(await name().inputValue()).toBe('');
  await button('It has no serial number').click();
  await page.getByText('Everything on this line has arrived.').waitFor();
  expect((await thing('ITM-0001')).name).toBe('Example Access point EX-655');

  await receive(1);
  await placeholder('Asset ITM-0002');
  expect(await name().inputValue()).toBe('Two used radios');
  await name().fill('');
  await field('Vendor').fill('Sample');
  await placeholder('Sample');
  await button('It has no serial number').click();
  await page.getByText('Everything on this line has arrived.').waitFor();
  expect(await thing('ITM-0002')).toMatchObject({ name: 'Sample', product: { vendor: 'Sample', name: 'Sample' } });

  await receive(2);
  await page.getByText('A consumable', { exact: true }).click();
  await name().fill('');
  await placeholder('Consumable ITM-0003');
  await button('Add 5 to Shelf').click();
  await page.getByText('5 added to Consumable ITM-0003').waitFor();
  expect(await thing('ITM-0003')).toMatchObject({ name: 'Consumable ITM-0003', quantity: 5 });

  await receive(3);
  await page.getByText('A consumable', { exact: true }).click();
  expect(await name().inputValue()).toBe('Access point EX-655');
});

const RX = { vendor: 'Example', name: 'RX', model: 'RX-41-US' };

it.each([390, 1400])('says how many things a change of the type renames, and shows the new names on open pages, at %i px', async (width) => {
  const { running } = app;
  const { product } = await running.add({ product: RX, parent: shelf.code });
  await running.add({ name: 'RX', product: { id: product!.id }, parent: shelf.code });
  await running.add({ name: 'Hallway', product: { id: product!.id }, parent: shelf.code });
  await open(`/types/${product!.id}`, width);
  const other = await page.context().newPage();
  await other.goto(`/${shelf.code}`);
  const listed = () => other.locator('.rows .row-title', { hasText: /RX|Radio|Hallway/ }).allInnerTexts();
  await expect.poll(async () => (await listed()).sort()).toEqual(['Example RX-41', 'Hallway', 'RX']);

  const note = page.getByText(/^Saving renames/);
  await field('Part numbers').fill('X-1');
  expect(await note.count()).toBe(0);
  await field('Model').fill('RX-41-RW');
  expect(await note.innerText()).toBe('Saving renames 1 thing to “Example RX-41”.');
  await field('Model').fill('RX-41-US');
  expect(await note.count()).toBe(0);
  await field('Vendor').fill('EXAMPLE');
  expect(await note.count()).toBe(0);
  await field('Product').fill('Radio');
  expect(await note.innerText()).toBe('Saving renames 2 things to “Example Radio”.');
  expect(await page.locator('html').evaluate((html) => html.scrollWidth <= html.clientWidth)).toBe(true);
  await button('Save').click();
  await page.waitForURL('**/types');
  await expect.poll(async () => (await listed()).sort()).toEqual(['Example Radio', 'Example Radio', 'Hallway']);
});

it.each([390, 1400])('shows the name that another type brings, unless someone named it, at %i px', async (width) => {
  const { running } = app;
  const { code } = await running.add({ product: RX });
  await running.send('POST', '/api/products', RADIO);
  await open(`/${code}/edit`, width);
  const type = page.getByRole('combobox', { name: 'Type', exact: true });
  await type.selectOption({ label: 'Example Access point EX-655' });
  await placeholder('Example Access point EX-655');
  expect(await name().inputValue()).toBe('');
  await type.selectOption({ label: 'Example RX (RX-41-US)' });
  expect(await name().inputValue()).toBe('Example RX-41');
  await name().fill('Hallway');
  await type.selectOption({ label: 'Example Access point EX-655' });
  expect(await name().inputValue()).toBe('Hallway');
  await name().fill('');
  await button('Save').click();
  await page.getByRole('heading', { name: 'Example Access point EX-655', level: 1 }).waitFor();
});
