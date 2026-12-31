import type { Browser, Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, expect, inject, it, vi } from 'vitest';
import type { Lot } from '../src/shared/lots.js';
import type { Order } from '../src/shared/orders.js';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';

const CLOSED = { width: 382, height: 580 };
const OPEN = { width: 669, height: 867 };
const DESKTOP = { width: 1280, height: 800 };
const SIZES = [['a closed phone', CLOSED], ['an open phone', OPEN], ['a desktop', DESKTOP]] as const;
const LOT = { number: '', date: '2031-05', kind: 'best_by', quantity: 2 } as const;

const site = inject('site');
let browser: Browser;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let tin: Thing;
let box: Thing;
let treats: Thing;
let problems: string[];

vi.setConfig({ testTimeout: 40_000, hookTimeout: 60_000 });

beforeAll(async () => {
  browser = await openChromium();
});
beforeEach(async () => {
  app = await serveBrowserApp(site);
  problems = [];
  const { add } = app.running;
  const pantry = await add({ type: 'location', name: 'Pantry' });
  tin = await add({ type: 'bin', name: 'Treat tin', parent: pantry.id });
  box = await add({ type: 'bin', name: 'Travel box', parent: pantry.id });
  treats = await add({ type: 'consumable', name: 'Cat treats', barcode: '4006381333931', parent: tin.id, quantity: 1 });
});
afterEach(async () => {
  await page?.context().close();
  await app?.close();
  expect(problems).toEqual([]);
});

async function open(path: string, viewport: { width: number; height: number }) {
  page = await browser.newPage({ baseURL: app.address, viewport, hasTouch: viewport !== DESKTOP });
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto(path);
}
const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const row = (name: string) => page.locator('.rows > li').filter({ hasText: name });
const dialog = () => page.getByRole('dialog');
const message = () => page.locator('.moved');
const now = () => app.running.thing(treats.id);
const useUp = () => app.running.act(treats.id, 'pick', { take: 1 });

