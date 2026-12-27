import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { RANDOM_NAMES } from '../src/client/random-name.js';
import type { Order, OrderInput } from '../src/shared/orders.js';
import { isShelf, isTier, type CountedProduct, type Overview, type Thing } from '../src/shared/types.js';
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

type Size = [what: string, viewport: { width: number; height: number }, isTouch: boolean];
const PHONE: Size = ['a closed phone', { width: 382, height: 580 }, true];
const DESKTOP: Size = ['a desktop', { width: 1280, height: 860 }, false];
const SIZES: Size[] = [PHONE, ['an open phone on its side', { width: 951, height: 585 }, true], DESKTOP];
const die = () => page.getByRole('button', { name: 'Roll a random name', exact: true });
const focusedOn = () => page.evaluate<string>("document.activeElement.name || document.activeElement.title || document.activeElement.tagName");
const isRandom = (value: string) => RANDOM_NAMES.includes(value);

async function openAt(path: string, [, viewport, isTouch]: Size, options: { reducedMotion?: 'reduce' } = {}) {
  page = await (await browser.newContext({ baseURL: app.address, viewport, hasTouch: isTouch, isMobile: isTouch, ...options })).newPage();
  page.setDefaultTimeout(8000);
  await page.goto(path);
}
/** Rolls with a finger or the mouse, and waits for the new name. */
async function roll([, , isTouch]: Size): Promise<string> {
  const before = await name().inputValue();
  await (isTouch ? die().tap() : die().click());
  await expect.poll(() => name().inputValue()).not.toBe(before);
  return name().inputValue();
}

it.each(SIZES)('rolls a name for everything that can be added, on %s', async (...size) => {
  await openAt('/', size);
  const offers = { Location: 'location', Shelf: 'bin', 'Stationary bin': 'bin', 'Portable bin': 'bin', Asset: 'asset', Consumable: 'consumable' };
  for (const [offer, type] of Object.entries(offers)) {
    await page.goto('/new');
    await page.locator('.form').getByText(offer, { exact: true }).click();
    const first = await roll(size);
    const second = await roll(size);
    expect([isRandom(first), isRandom(second), first === second]).toEqual([true, true, false]);
    await page.getByRole('status').getByText(second, { exact: true }).waitFor({ state: 'attached' });
    const [box, input] = [(await die().boundingBox())!, (await name().boundingBox())!];
    expect([box.width >= 44, box.height >= (size[2] ? 44 : 40)]).toEqual([true, true]);
    expect([box.y, box.y + box.height, box.x + box.width]).toEqual([input.y, input.y + input.height, input.x + input.width]);
    expect(await page.locator('html').evaluate((html) => html.scrollWidth <= html.clientWidth)).toBe(true);
    await button('Add').click();
    await page.getByRole('heading', { name: second, level: 1 }).waitFor();
    expect((await app.running.search(second)).find((each) => each.name === second)).toMatchObject({ name: second, type });
  }
});

it.each(SIZES)('rolls another name for what is there, and saves it only with Save, on %s', async (...size) => {
  const { running } = app;
  const attic = await running.add({ type: 'location', name: 'Attic' });
  const things = [
    attic,
    shelf,
    ...((await (await running.send('POST', '/api/shelves', { name: 'Rack', parent: attic.code, tiers: 1 })).json()) as Thing[]),
    await running.add({ name: 'Drill', parent: shelf.code }),
    await running.add({ type: 'consumable', name: 'Tape', parent: shelf.code }),
  ];
  await openAt('/', size);
  for (const { code, name: before } of things) {
    await page.goto(`/${code}/edit`);
    await roll(size);
    await page.goto(`/${code}`);
    expect((await running.thing(code)).name).toBe(before);
    await page.goto(`/${code}/edit`);
    expect(await name().inputValue()).toBe(before);
    const rolled = await roll(size);
    await button('Save').click();
    await page.waitForURL(`**/${code}`);
    expect((await running.thing(code)).name).toBe(rolled);
  }
});

it('offers no name that a place or a thing has, and gives numbers to several shelves', async () => {
  const [first, second, third, fourth, fifth] = RANDOM_NAMES as [string, string, string, string, string];
  await app.running.add({ type: 'location', name: first.toUpperCase() });
  const sold = await app.running.add({ name: second });
  await app.running.send('POST', `/api/things/${sold.code}/liquidate`, { state: 'thrown_out' });
  await app.running.add({ type: 'consumable', name: third });
  await openAt('/new?as=shelf', PHONE);
  await page.evaluate('Math.random = () => 0');
  expect(await roll(PHONE)).toBe(fourth);
  await button('More shelves').click();
  await page.getByText(`${fourth} 1, ${fourth} 2`).waitFor();
  await button('Add').click();
  await page.waitForURL('**/places');
  const { places } = await app.running.get<Overview>('/api/overview');
  expect(places.filter(isShelf).map((each) => each.name).sort()).toEqual([`${fourth} 1`, `${fourth} 2`]);
  expect(places.filter(isTier)).toHaveLength(8);
  await page.goto('/new?as=asset');
  await page.evaluate('Math.random = () => 0');
  expect(await roll(PHONE)).toBe(fifth);
});

