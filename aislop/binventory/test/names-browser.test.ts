import type { Browser, Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, expect, inject, it, vi } from 'vitest';
import { RANDOM_NAMES } from '../src/client/random-name.js';
import type { Order, OrderInput } from '../src/shared/orders.js';
import { isShelf, isTier, type CountedProduct, type Overview, type Thing } from '../src/shared/types.js';
import { drawnLabel, openChromium, serveBrowserApp } from './browser-app.js';
import { typeLikeScanner } from './scanner.js';
import { shown, tagOf } from './helpers.js';

const site = inject('site');
const RADIO = { vendor: 'Example', name: 'Access point EX-655', model: 'EX-655' };
let browser: Browser;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let shelf: Thing;

vi.setConfig({ testTimeout: 40_000, hookTimeout: 60_000 });

beforeAll(async () => {
  browser = await openChromium();
});
beforeEach(async () => {
  app = await serveBrowserApp(site);
  shelf = await app.running.add({ type: 'bin', name: 'Shelf' });
});
afterEach(async () => {
  await page?.context().close();
  await app.close();
});

async function open(path: string, width: number) {
  page = await (await browser.newContext({ baseURL: app.address, viewport: { width, height: 844 } })).newPage();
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
  await placeholder('Asset');
  await page.getByText('Bin', { exact: true }).click();
  await placeholder('Bin');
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
  await page.waitForURL(/\/itm-/);
  expect(await app.running.newest()).toMatchObject({
    name: 'Example EX-655',
    product: { vendor: 'Example', name: 'EX-655', model: 'EX-655', partNumbers: ['0ABCDE'] },
  });
});

it.each([390, 1400])('gives the default name again when the name is emptied, at %i px', async (width) => {
  const radio = await app.running.add({ name: 'Upstairs radio', product: RADIO, parent: shelf.id });
  await open(`/${radio.code}/edit`, width);
  expect(await name().inputValue()).toBe('Upstairs radio');
  await name().fill('');
  await placeholder('Example Access point EX-655');
  await button('Save').click();
  await page.getByRole('heading', { name: 'Example Access point EX-655', level: 1 }).waitFor();

  await page.goto(`/${shelf.code}/edit`);
  await name().fill('');
  await placeholder('Bin');
  await button('Save').click();
  await page.getByRole('heading', { name: 'Bin', level: 1 }).waitFor();
});

it('draws the default name on the label', async () => {
  await open('/new?as=asset', 390);
  await page.getByRole('checkbox', { name: 'Print its label' }).check();
  await page.getByRole('img', { name: 'Label for itm-example' }).waitFor();
  const label = () => expect.poll(() => drawnLabel(page));
  const unnamed = await drawnLabel(page);
  await name().fill('Asset');
  // The same name changes nothing that could be waited for, so the asset tag shows that it was drawn.
  await field('Asset tag').fill('LAB-001');
  await label().not.toBe(unnamed);
  await field('Asset tag').fill('');
  await label().toBe(unnamed);

  await name().fill('Example Access point');
  await label().not.toBe(unnamed);
  const named = await drawnLabel(page);
  await name().fill('');
  await label().toBe(unnamed);
  await field('Vendor').fill('Example');
  await field('Product').fill('Access point');
  await label().toBe(named);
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
  expect(await app.running.newest()).toMatchObject({ name: 'Example Access point EX-655', serialNumber: 'SN-5512' });
});

it.each(['add', 'edit'])('keeps the two stickers together in the tab order on %s', async (form) => {
  const item = await app.running.add({ name: 'Switch', serialNumber: 'DEMO-001', assetTag: 'LAB-001' });
  await open(form === 'add' ? '/new' : `/${item.code}/edit`, 382);
  await page.getByLabel('Serial number', { exact: true }).press('Tab');
  await page.keyboard.press('Tab');
  expect(await page.getByLabel(/^Asset tag/).evaluate((input) => input.matches(':focus'))).toBe(true);
});

