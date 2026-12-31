import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { shown } from './helpers.js';

const phone = { width: 382, height: 580 };
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let room: Thing;
let bin: Thing;
let problems: string[];

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: phone, hasTouch: true });
  problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  room = await app.running.add({ type: 'location', name: 'Workshop' });
  bin = await app.running.add({ type: 'bin', name: 'Tool kit', parent: room.id, portable: true });
});

afterEach(async () => {
  await page.close();
  await app.close();
  expect(problems).toEqual([]);
});

const main = () => page.locator('main');
const dialog = () => page.getByRole('dialog');
const button = (name: string) => main().getByRole('button', { name, exact: true });
const borrower = () => dialog().getByLabel('Lend to', { exact: true });
const lent = () => main().getByRole('heading', { name: /^Lent to Lio since / });

async function start(thing: Thing) {
  await page.goto(`/${thing.code}`);
  if (thing.type === 'bin') await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'Lend to a friend' }).click();
  await borrower().fill('Lio');
}

async function lend() {
  await button('Lend').click();
  await lent().waitFor();
}

async function changePlace(to: Thing) {
  await button('Change place').click();
  const field = dialog().getByLabel('Place or asset');
  await field.fill(to.code);
  await field.press('Enter');
  await dialog().getByText(`Put back in ${shown(to)}`).waitFor();
}

async function noOtherActions() {
  expect(await main().getByRole('link', { name: /^(Move|Count|Stow here|Edit)$/ }).count()).toBe(0);
  expect(await main().getByRole('button', { name: /^(Take|Stow|Mark in use|Lend to a friend|New item)/ }).count()).toBe(0);
  expect(await main().getByText('Sell or get rid of it').count()).toBe(0);
  expect(await main().getByText(/^Last seen here/).count()).toBe(0);
  expect(await main().getByRole('list', { name: 'Where it is' }).count()).toBe(0);
}

it('says when a returned drawer is loose because its position was filled', async () => {
  const parts = await app.running.add({ type: 'bin', name: 'Small parts', organizer: [{ columns: 4, height: 1 }] });
  const drawer = await app.running.add({ type: 'bin', name: 'Bolts', parent: parts.id, drawer: 'A2' });
  await start(drawer);
  await lend();
  await button('It is back').click();
  await dialog().getByText(`Put back in ${shown(parts)}`).waitFor();
  await app.running.add({ type: 'bin', name: 'Pins', parent: parts.id, drawer: 'A2' });
  await button('Put back').click();
  await main().getByText('Returned loose. Previous position: A2.').waitFor();
  expect(await main().getByRole('status').allTextContents()).toContain('Returned loose. Previous position: A2.');
});

it('needs only a name, remembers it, and keeps lending separate from personal use', async () => {
  const drill = await app.running.add({ name: 'Drill', parent: bin.id });
  await page.goto(`/${drill.code}`);
  await button('Mark in use').waitFor();
  await button('Lend to a friend').click();
  await borrower().fill('   ');
  expect(await button('Lend').isDisabled()).toBe(true);
  await borrower().fill(' Lio ');
  const sent = page.waitForRequest(`**/api/loans/${drill.id}`);
  await borrower().press('Enter');
  expect((await sent).postDataJSON()).toEqual({ borrower: 'Lio', version: expect.any(String) });
  await lent().waitFor();
  await noOtherActions();
  await button('It is back').click();
  await dialog().getByText(`Put back in ${shown(bin)}`).waitFor();
  await button('Put back').click();
  await button('Mark in use').waitFor();
  expect((await app.running.thing(drill.code)).parent).toBe(bin.id);

  await button('Lend to a friend').click();
  await button('Lio').click();
  await dialog().getByLabel(/^Return day/).fill('2020-12-27');
  await dialog().getByLabel(/^What goes along/).fill('Two batteries');
  await lend();
  await main().getByText('Was due Dec 27, 2020').waitFor();
  await main().getByText('Two batteries', { exact: true }).waitFor();
  await button('It is back').click();
  await dialog().getByText('Went along: Two batteries').waitFor();
  await button('Cancel').click();
  await button('Undo loan').click();
  await button('Lend to a friend').waitFor();
  expect((await app.running.thing(drill.code)).loan).toBeUndefined();
});

it('previews what goes with a bin, keeps it visible, and returns it from a child to an asset', async () => {
  const holder = await app.running.add({ name: 'Rolling case', parent: room.id, holdsThings: true });
  await app.running.add({ name: 'Level', parent: bin.id });
  const bits = await app.running.add({ type: 'consumable', name: 'Drill bits', parent: bin.id, quantity: 5 });
  await start(bin);
  expect(await dialog().innerText()).toContain('Level');
  expect(await dialog().innerText()).toContain('5 × Drill bits');
  await lend();
  await noOtherActions();
  await main().locator('.rows').getByRole('link', { name: /Drill bits/ }).click();
  await main().getByRole('heading', { name: 'Drill bits' }).waitFor();
  await lent().waitFor();
  await noOtherActions();
  expect(await button('It is back').count()).toBe(0);
  await main().getByRole('link', { name: /Return Tool kit/ }).click();
  await button('It is back').click();
  expect(await dialog().innerText()).toContain('5 × Drill bits');
  await changePlace(holder);
  await button('Put back').click();
  await button('New item').waitFor();
  expect((await app.running.thing(bin.code)).parent).toBe(holder.id);
  expect((await app.running.thing(bits.code)).loan).toBeUndefined();
});