it.each(SIZES)('leaves the bin with the last Take on %s, says so, and Undo brings it back', async (_, size) => {
  await open(`/${tin.code}`, size);
  await button(/^Take one Cat treats/).click();
  await message().getByText('is used up and no longer in Treat tin').waitFor();
  await expect.poll(() => row('Cat treats').count()).toBe(0);
  await page.getByText('Nothing in here yet.').first().waitFor();
  expect(await now()).toMatchObject({ quantity: 0, parent: tin.id });
  const box = (await message().boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(8);
  expect(box.x + box.width).toBeLessThanOrEqual(size.width - 8);
  await message().getByRole('button', { name: 'Undo' }).click();
  await message().getByText('is back in Treat tin').waitFor();
  await row('Cat treats').locator('.badge').getByText('1 left').waitFor();
  expect(await now()).toMatchObject({ quantity: 1, parent: tin.id });
});

it.each(SIZES)('is found on %s with its last place, and Stow offers that one first', async (_, size) => {
  await useUp();
  await open('/?q=treats', size);
  const found = page.locator('.rows-search > li').filter({ hasText: 'Cat treats' });
  await found.getByText('Out', { exact: true }).waitFor();
  expect(await found.innerText()).toMatch(/Last in\s*Treat tin/);
  expect(await found.innerText()).not.toContain('Stored');
  expect(await found.getByRole('button', { name: /^Take/ }).isDisabled()).toBe(true);
  await found.getByRole('button', { name: 'Stow Cat treats, 0 left' }).click();
  await dialog().getByText('Last place').waitFor();
  expect(await dialog().innerText()).toMatch(/Into\s*Treat tin/);
  await dialog().getByRole('button', { name: 'More to stow' }).click();
  await dialog().getByRole('button', { name: 'Stow 2' }).click();
  await found.getByText('2 left').waitFor();
  expect(await now()).toMatchObject({ quantity: 2, parent: tin.id });
});

it('takes its last place back only if nobody chooses another, from its own page', async () => {
  await open(`/${treats.code}`, CLOSED);
  await button('Take 1').click();
  await message().getByText('is used up').waitFor();
  await page.getByText('Last in', { exact: true }).waitFor();
  expect(await page.getByRole('link', { name: 'Move', exact: true }).and(page.locator('main a')).count()).toBe(0);
  await page.locator('.stock').getByRole('button', { name: 'Stow' }).click();
  await dialog().getByRole('button', { name: 'Change place' }).click();
  expect(await dialog().getByRole('button', { name: 'Stow 1' }).isDisabled()).toBe(true);
  await dialog().getByRole('button', { name: /^Travel box/ }).click();
  await page.goBack();
  await button('Keep it').click();
  await dialog().getByRole('button', { name: 'Stow 1' }).click();
  await page.locator('.title-line').getByText('1 left').waitFor();
  expect(await now()).toMatchObject({ quantity: 1, parent: box.id });
});

it('goes into the bin somebody is stowing into when its barcode is scanned, and is not added twice by name', async () => {
  await useUp();
  await open(`/stow/${box.code}`, CLOSED);
  const field = page.getByLabel('What are you putting in?');
  await field.fill('4006381333931');
  await field.press('Enter');
  await dialog().getByText('Travel box').waitFor();
  expect(await dialog().getByRole('button', { name: 'Change place' }).count()).toBe(0);
  await dialog().getByRole('button', { name: 'Stow 1' }).click();
  await page.getByRole('heading', { name: 'Stowed just now (1)' }).waitFor();
  expect(await now()).toMatchObject({ quantity: 1, parent: box.id });
  await useUp();
  await field.fill('cat treats');
  await button('Add “cat treats” as new').click();
  await dialog().getByRole('button', { name: 'Stow 1' }).click();
  await expect.poll(async () => (await now()).quantity).toBe(1);
  expect(await app.running.search('cat treats')).toHaveLength(1);
  await useUp();
  await field.fill('cat treats');
  await button('Add “cat treats” as new').click();
  await dialog().getByRole('button', { name: 'Add a new one instead' }).click();
  await expect.poll(async () => (await app.running.search('cat treats')).length).toBe(2);
});

it('asks before the form for something new repeats it, with the quantity that was typed', async () => {
  await useUp();
  await open(`/new?as=consumable&in=${box.code}`, CLOSED);
  await page.getByLabel(/^Name/).fill('Cat treats');
  await page.getByLabel(/^Quantity/).fill('6');
  await button('Add').click();
  await dialog().getByRole('button', { name: 'Stow 6' }).click();
  await page.waitForURL(`**/${treats.code}`);
  expect(await now()).toMatchObject({ quantity: 6, parent: box.id });
});

it('keeps the lot from Add and allows only one choice while stowing it', async () => {
  const rice = await app.running.add({ name: 'Rice', type: 'consumable', parent: tin.id, food: true, lots: [] });
  await open(`/new?as=food&in=${box.code}`, CLOSED);
  await page.getByLabel('Name', { exact: true }).fill('Rice');
  const lot = page.getByRole('group', { name: 'Lot 1', exact: true });
  await lot.getByLabel('Quantity').fill('8');
  await lot.getByLabel('Lot number').fill('R7');
  await lot.getByLabel('Date', { exact: true }).fill('2030-02-01');
  await button('Add').click();
  await dialog().getByText('Add a new one instead').waitFor();
  expect(await dialog().getByLabel('Lot number').inputValue()).toBe('R7');
  expect(await dialog().getByLabel('Date', { exact: true }).inputValue()).toBe('2030-02-01');
  const hold = Promise.withResolvers<void>();
  await page.route(`**/api/things/${rice.id}/lot`, async (route) => {
    await hold.promise;
    await route.continue();
  });
  try {
    await button('Stow 8').click();
    await expect.poll(() => button('Add a new one instead').isDisabled()).toBe(true);
  } finally {
    hold.resolve();
  }
  await page.waitForURL(`**/${rice.code}`);
  expect((await app.running.thing(rice.id)).lots).toEqual([{ number: 'R7', date: '2030-02-01', kind: 'best_by', quantity: 8 }]);
});

const LOTS: [Lot, Lot] = [
  { number: 'R7', date: '2030-02-01', kind: 'best_by', quantity: 5 },
  { number: 'R9', date: '2030-08', kind: 'use_by', quantity: 3 },
];
const lotIn = (where: Page | ReturnType<typeof dialog>, at: number) => where.getByRole('group', { name: `Lot ${at}`, exact: true });

/** Fills in the lots in Add, and goes on to the question whether to stow them. */
async function addLots(name: string, lots: Lot[], where: Page | ReturnType<typeof dialog> = page) {
  await where.getByLabel('Name', { exact: true }).fill(name);
  for (const [index, { number, date, kind, quantity }] of lots.entries()) {
    if (index) await where.getByRole('button', { name: 'Add lot', exact: true }).click();
    const lot = lotIn(where, index + 1);
    await lot.getByLabel('Quantity').fill(String(quantity));
    await lot.getByLabel('Lot number').fill(number);
    await lot.getByLabel('Date type').selectOption(kind);
    if (date.length === 7) await lot.getByLabel('Month only').check();
    await lot.getByLabel('Date', { exact: true }).fill(date);
  }
  await where.getByRole('button', { name: 'Add', exact: true }).click();
  await dialog().getByText('Add a new one instead').waitFor();
}

it.each(SIZES)('stows every lot from Add with one tap on %s, and takes them all back with one Undo', async (_, size) => {
  const rice = await app.running.add({ name: 'Rice', type: 'consumable', parent: tin.id, food: true, lots: [] });
  await open(`/new?as=food&in=${box.code}`, size);
  await addLots('Rice', LOTS);
  for (const [index, { number, date, kind, quantity }] of LOTS.entries()) {
    const lot = lotIn(dialog(), index + 1);
    expect(await lot.getByLabel('Quantity').inputValue()).toBe(String(quantity));
    expect(await lot.getByLabel('Lot number').inputValue()).toBe(number);
    expect(await lot.getByLabel('Date type').inputValue()).toBe(kind);
    expect(await lot.getByLabel('Date', { exact: true }).inputValue()).toBe(date);
  }
  await button('Stow 8').click();
  await page.waitForURL(`**/${rice.code}`);
  expect(await app.running.thing(rice.id)).toMatchObject({ quantity: 8, lots: LOTS, parent: box.id });
  await message().getByText('is in Travel box').waitFor();
  await message().getByRole('button', { name: 'Undo' }).click();
  await message().getByText('is used up and no longer in Travel box').waitFor();
  expect(await app.running.thing(rice.id)).toMatchObject({ quantity: 0, lots: [], parent: tin.id });
  await page.getByText('No lots yet').waitFor();
});

it('keeps the date of a food that had no lots before', async () => {
  await useUp();
  await open(`/new?as=food&in=${box.code}`, CLOSED);
  await addLots('Cat treats', LOTS.slice(0, 1));
  await button('Stow 5').click();
  await page.waitForURL(`**/${treats.code}`);
  expect(await now()).toMatchObject({ quantity: 5, food: true, lots: LOTS.slice(0, 1), parent: box.id });
});

it('takes what is changed in the lots along, whether they are stowed, added as new or left', async () => {
  const rice = await app.running.add({ name: 'Rice', type: 'consumable', parent: tin.id, food: true, lots: [] });
  await open(`/new?as=food&in=${box.code}`, CLOSED);
  await addLots('Rice', LOTS);
  await dialog().getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect.poll(() => dialog().count()).toBe(0);
  expect(await lotIn(page, 2).getByLabel('Lot number').inputValue()).toBe('R9');
  await button('Add').click();
  await lotIn(dialog(), 2).getByLabel('Quantity').fill('4');
  await button('Stow 9').waitFor();
  await dialog().getByRole('button', { name: 'Cancel', exact: true }).click();
  await button('Keep it').click();
  await button('Add a new one instead').click();
  await expect.poll(async () => (await app.running.search('rice')).length).toBe(2);
  const added = (await app.running.search('rice')).find(({ id }) => id !== rice.id)!;
  expect(added).toMatchObject({ quantity: 9, lots: [LOTS[0], { ...LOTS[1], quantity: 4 }] });
  expect((await app.running.thing(rice.id)).quantity).toBe(0);
});

it('combines the same lots, and stows nothing when that is refused', async () => {
  const rice = await app.running.add({ name: 'Rice', type: 'consumable', parent: tin.id, food: true, lots: [] });
  await open(`/new?as=food&in=${box.code}`, CLOSED);
  await addLots('Rice', [LOTS[0], { ...LOTS[0], quantity: 3 }]);
  await dialog().getByRole('button', { name: 'Combine lots 1 and 2 · 8 total' }).click();
  await expect.poll(() => lotIn(dialog(), 2).count()).toBe(0);
  await app.running.act(rice.id, 'lot', { action: 'stow', lot: { ...LOTS[1], quantity: 0 }, amount: 1 });
  await button('Stow 8').click();
  await dialog().getByText(/There is some of .* again/).waitFor();
  expect(await lotIn(dialog(), 1).getByLabel('Date', { exact: true }).inputValue()).toBe('2030-02-01');
  expect((await app.running.thing(rice.id)).quantity).toBe(1);
});

it('leaves the list of what was stowed again after Undo', async () => {
  const rice = await app.running.add({ name: 'Rice', type: 'consumable', parent: tin.id, food: true, lots: [] });
  await open(`/stow/${box.code}`, CLOSED);
  await button('New item').click();
  await dialog().getByRole('group', { name: 'What is it?' }).getByText('Food', { exact: true }).click();
  await addLots('Rice', LOTS, dialog());
  await button('Stow 8').click();
  await page.getByText('Stowed just now (1)').waitFor();
  await message().getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => page.getByText('Stowed just now').count()).toBe(0);
  expect((await app.running.thing(rice.id)).parent).toBe(tin.id);
});

