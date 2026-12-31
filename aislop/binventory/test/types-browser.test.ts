import type { Browser, Locator, Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { Order } from '../src/shared/orders.js';
import type { CountedProduct, Thing } from '../src/shared/types.js';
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

const rows = () => page.locator('.rows-types .row');
const names = () => page.locator('.rows-types .row-title').allInnerTexts().then((all) => all.filter((name) => !name.startsWith('Name')));
const vendors = () => page.locator('.vendors a');
const address = () => page.url().slice(app.address.length);

it('retries a lost type deletion reply', async () => {
  await open(`/types/${known.id}/edit`, 382);
  const remove = async () => {
    await button('Delete').click();
    await button('Delete', page.getByRole('dialog')).click();
  };
  const path = `**/api/products/${known.id}?version=*`;
  await page.route(path, async (route) => {
    await route.fetch();
    await route.fulfill({ contentType: 'application/json', body: '{' });
  }, { times: 1 });
  await remove();
  await page.getByText('The server did not answer as expected.').waitFor();
  const retry = page.waitForResponse(path);
  await remove();
  expect((await retry).status()).toBe(204);
  await expect.poll(address).toBe('/types');
});

it('keeps a pending save from accepting more edits or taking over another page', async () => {
  await open(`/types/${known.id}/edit`, 382);
  const hold = Promise.withResolvers<void>();
  const saved = Promise.withResolvers<void>();
  await page.route(`**/api/products/${known.id}`, async (route) => {
    await hold.promise;
    await route.continue();
    saved.resolve();
  });
  await field('Model').fill('EX-1');
  try {
    await button('Save').click();
    expect(await field('Model').evaluate((input) => !!input.closest('[inert]'))).toBe(true);
    await page.getByRole('link', { name: 'Places', exact: true }).first().click();
    await page.waitForURL('**/places');
  } finally {
    hold.resolve();
  }
  await saved.promise;
  await expect.poll(async () => (await types()).find(({ id }) => id === known.id)?.model).toBe('EX-1');
  expect(address()).toBe('/places');
});

it('narrows Types by vendor, partial model and part number without opening an edit', async () => {
  await open('/types', 382);
  const filter = page.getByLabel('Filter types');
  await filter.fill('example ex655');
  expect(await rows().allTextContents()).toEqual([expect.stringContaining('Example AP')]);
  await filter.fill('0a-bc');
  expect(await rows().allTextContents()).toEqual([expect.stringContaining('Network card')]);
  await filter.fill('Nothing like this');
  await page.getByText('No matching types.').waitFor();
  await filter.press('Escape');
  await vendors().nth(2).waitFor();
  await noSidewaysScroll();
});

it.each([382, 1400])('keeps the filter of Types after a type was opened, and starts again without it, at %i px', async (width) => {
  await open('/types', width);
  const filter = page.getByLabel('Filter types');
  await filter.pressSequentially('example ex');
  await expect.poll(() => rows().count()).toBe(1);
  await rows().click();
  await page.waitForURL(`**/types/${known.id}?filter=*`);
  await page.goBack();
  await filter.waitFor();
  expect(await filter.inputValue()).toBe('example ex');
  await expect.poll(() => rows().allTextContents()).toEqual([expect.stringContaining('Example AP')]);
  await page.reload();
  await filter.waitFor();
  expect(await filter.inputValue()).toBe('example ex');
  await page.goto('/types');
  await vendors().nth(2).waitFor();
  expect(await filter.inputValue()).toBe('');
});

describe('the vendors, their types and the open type', () => {
  let shelf: Thing;
  beforeEach(async () => {
    shelf = await app.running.add({ type: 'bin', name: 'Shelf' });
    await addType({ vendor: 'Example', name: 'Lamp', model: 'L-10', partNumbers: ['B0TEST0001'] });
    await addType({ vendor: 'Example', name: 'Cable', model: 'L-2', partNumbers: [] });
    await addType({ vendor: '', name: 'Folding table', model: '', partNumbers: [] });
    await app.running.add({ name: 'Hallway', product: { id: known.id }, parent: shelf.id, serialNumber: 'A-77' });
    await app.running.add({ name: 'Spare', product: { id: known.id } });
  });
  const heading = (name: string) => page.locator('main h1', { hasText: name });
  const shownIn = (column: string) => page.locator(`${column} [aria-current]`);

  it('stand next to each other on the desktop, and the address says what is open', async () => {
    await open('/types', 1600);
    await rows().first().waitFor();
    expect(await vendors().allInnerTexts()).toEqual(['All\n5', 'Example\n3', 'Sample\n1', 'No vendor\n1']);
    expect(await names()).toEqual(['Example AP', 'Example Cable', 'Example Lamp', 'Sample Network card', 'Folding table']);

    await vendors().filter({ hasText: 'Example' }).click();
    await expect.poll(names).toEqual(['AP', 'Cable', 'Lamp']);
    expect(address()).toBe('/types?vendor=Example');
    await rows().filter({ hasText: 'AP' }).click();
    await heading('Example AP').waitFor();
    expect(address()).toBe(`/types/${known.id}`);
    expect(await shownIn('.vendors').innerText()).toContain('Example');
    expect(await shownIn('.rows-types').innerText()).toContain('AP');
    const [left, middle, right] = await Promise.all(['.pane-tree', '.pane-list', 'main'].map(async (part) => (await page.locator(part).boundingBox())!));
    expect([left!.x + left!.width <= middle!.x + 1, middle!.x + middle!.width <= right!.x + 1]).toEqual([true, true]);

    const things = page.locator('main .rows');
    expect(await things.innerText()).toMatch(/Hallway[^]*Shelf[^]*A-77[^]*Spare/);
    await page.goBack();
    await expect.poll(address).toBe('/types?vendor=Example');
    await page.goForward();
    await heading('Example AP').waitFor();
    await page.reload();
    await heading('Example AP').waitFor();
    await expect.poll(() => shownIn('.vendors').innerText()).toContain('Example');
    await vendors().filter({ hasText: 'No vendor' }).click();
    await expect.poll(names).toEqual(['Folding table']);
    expect(address()).toBe('/types?vendor=');
    await vendors().first().click();
    await rows().filter({ hasText: 'Sample' }).click();
    await heading('Sample Network card').waitFor();
    expect(await names()).toHaveLength(5);
    await button('Close').click();
    await expect.poll(address).toBe('/types?list=all');
  });

  it('are reached with the arrow keys and sorted by every column', async () => {
    await open('/types?vendor=Example', 1600);
    await rows().first().waitFor();
    await vendors().filter({ hasText: 'Example' }).focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(address).toBe('/types?vendor=Sample');
    await page.keyboard.press('ArrowUp');
    await expect.poll(address).toBe('/types?vendor=Example');
    await button('Sort by Model').click();
    await expect.poll(names).toEqual(['AP', 'Cable', 'Lamp']);
    await button('Model, ascending').click();
    await expect.poll(names).toEqual(['Lamp', 'Cable', 'AP']);
    await button('Sort by Qty').click();
    await button('Qty, ascending').click();
    await expect.poll(async () => (await names())[0]).toBe('AP');
    await rows().first().click();
    await heading('Example AP').waitFor();
    await page.keyboard.press('ArrowDown');
    await expect.poll(address).not.toBe(`/types/${known.id}`);
    await expect.poll(() => shownIn('.rows-types').innerText()).not.toContain('AP');
  });

  it('are searched all at once, whatever vendor is open, and an open form stays', async () => {
    await open('/types?vendor=Sample', 1600);
    const filter = page.getByLabel('Filter types');
    await filter.pressSequentially('b0test');
    await expect.poll(names).toEqual(['Example Lamp']);
    expect(await shownIn('.vendors').innerText()).toContain('All');
    await rows().click();
    await heading('Example Lamp').waitFor();
    await page.getByRole('link', { name: 'Edit', exact: true }).click();
    await field('Model').fill('L-11');
    expect(address()).toMatch(/^\/types\/\d+\/edit\?filter=b0test$/);
    await filter.fill('table');
    await expect.poll(names).toEqual(['Folding table']);
    expect(await field('Model').inputValue()).toBe('L-11');
    await button('Save').click();
    await page.locator('.facts').getByText('L-11').waitFor();
    for (const step of ['/types?filter=b0test', '/types?vendor=Sample']) {
      while (address() !== step) await page.goBack();
      await expect.poll(address).toBe(step);
    }
  });

  it.each([382, 669])('come one after the other on a phone, at %i px', async (width) => {
    await open('/types', width);
    await vendors().filter({ hasText: 'Example' }).click();
    await heading('Example').waitFor();
    await expect.poll(names).toEqual(['AP', 'Cable', 'Lamp']);
    await noSidewaysScroll();
    if (width === 669) expect(new Set(await rows().evaluateAll((all) => all.map((row) => row.getBoundingClientRect().height)))).toEqual(new Set([44]));
    await rows().first().click();
    await heading('Example AP').waitFor();
    expect(await page.locator('main .rows').innerText()).toMatch(/Hallway[^]*Shelf[^]*A-77[^]*Spare/);
    await noSidewaysScroll();
    await page.goBack();
    await page.goBack();
    await vendors().first().click();
    await heading('All types').waitFor();
    await expect.poll(() => rows().count()).toBe(5);
  });

  it('keep long names and numbers in their own columns on an open phone', async () => {
    const long = 'Precision instrument with a name that is much too long for one line of any phone';
    await addType({ vendor: 'Example', name: long, model: 'MODEL-WITH-A-VERY-LONG-NUMBER-2000', partNumbers: ['900-22001-07', '900-22001-08', '900-22001-09'] });
    await open('/types?vendor=Example', 669);
    const row = rows().filter({ hasText: long });
    await row.waitFor();
    const boxes = await row.locator('.row-title, .row-model, .row-parts, .row-stock').evaluateAll((parts) =>
      parts.map((part) => { const { left, right } = part.getBoundingClientRect(); return { left, right }; }));
    expect(boxes).toHaveLength(4);
    expect(boxes.slice(1).every(({ left }, index) => left >= boxes[index]!.right)).toBe(true);
    await noSidewaysScroll();
  });

  it('stand in two panes on an open phone on its side', async () => {
    await open('/types', 951);
    await vendors().filter({ hasText: 'Example' }).click();
    const tree = page.getByRole('navigation', { name: 'Types' });
    expect(await tree.locator('[aria-current]').innerText()).toContain('Example');
    await page.locator('main .row').first().click();
    await heading('Example AP').waitFor();
    const list = page.getByRole('region', { name: 'Example' });
    expect(await list.locator('[aria-current]').innerText()).toContain('AP');
    expect(await tree.count()).toBe(0);
    await noSidewaysScroll();
    await button('Close').click();
    await tree.waitFor();
    expect(address()).toBe('/types?vendor=Example');
  });

  const counts = () => vendors().allInnerTexts();
  const edit = async (label: string, value: string) => {
    await page.getByRole('link', { name: 'Edit', exact: true }).click();
    await field(label).fill(value);
    await button('Save').click();
  };

  it('follow a type to another vendor as soon as that is saved', async () => {
    await open('/types?vendor=Example', 1600);
    await rows().filter({ hasText: 'Lamp' }).click();
    await edit('Vendor', 'Sample');
    await heading('Sample Lamp').waitFor();
    await expect.poll(counts).toEqual(['All\n5', 'Example\n2', 'Sample\n2', 'No vendor\n1']);
    expect(await names()).toEqual(['Lamp', 'Network card']);
    expect(await shownIn('.vendors').innerText()).toContain('Sample');
    expect(await shownIn('.rows-types').innerText()).toContain('Lamp');
    await edit('Vendor', 'Maple');
    await heading('Maple Lamp').waitFor();
    await expect.poll(counts).toEqual(['All\n5', 'Example\n2', 'Maple\n1', 'Sample\n1', 'No vendor\n1']);
    expect(await names()).toEqual(['Lamp']);
  });

  it('show every type for a vendor that lost its last one, also after going back', async () => {
    await open('/types?vendor=Sample', 1600);
    await rows().first().click();
    await edit('Vendor', 'Example');
    await expect.poll(counts).toEqual(['All\n5', 'Example\n4', 'No vendor\n1']);
    while (address() !== '/types?vendor=Sample') await page.goBack();
    await expect.poll(names).toHaveLength(5);
    expect(await shownIn('.vendors').innerText()).toContain('All');
    await page.setViewportSize({ width: 382, height: 580 });
    await heading('All types').waitFor();
    expect(await rows().count()).toBe(5);
  });

  it('move a type in a sorted list when it gets another name', async () => {
    await open('/types?list=all', 1600);
    await button('Sort by Name').click();
    await rows().filter({ hasText: 'Lamp' }).click();
    await edit('Vendor', 'Zeta');
    await expect.poll(names).toEqual(['Example AP', 'Example Cable', 'Folding table', 'Sample Network card', 'Zeta Lamp']);
  });

  it('show what was saved even if the lists cannot be loaded at first', async () => {
    await open('/types?vendor=Example', 1600);
    await rows().filter({ hasText: 'Lamp' }).click();
    await heading('Example Lamp').waitFor();
    await page.getByRole('link', { name: 'Edit', exact: true }).click();
    await field('Vendor').fill('Sample');
    let failures = 0;
    await page.route('**/api/products', (route) => (failures++ < 2 ? route.fulfill({ status: 503, body: 'no healthy server' }) : route.continue()));
    await button('Save').click();
    await heading('Sample Lamp').waitFor();
    await expect.poll(counts, { timeout: 10_000 }).toEqual(['All\n5', 'Example\n2', 'Sample\n2', 'No vendor\n1']);
    expect(await names()).toEqual(['Lamp', 'Network card']);
  });

  it.each([382, 669])('show what was saved on every step of a phone, at %i px', async (width) => {
    await open('/types', width);
    await vendors().filter({ hasText: 'Example' }).click();
    await rows().filter({ hasText: 'Lamp' }).click();
    await edit('Vendor', 'Sample');
    await heading('Sample Lamp').waitFor();
    while (address() !== '/types?vendor=Example') await page.goBack();
    await expect.poll(names).toEqual(['AP', 'Cable']);
    await page.goBack();
    await expect.poll(counts).toEqual(['All\n5', 'Example\n2', 'Sample\n2', 'No vendor\n1']);
  });

  it('get a new type of the vendor that is open, and lose one that nothing uses', async () => {
    await open('/types?vendor=Sample', 1600);
    await page.getByRole('link', { name: 'Add a type' }).click();
    expect(await field('Vendor').inputValue()).toBe('Sample');
    await field('Product').fill('Radio');
    await button('Add').click();
    await heading('Sample Radio').waitFor();
    await expect.poll(names).toEqual(['Network card', 'Radio']);
    expect((await counts())[2]).toBe('Sample\n2');
    await page.getByRole('link', { name: 'Edit', exact: true }).click();
    await button('Delete').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(address).toBe('/types');
    await expect.poll(names).toHaveLength(5);
    expect(await counts()).toEqual(['All\n5', 'Example\n3', 'Sample\n1', 'No vendor\n1']);
  });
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
  await page.locator('.facts').getByText('EX-655-RW').waitFor();
  expect(await page.getByText('Is it one of these').count()).toBe(0);

  await page.goto('/types/new');
  await field('Vendor').fill('Example');
  await field('Product').fill('Example AP');
  await field('Model').fill('ex655rw');
  await page.getByText('You already have a type with the part number EX-655-RW.').waitFor();
  await noSidewaysScroll();
  await button('Add').click();
  await page.locator('.facts').getByText('ex655rw').waitFor();
  expect(address()).toMatch(/^\/types\/\d+$/);
  await page.goto('/types?vendor=Example');
  await expect.poll(async () => (await rows().allTextContents()).sort()).toEqual(['APEX-655-RWQ1A38A0', 'APex655rw0']);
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
