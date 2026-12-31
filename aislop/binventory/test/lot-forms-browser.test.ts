import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { CLEAR } from '../bench/scene.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { photoOf } from './photo.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
});

afterEach(async () => {
  await page.close();
  await app.close();
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const choose = (text: string) => page.getByRole('group', { name: 'What is it?' }).getByText(text, { exact: true }).click();
const tracking = () => page.getByRole('checkbox', { name: 'Track lots and dates' });
const lot = (index = 1) => page.getByRole('group', { name: `Lot ${index}`, exact: true });
const field = (name: string, index = 1) => lot(index).getByLabel(name, { exact: true });
const dateType = (index = 1) => lot(index).getByRole('combobox', { name: 'Date type' });

async function submit(label: 'Add' | 'Add 8?' | 'Save') {
  const method = label === 'Save' ? 'PATCH' : 'POST';
  const sent = page.waitForRequest((request) => request.method() === method && request.url().includes('/api/things'));
  await button(label).click();
  return (await sent).postDataJSON();
}

it('adds food with different printed dates and keeps all the lots through a change of kind', async () => {
  const place = await app.running.add({ type: 'bin', name: 'Cupboard' });
  await page.goto(`/${place.code}`);
  await button('New item').click();
  await choose('Food');
  await page.getByLabel('Name', { exact: true }).fill('Tea');
  expect(await dateType().inputValue()).toBe('best_by');
  await field('Quantity').fill('3');
  await field('Lot number').fill('A-14');
  await field('Month only').check();
  await field('Date').fill('2027-06');
  await button('Add lot').click();
  await field('Quantity', 2).fill('5');
  await field('Lot number', 2).fill('B-20');
  await dateType(2).selectOption('use_by');
  await field('Date', 2).fill('2027-08-17');
  await field('Month only', 2).check();
  expect(await field('Date', 2).inputValue()).toBe('2027-08');
  await field('Month only', 2).uncheck();
  expect(await field('Date', 2).inputValue()).toBe('2027-08-17');
  const remove = await button('Remove lot 1').boundingBox();
  const label = await lot().getByText('Lot number', { exact: true }).boundingBox();
  expect(remove!.y + remove!.height).toBeLessThanOrEqual(label!.y);
  await choose('Consumable');
  expect(await tracking().isChecked()).toBe(true);
  await tracking().uncheck();
  await page.getByText(/removes the lot numbers and dates/).waitFor();
  expect(await page.getByLabel(/^Quantity/).inputValue()).toBe('8');
  await choose('Food');
  await page.getByText('Total: 8', { exact: true }).waitFor();
  await button('Add').click();
  await page.getByRole('button', { name: 'Add 8?' }).waitFor();
  await page.locator('button[aria-label="Cancel"]').click();
  expect(await app.running.search('Tea')).toHaveLength(0);
  await button('Add').click();
  expect(await submit('Add 8?')).toMatchObject({
    type: 'consumable', food: true, quantity: 8, level: null, parent: place.id,
    lots: [
      { number: 'A-14', date: '2027-06', kind: 'best_by', quantity: 3 },
      { number: 'B-20', date: '2027-08-17', kind: 'use_by', quantity: 5 },
    ],
  });
  await page.getByRole('dialog').waitFor({ state: 'detached' });
});

it('keeps a remembered day with its own lot when an earlier lot is removed', async () => {
  const item = await app.running.add({
    type: 'consumable', name: 'Lemon jam', food: true,
    lots: [
      { number: 'LE-1', date: '2028-05-14', kind: 'use_by', quantity: 8 },
      { number: 'LE-2', date: '2028-05-22', kind: 'use_by', quantity: 3 },
      { number: 'LE-3', date: '2028-05', kind: 'use_by', quantity: 7 },
    ],
  });
  await page.goto(`/${item.code}/edit`);
  await field('Month only').check();
  await field('Month only', 2).check();
  await button('Remove lot 1').click();
  await field('Month only').uncheck();
  await field('Month only', 2).uncheck();
  await submit('Save');
  await page.waitForURL(`**/${item.code}`);
  expect((await app.running.thing(item.id)).lots).toEqual([
    { number: 'LE-2', date: '2028-05-22', kind: 'use_by', quantity: 3 },
    { number: 'LE-3', date: '', kind: 'use_by', quantity: 7 },
  ]);
});

it('combines matching lots on request, keeping the total and leaving similar printed dates apart', async () => {
  const item = await app.running.add({
    type: 'consumable', name: 'Tea', food: true,
    lots: [{ number: 'T-1', date: '2028-02', kind: 'best_by', quantity: 3 }],
  });
  await page.goto(`/${item.code}/edit`);
  await button('Add lot').click();
  await field('Lot number', 2).fill('T-1 ');
  await field('Quantity', 2).fill('4');
  await field('Date', 2).fill('2028-02-29');
  const combine = button('Combine lots 1 and 2 · 7 total');
  expect(await combine.count()).toBe(0);
  await dateType(2).selectOption('use_by');
  await field('Month only', 2).check();
  expect(await combine.count()).toBe(0);
  await dateType(2).selectOption('best_by');
  await combine.click();
  expect(await lot(2).count()).toBe(0);
  expect(await field('Quantity').inputValue()).toBe('7');
  expect((await submit('Save')).lots).toEqual([{ number: 'T-1', date: '2028-02', kind: 'best_by', quantity: 7 }]);
});

it('moves the existing quantity into the first lot, keeps an undated lot and can remove another', async () => {
  const thing = await app.running.add({ type: 'consumable', name: 'Glue', quantity: 7 });
  await page.goto(`/${thing.code}/edit`);
  expect(await tracking().isChecked()).toBe(false);
  await tracking().check();
  expect(await dateType().inputValue()).toBe('expires');
  expect(await field('Quantity').inputValue()).toBe('7');
  await field('Lot number').fill('S-30');
  await button('Add lot').click();
  await field('Quantity', 2).fill('2');
  await button('Remove lot 2').click();
  expect(await submit('Save')).toMatchObject({
    type: 'consumable', food: false, level: null, quantity: 7,
    lots: [{ number: 'S-30', date: '', kind: 'expires', quantity: 7 }],
  });
});

async function editFood() {
  const item = await app.running.add({ type: 'consumable', name: 'Buns', quantity: 11 });
  const detail = await app.running.detail(item.code);
  const lots = [
    { number: 'Q1', date: '2027-05-03', kind: 'use_by', quantity: 8 },
    { number: 'Q2', date: '2027-05', kind: 'best_by', quantity: 3 },
  ];
  await page.route(`**/api/things/${item.code}`, (route) => route.fulfill({ json: { ...detail, thing: { ...item, food: true, lots } } }), { times: 1 });
  await page.goto(`/${item.code}/edit`);
  expect(await page.getByRole('radio', { name: 'Food' }).isChecked()).toBe(true);
  return lots;
}

it('keeps the counts, dates and their original kinds when food becomes a tracked consumable', async () => {
  const lots = await editFood();
  await choose('Consumable');
  expect(await submit('Save')).toMatchObject({ type: 'consumable', food: false, lots, quantity: 11, level: null });
});

it('takes two digits for a year of this century, also when Enter saves the form', async () => {
  const thing = await app.running.add({ type: 'consumable', name: 'Rice', quantity: 2 });
  await page.goto(`/${thing.code}/edit`);
  await choose('Food');
  await field('Date').focus();
  await page.keyboard.type('110827');
  await page.keyboard.press('Enter');
  expect((await app.running.thing(thing.id)).lots).toBeUndefined();
  await field('Lot number').focus();
  expect(await field('Date').inputValue()).toBe('2027-11-08');
  expect(await submit('Save')).toMatchObject({ lots: [{ date: '2027-11-08', quantity: 2 }] });
});

it('stows with one click after a year of two digits, whatever size the window has', async () => {
  const thing = await app.running.add({ type: 'consumable', name: 'Rice', food: true, lots: [] });
  for (const [index, [width, height]] of [[382, 580], [669, 867], [951, 585], [1104, 826]].entries()) {
    await page.setViewportSize({ width: width!, height: height! });
    await page.goto(`/${thing.code}`);
    await button('Stow').last().click();
    await page.getByRole('dialog').getByLabel('Date', { exact: true }).focus();
    await page.keyboard.type('110827');
    await button('Stow 1').click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    expect((await app.running.thing(thing.id)).lots).toMatchObject([{ date: '2027-11-08', quantity: index + 1 }]);
  }
});

it('does not stow a lot while its date is typed only halfway', async () => {
  const thing = await app.running.add({ type: 'consumable', name: 'Rice', food: true, lots: [] });
  await page.goto(`/${thing.code}`);
  await button('Stow').click();
  const date = page.getByRole('dialog').getByLabel('Date', { exact: true });
  await date.focus();
  await page.keyboard.type('1108');
  await button('Stow 1').click();
  await expect.poll(() => date.evaluate((input) => input === input.ownerDocument.activeElement)).toBe(true);
  expect((await app.running.thing(thing.id)).quantity).toBe(0);
  await page.keyboard.type('11082027');
  await button('Stow 1').click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  expect((await app.running.thing(thing.id)).lots).toMatchObject([{ date: '2027-11-08', quantity: 1 }]);
});

it('turns off tracking on existing food without losing stock', async () => {
  await editFood();
  expect(await field('Date', 2).inputValue()).toBe('2027-05');
  expect(await field('Month only', 2).isChecked()).toBe(true);
  await field('Quantity', 2).fill('4');
  await choose('Consumable');
  await tracking().uncheck();
  expect(await submit('Save')).toMatchObject({ type: 'consumable', food: false, lots: null, quantity: 12, level: null });
});

it('warns and clears tracking when changing a tracked item to an asset', async () => {
  await editFood();
  await choose('Asset');
  await page.getByText('Saving as an asset removes the quantity, lot numbers and dates.').waitFor();
  expect(await submit('Save')).toMatchObject({ type: 'asset', food: false, lots: null });
});

it('leaves plain consumables alone, including levels without counts', async () => {
  await page.goto('/new?as=consumable');
  await page.getByText('Low', { exact: true }).click();
  const sent = await submit('Add');
  expect(sent).toMatchObject({ type: 'consumable', level: 'low', quantity: null });
  expect(sent).not.toHaveProperty('lots');
  expect(sent).not.toHaveProperty('food');
});

it('waits for each photo value and undoes it in the first lot only', async () => {
  await page.route('**/api/labels', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    const extras = [
      { field: 'lotNumber', value: 'M-201' },
      { field: 'packageDate', value: 'use_by:2028-01-12' },
      { field: 'quantity', value: '6' },
    ];
    await route.fulfill({ response, json: { ...await response.json(), extras } });
  });
  await page.goto('/new?as=food');
  await field('Lot number').fill('M-102');
  await field('Month only').check();
  await field('Date').fill('2027-04');
  await button('Add lot').click();
  await field('Lot number', 2).fill('M-202');
  await field('Date', 2).fill('2027-04-30');
  const photo = await photoOf({ width: 600, height: 400, seed: 3, placed: [], conditions: CLEAR });
  await page.locator('.label-photos input[type=file]').setInputFiles(photo);
  const number = page.getByRole('button', { name: /^Yes, .*M-201/ });
  const date = page.getByRole('button', { name: /^Yes, .*2028/ });
  await number.waitFor();
  expect(await field('Lot number').inputValue()).toBe('M-102');
  expect(await field('Date').inputValue()).toBe('2027-04');
  await number.click();
  expect(await field('Lot number').inputValue()).toBe('M-201');
  expect(await field('Date').inputValue()).toBe('2027-04');
  await date.click();
  expect(await field('Date').inputValue()).toBe('2028-01-12');
  expect(await dateType().inputValue()).toBe('use_by');
  await button('Yes, Quantity 6').click();
  await page.getByText('Total: 7').waitFor();
  await date.click();
  await number.click();
  await button('Yes, Quantity 6').click();
  expect(await field('Date').inputValue()).toBe('2027-04');
  expect(await dateType().inputValue()).toBe('best_by');
  expect(await field('Lot number').inputValue()).toBe('M-102');
  expect(await field('Quantity').inputValue()).toBe('1');
  expect(await field('Date', 2).inputValue()).toBe('2027-04-30');
  expect(await field('Lot number', 2).inputValue()).toBe('M-202');
});