it('keeps an amount or Low from Add for something that was plenty, low or out', async () => {
  const foil = await app.running.add({ type: 'consumable', name: 'Foil', parent: tin.id, level: 'out' });
  await open(`/new?as=consumable&in=${box.code}`, CLOSED);
  await page.getByLabel(/^Name/).fill('Foil');
  await page.getByRole('group', { name: 'How much is left?' }).getByText('Low', { exact: true }).click();
  await button('Add').click();
  await expect.poll(() => dialog().getByLabel('Low', { exact: true }).isChecked()).toBe(true);
  await dialog().getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByLabel(/^Quantity/).fill('6');
  await button('Add').click();
  await dialog().getByRole('button', { name: 'Stow 6' }).click();
  await page.waitForURL(`**/${foil.code}`);
  expect(await app.running.thing(foil.id)).toMatchObject({ quantity: 6, level: null, parent: box.id });
});

it('is not asked for in a count, and is ticked once somebody finds some', async () => {
  await useUp();
  await app.running.add({ name: 'Spoon', parent: tin.id });
  await open(`/count/${tin.code}`, CLOSED);
  await page.locator('.ticks').getByText('Spoon').waitFor();
  expect(await page.locator('.ticks > li').count()).toBe(1);
  const field = page.getByLabel('Code or name of what is here');
  await field.fill(treats.code);
  await field.press('Enter');
  await dialog().getByRole('button', { name: 'Stow 1' }).click();
  await page.locator('.ticks > li').filter({ hasText: 'Cat treats' }).waitFor();
  await button('Compare (1 ticked)').click();
  await page.getByText('Not seen (1)').waitFor();
  await button('Save count').click();
  await page.getByText('1 confirmed, 0 moved here, 1 not seen.').waitFor();
});