it('does not lend a changed bin using a newer version than the contents shown', async () => {
  await start(bin);
  const before = await app.running.detail(bin.code);
  await app.running.add({ name: 'Soldering iron', parent: bin.id });
  await main().locator('.rows').getByText('Soldering iron', { exact: true }).waitFor();
  expect(await dialog().innerText()).not.toContain('Soldering iron');
  const sent = page.waitForRequest(`**/api/loans/${bin.id}`);
  await button('Lend').click();
  expect((await sent).postDataJSON()).toMatchObject({ version: before.lendVersion });
  await dialog().getByRole('alert').waitFor();
  expect((await app.running.thing(bin.code)).loan).toBeUndefined();
});

it('lends from one lot, keeps the rest out on a partial return, then writes off one and moves all stock together', async () => {
  const lots = [
    { quantity: 3, number: 'P1', date: '2031-06', kind: 'expires' as const },
    { quantity: 5, number: 'P2', date: '2032-06', kind: 'expires' as const },
  ];
  const cells = await app.running.add({ type: 'consumable', name: 'Power cells', parent: room.id, lots });
  await start(cells);
  const amount = dialog().getByLabel(/^How many to lend/);
  expect(await amount.inputValue()).toBe('1');
  await amount.fill('4');
  expect(await button('Lend').isDisabled()).toBe(true);
  await dialog().getByRole('group', { name: 'Lot' }).getByText(/Lot P2/).click();
  const sent = page.waitForRequest(`**/api/loans/${cells.id}`);
  await lend();
  expect((await sent).postDataJSON()).toMatchObject({ lot: lots[1], quantity: 4 });
  await noOtherActions();
  await button('It is back').click();
  const back = dialog().getByLabel('How many came back?');
  expect(await back.inputValue()).toBe('4');
  await back.fill('2');
  expect(await dialog().getByRole('radio', { name: 'Keep with Lio' }).isChecked()).toBe(true);
  const partial = page.waitForRequest(`**/api/loans/${cells.id}/return`);
  await button('Put back').click();
  expect((await partial).postDataJSON()).toMatchObject({ quantity: 2, remaining: 4, keepRest: true, to: room.id });
  await main().getByText('2 still out', { exact: true }).waitFor();
  expect(await button('Undo loan').count()).toBe(0);
  await button('It is back').click();
  await back.fill('1');
  await dialog().getByText('Write off', { exact: true }).click();
  await changePlace(bin);
  expect(await dialog().innerText()).toContain('Move the other 6 here too');
  expect(await dialog().innerText()).toContain('7 together');
  await button('Write off 1').click();
  await button('Lend to a friend').waitFor();
  const saved = await app.running.thing(cells.code);
  expect(saved).toMatchObject({ quantity: 7, parent: bin.id, lots: [lots[0], { ...lots[1], quantity: 4 }] });
  expect(saved.loan).toBeUndefined();
});

it('can close a loan when none came back and retry without changing the request', async () => {
  const rolls = await app.running.add({ type: 'consumable', name: 'Rolls of tape', quantity: 4, parent: bin.id });
  await start(rolls);
  await lend();
  await button('It is back').click();
  await button('None back').click();
  expect(await button('Change place').count()).toBe(0);
  const keys: string[] = [];
  await page.route(`**/api/loans/${rolls.id}/return`, (route) => {
    keys.push(route.request().headers()['idempotency-key']!);
    return keys.length === 1 ? route.abort() : route.continue();
  });
  await button('Write off 1').click();
  await dialog().getByRole('alert').waitFor();
  await button('Try again').click();
  await button('Lend to a friend').waitFor();
  expect(keys[0]).toBeTruthy();
  expect(keys).toEqual([keys[0], keys[0]]);
  const saved = await app.running.thing(rolls.code);
  expect(saved.quantity).toBe(3);
  expect(saved.loan).toBeUndefined();
});

it.each(['light', 'dark'] as const)('fits a long name and the place picker on both sides of a fold and on desktop in %s', async (colorScheme) => {
  await page.emulateMedia({ colorScheme });
  await app.running.add({ name: 'Coil'.repeat(40), parent: bin.id });
  const checkWidth = async () => {
    for (const [width, height] of [[382, 580], [669, 867], [951, 585], [1104, 800]] as const) {
      await page.setViewportSize({ width, height });
      await dialog().waitFor();
      expect(await dialog().evaluate((box) => box.scrollWidth - box.clientWidth)).toBe(0);
      expect(await main().evaluate((box) => box.scrollWidth - box.clientWidth)).toBe(0);
    }
    await page.setViewportSize(phone);
  };
  await start(bin);
  await dialog().getByLabel(/^What goes along/).fill('Bag'.repeat(90));
  await checkWidth();
  await lend();
  await button('It is back').click();
  await button('Change place').click();
  await dialog().getByRole('list', { name: 'Places' }).waitFor();
  await checkWidth();
});