it.each(SIZES)('keeps a rolled name when the type changes, on %s', async (...size) => {
  const { running } = app;
  const { code } = await running.add({ product: RADIO, parent: shelf.code });
  await running.send('POST', '/api/products', { vendor: 'Example', name: 'Switch', model: 'SW-8' });
  const other = { label: 'Example Switch (SW-8)' };
  const type = () => page.getByRole('combobox', { name: 'Type', exact: true });
  await openAt(`/${code}/edit`, size);
  const rolled = await roll(size);
  await type().selectOption(other);
  expect(await name().inputValue()).toBe(rolled);
  await button('Save').click();
  await page.waitForURL(`**/${code}`);
  expect(await thing(code)).toMatchObject({ name: rolled, product: { name: 'Switch' } });

  await page.goto('/new?as=asset');
  const added = await roll(size);
  await type().selectOption(other);
  expect(await name().inputValue()).toBe(added);
});

it.each(SIZES)('asks before a rolled name is thrown away, on %s', async (...size) => {
  await openAt(`/${shelf.code}`, size);
  await button('New item').click();
  const form = page.getByRole('dialog', { name: 'New item' });
  const rolled = await roll(size);
  await form.getByRole('button', { name: 'Cancel' }).click();
  await button('Keep it').click();
  expect(await name().inputValue()).toBe(rolled);
  await form.getByRole('button', { name: 'Cancel' }).click();
  await button('Discard').click();
  await form.waitFor({ state: 'detached' });
});

it('leaves the focus where it was', async () => {
  await openAt('/new?as=asset', PHONE);
  await roll(PHONE);
  expect(await focusedOn()).toBe('BODY');
  await name().tap();
  await roll(PHONE);
  expect(await focusedOn()).toBe('name');
  await page.context().close();

  await openAt('/new?as=asset', DESKTOP);
  await name().focus();
  await page.keyboard.press('Tab');
  expect(await focusedOn()).toBe('Roll a random name');
  for (const key of ['Enter', 'Space']) {
    const before = await name().inputValue();
    await page.keyboard.press(key);
    await expect.poll(() => name().inputValue()).not.toBe(before);
    expect(await focusedOn()).toBe('Roll a random name');
  }
  expect(page.url()).toContain('/new');
});

it('turns the die, but not for someone who wants less motion', async () => {
  const turns = () => die().evaluate((node) => (node as unknown as { getAnimations(options: object): unknown[] }).getAnimations({ subtree: true }).length);
  const pips = () => die().locator('.pips').getAttribute('d');
  for (const [options, expected] of [[{}, 1], [{ reducedMotion: 'reduce' }, 0]] as const) {
    await openAt('/new?as=asset', PHONE, options);
    expect(await turns()).toBe(0);
    await page.route('**/api/names', async (route) => {
      await page.waitForTimeout(100);
      await route.continue();
    });
    for (let count = 0; count < 3; count++) {
      const before = await pips();
      await die().tap();
      expect(await turns()).toBe(expected);
      expect(await pips()).not.toBe(before);
      await page.waitForTimeout(600);
    }
    await page.context().close();
  }
});

it('keeps what was typed while the names were on their way, and says when they do not come', async () => {
  await openAt('/new?as=asset', PHONE);
  let answer = () => {};
  const asked = new Promise<void>((resolve) => {
    void page.route('**/api/names', async (route) => {
      resolve();
      await new Promise<void>((go) => (answer = go));
      await route.continue();
    });
  });
  await die().tap();
  await asked;
  await name().fill('Lamp');
  const answered = page.waitForResponse('**/api/names');
  answer();
  await answered;
  await page.waitForTimeout(200);
  expect(await name().inputValue()).toBe('Lamp');

  await page.unroute('**/api/names');
  await page.route('**/api/names', (route) => route.abort());
  await die().tap();
  await page.getByRole('alert').getByText('No connection.').waitFor();
  expect(await name().inputValue()).toBe('Lamp');
  await page.unroute('**/api/names');
  await die().tap();
  await expect.poll(async () => isRandom(await name().inputValue())).toBe(true);
  expect(await page.getByRole('alert').count()).toBe(0);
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