it('puts a food with its lots back, and one kept as plenty, low or out', async () => {
  const jam = await app.running.add({ type: 'consumable', food: true, name: 'Jam', parent: tin.id, lots: [LOT] });
  const foil = await app.running.add({ type: 'consumable', name: 'Foil', parent: tin.id, level: 'low' });
  await open(`/${jam.code}`, OPEN);
  await button('Take').click();
  await dialog().getByLabel('How many to take?').fill('2');
  await dialog().getByRole('button', { name: 'Take 2' }).click();
  await message().getByText('is used up').waitFor();
  await message().getByRole('button', { name: 'Undo' }).click();
  await message().getByText('is back in').waitFor();
  expect(await app.running.thing(jam.id)).toMatchObject({ quantity: 2, lots: [LOT], parent: tin.id });
  await app.running.act(jam.id, 'lot', { action: 'take', lot: LOT, amount: 2 });
  await page.getByText('Last in', { exact: true }).waitFor();
  await button('Stow').click();
  await dialog().getByText('Last place').waitFor();
  await dialog().getByRole('button', { name: 'Stow 1' }).click();
  await expect.poll(async () => (await app.running.thing(jam.id)).quantity).toBe(1);
  // The dialog goes back by itself when its answer is there, and that would stop the next page.
  await expect.poll(() => page.evaluate('history.state?.isOnTop ?? false')).toBe(false);
  await page.goto(`/${foil.code}`);
  await page.getByText('Out', { exact: true }).click();
  await message().getByText('is used up').waitFor();
  await page.locator('.stock').getByRole('button', { name: 'Stow' }).click();
  await dialog().getByText('Low', { exact: true }).click();
  await dialog().getByRole('button', { name: 'Stow', exact: true }).click();
  await expect.poll(async () => (await app.running.thing(foil.id)).level).toBe('low');
});