it('stows something unknown without asking for more than its code', async () => {
  await open(`/stow/${shelf.code}`, 390);
  await page.getByRole('textbox', { name: 'What are you putting in?' }).fill('SN-5512');
  await page.getByRole('button', { name: /^Add something with the serial number/ }).click();
  await button('Add it here').click();
  await page.getByText('Stowed just now (1)').waitFor();
  expect(await app.running.newest()).toMatchObject({ name: 'Asset', serialNumber: 'SN-5512', parent: shelf.id });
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
  expect((await app.running.newest()).name).toBe('Example Access point EX-655');

  await receive(1);
  await placeholder('Asset');
  expect(await name().inputValue()).toBe('Two used radios');
  await name().fill('');
  await field('Vendor').fill('Sample');
  await placeholder('Sample');
  await button('It has no serial number').click();
  await page.getByText('Everything on this line has arrived.').waitFor();
  expect(await app.running.newest()).toMatchObject({ name: 'Sample', product: { vendor: 'Sample', name: 'Sample' } });

  await receive(2);
  await page.getByText('A consumable', { exact: true }).click();
  await name().fill('');
  await placeholder('Consumable');
  await button(`Add 5 to ${shown(shelf)}`).click();
  await page.locator('.arrivals a').filter({ hasText: 'Consumable' }).getByText('5 added').waitFor();
  expect(await app.running.newest()).toMatchObject({ name: 'Consumable', quantity: 5 });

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
  const offers = { Location: 'location', Shelf: 'bin', Bin: 'bin', Asset: 'asset', Consumable: 'consumable' };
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
    ...((await (await running.send('POST', '/api/shelves', { name: 'Rack', parent: attic.id, tiers: 1 })).json()) as Thing[]),
    await running.add({ name: 'Drill', parent: shelf.id }),
    await running.add({ type: 'consumable', name: 'Tape', parent: shelf.id }),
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

it('may roll a name that something else has, because its tag is another one, and gives numbers to several shelves', async () => {
  const [first, second] = RANDOM_NAMES as [string, string];
  const other = await app.running.add({ type: 'location', name: first });
  await openAt('/new?as=shelf', PHONE);
  await page.evaluate('Math.random = () => 0');
  expect([await roll(PHONE), await roll(PHONE)]).toEqual([first, second]);
  await button('More shelves').click();
  await page.getByText(`${second} 1, ${second} 2`).waitFor();
  await button('Add').click();
  await page.waitForURL('**/places');
  const { places } = await app.running.get<Overview>('/api/overview');
  expect(places.filter(isShelf).map((each) => each.name).sort()).toEqual([`${second} 1`, `${second} 2`]);
  expect(places.filter(isTier)).toHaveLength(8);

  await page.goto('/new?as=asset');
  await page.evaluate('Math.random = () => 0');
  await roll(PHONE);
  await button('Add').click();
  await page.waitForURL(/\/itm-/);
  await page.goto(`/?q=${encodeURIComponent(first)}`);
  const same = await app.running.newest();
  await expect.poll(async () => (await page.locator('.row .row-title').allInnerTexts()).sort()).toEqual([shown(other), shown(same)].sort());
  expect(tagOf(same)).not.toBe(tagOf(other));
});

it.each(SIZES)('keeps a rolled name when the type changes, on %s', async (...size) => {
  const { running } = app;
  const { code } = await running.add({ product: RADIO, parent: shelf.id });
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

const RX = { vendor: 'Example', name: 'RX', model: 'RX-41-US' };

it.each([390, 1400])('says how many things a change of the type renames, and shows the new names on open pages, at %i px', async (width) => {
  const { running } = app;
  const { product } = await running.add({ product: RX, parent: shelf.id });
  await running.add({ name: 'RX', product: { id: product!.id }, parent: shelf.id });
  await running.add({ name: 'Hallway', product: { id: product!.id }, parent: shelf.id });
  await open(`/types/${product!.id}/edit`, width);
  const other = await page.context().newPage();
  await other.goto(`/${shelf.code}`);
  const listed = () => other.locator('.rows .row-title .words', { hasText: /RX|Radio|Hallway/ }).allInnerTexts();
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
  await page.waitForURL(`**/types/${product!.id}`);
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

it.each([390, 1400])('says a name and its tag once to those who listen, at %i px', async (width) => {
  const { running } = app;
  const attic = await running.add({ type: 'location', name: 'Attic' });
  const [rack, level] = (await (await running.send('POST', '/api/shelves', { name: 'Rack', parent: attic.id, tiers: 1 })).json()) as Thing[];
  const jar = await running.add({ type: 'bin', name: 'Jar', parent: level!.id });
  const listener = await browser.newContext({ baseURL: app.address, viewport: { width, height: 844 } }).then(async (context) => {
    page = await context.newPage();
    return context.newCDPSession(page);
  });
  for (const place of [attic, rack!, jar]) {
    await page.goto(`/${place.code}`);
    await page.getByRole('heading', { name: place.name, level: 1 }).waitFor();
    const { nodes } = await listener.send('Accessibility.getFullAXTree');
    const heard = nodes
      .filter(({ ignored, role }) => !ignored && ['link', 'button', 'heading'].includes(String(role?.value)))
      .map(({ name, description }) => `${name?.value ?? ''}. ${description?.value ?? ''}`);
    expect(heard.filter((text) => /#[a-z\d]{6}/.test(text))).not.toEqual([]);
    expect(heard.filter((text) => /(#[a-z\d]{6}).*\1/s.test(text) || text.includes('\u2060'))).toEqual([]);
  }
});

it.each([390, 1400])('shows the tag of every name in a list, and draws no line under it, at %i px', async (width) => {
  const { running } = app;
  const attic = await running.add({ type: 'location', name: 'Attic' });
  const long = await running.add({ type: 'bin', name: `Christmas lights ${'and more lights '.repeat(9)}`.trim(), parent: attic.id });
  await open('/', width);
  const cutOff = (list: string) =>
    page.locator(`${list} .name-tag`).evaluateAll((tags) =>
      tags.filter((tag) => {
        const { left, right, bottom } = tag.getBoundingClientRect();
        const line = tag.closest('li')!.getBoundingClientRect();
        return left < line.left || right > line.right || bottom > line.bottom;
      }).map((tag) => tag.textContent),
    );
  for (const [path, list] of [['/history', '.history'], [`/${attic.code}`, '.rows'], ['/?q=i', '.rows']] as const) {
    await page.goto(path);
    await page.locator(list).getByText(tagOf(long)).first().waitFor();
    expect([path, await cutOff(list)]).toEqual([path, []]);
  }

  await page.goto('/history');
  await page.locator('.history a').first().hover();
  const drawn = (part: string) =>
    page.evaluate<string[]>(`(({ textDecorationLine, textDecorationColor }) => [textDecorationLine, textDecorationColor])(getComputedStyle(document.querySelector('.history a:has(.name-tag)${part}')))`);
  expect(await drawn('')).toEqual(['underline', 'rgba(0, 0, 0, 0)']);
  expect(await drawn(' .words')).toEqual(['underline', 'rgb(20, 24, 26)']);
  expect((await drawn(' .name-tag'))[0]).toBe('none');
});

it.each([390, 1400])('copies a name with its tag as it reads, at %i px', async (width) => {
  await open('/history', width);
  await page.locator('.history a').getByText(tagOf(shelf)).waitFor();
  await page.evaluate("getSelection().selectAllChildren(document.querySelector('.history a'))");
  await page.keyboard.press('ControlOrMeta+c');
  await page.goto('/');
  const search = page.getByRole('searchbox').first();
  await search.focus();
  await page.keyboard.press('ControlOrMeta+v');
  expect(await search.inputValue()).toBe(shown(shelf));
});

it.each([390, 1400])('leaves the same gap behind every name, and none in front of a tag on its own line, at %i px', async (width) => {
  const { running } = app;
  const attic = await running.add({ type: 'location', name: 'Attic' });
  const [rack, level] = (await (await running.send('POST', '/api/shelves', { name: 'Rack', parent: attic.id, tiers: 1 })).json()) as Thing[];
  const jar = await running.add({ type: 'bin', name: 'Jar', parent: level!.id });
  await open('/', width);
  const gaps = () =>
    page.evaluate<number[]>(`[...document.querySelectorAll('main .name-tag, .pane-list .name-tag')].map((tag) => {
      const words = tag.previousElementSibling;
      const [name, id] = [words.getBoundingClientRect(), tag.getBoundingClientRect()];
      const gap = id.top >= name.bottom ? id.left - name.left : id.left - name.right;
      return Math.round((gap / parseFloat(getComputedStyle(words).fontSize)) * 10) / 10;
    })`);
  for (const [path, expected] of [['/history', [0.4]], [`/stow/${jar.code}`, [0.4]], [`/${rack!.code}`, [0, 0.4]]] as const) {
    await page.goto(path);
    await page.locator('main, .pane-list').getByText(tagOf(jar)).first().waitFor();
    expect([path, [...new Set(await gaps())].sort()]).toEqual([path, expected]);
  }
});

it('keeps the tags out of the tree beside a page, but says them', async () => {
  const attic = await app.running.add({ type: 'location', name: 'Attic' });
  await open(`/${attic.code}`, 1400);
  const place = page.locator('.pane-tree').getByRole('link', { name: tagOf(attic) });
  await place.waitFor();
  expect((await place.locator('.name-tag').boundingBox())!.width).toBeLessThanOrEqual(1);
});