async function delivery() {
  await useUp();
  const line = { description: 'Example bites', quantity: 5, unitMinor: null, lineMinor: null, productId: null };
  const order = await (await app.running.send('POST', '/api/orders', {
    seller: null, orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null,
    currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [], lines: [line],
  })).json() as Order;
  return `/orders/${order.id}/receive/${order.lines[0]!.id}?in=${box.code}`;
}

it('receives a delivery into the chosen place', async () => {
  const path = await delivery();
  const place = Promise.withResolvers<void>();
  await open('about:blank', CLOSED);
  await page.route(`**/api/things/${box.code}`, async (route) => {
    await place.promise;
    await route.continue();
  }, { times: 1 });
  await page.goto(path);
  const field = page.getByLabel('Name, code or barcode');
  try {
    await page.getByText('A consumable', { exact: true }).click();
    await field.fill(treats.code);
  } finally {
    place.resolve();
  }
  await button('Change').waitFor();
  expect(await field.and(page.locator(':focus')).count()).toBe(1);
  await field.press('Enter');
  await button(/^Add 5 to Cat treats/).click();
  await page.getByRole('heading', { name: 'Received just now (1)' }).waitFor();
  expect(await now()).toMatchObject({ quantity: 5, parent: box.id });
});

it('accepts a typed consumable code when the delivery place failed to load', async () => {
  const path = await delivery();
  await open('about:blank', CLOSED);
  await page.route(`**/api/things/${box.code}`, (route) => route.fulfill({ status: 404, json: { error: 'Missing delivery place' } }));
  await page.goto(path);
  await page.getByText('Missing delivery place').waitFor();
  await page.getByText('A consumable', { exact: true }).click();
  const field = page.getByLabel('Name, code or barcode');
  await field.fill(treats.code);
  await field.press('Enter');
  await button(/^Add 5 to Cat treats/).waitFor();
});

it('stands beside what runs low on a desktop, not beside a bin that it is not in', async () => {
  await useUp();
  await open(`/${treats.code}`, DESKTOP);
  await page.waitForURL('**?list=low');
  await page.getByRole('heading', { name: 'Running low or out' }).waitFor();
  await page.locator('.pane-list .row-path .words').getByText('Last in Treat tin').waitFor();
});
