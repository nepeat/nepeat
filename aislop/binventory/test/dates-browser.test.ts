import type { BrowserContext, Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let context: BrowserContext;
let page: Page;
let food: Thing;
const on = (label: string) => page.getByRole('button', { name: label, exact: true });
const inDialog = (label: string) => page.getByRole('dialog').getByRole('button', { name: label, exact: true });

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  context = await (await openChromium()).newContext({
    baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true, timezoneId: 'America/Los_Angeles',
  });
  page = await context.newPage();
  await page.clock.setFixedTime(new Date('2028-03-01T06:30:00Z'));
  const pantry = await app.running.add({ type: 'location', name: 'Pantry' });
  const shelves = await (await app.running.send('POST', '/api/shelves', { parent: pantry.id, name: 'Dry goods', tiers: 3 })).json() as Thing[];
  const box = await app.running.add({ type: 'bin', name: 'Snacks', parent: shelves[1]!.id });
  food = await app.running.add({
    type: 'consumable', name: 'Oat bites', parent: box.id, food: true,
    lots: [
      { number: 'Fresh', date: '2028-09', kind: 'best_by', quantity: 2 },
      { number: 'Older', date: '2028-02-19', kind: 'best_by', quantity: 3 },
    ],
  });
  await app.running.add({
    type: 'consumable', name: 'Supplies', parent: box.id,
    lots: [
      { number: 'Yellow', date: '2028-02-27', kind: 'use_by', quantity: 4 },
      { number: 'Blue', date: '2028-02', kind: 'expires', quantity: 1 },
    ],
  });
});
afterEach(async () => {
  await context.close();
  await app.close();
});

it('shows both queues on the local date, throws out only part, undoes it and confirms a whole level', async () => {
  await page.goto('/');
  await page.locator('.date-flag', { hasText: '2 past' }).filter({ hasText: '1 soon' }).click();
  await page.locator('.date-past .reach').waitFor();
  await page.getByText('Best by Feb 19, 2028 · 10 days ago').waitFor();
  await page.getByText('Expires Feb 2028 · today').waitFor();
  const first = page.locator('.date-row', { hasText: 'Lot Older' });
  await first.getByText('Some', { exact: true }).click();
  await first.getByText('Throw out 1', { exact: true }).click();
  await first.getByText('Throw out 2', { exact: true }).waitFor();
  await on('Undo').click();
  await first.getByText('Throw out 3', { exact: true }).waitFor();
  expect(await on('Throw out all 7 past date in Snacks…').count()).toBe(1);
  await on('Throw out all 7 past date in Level 3…').click();
  await page.getByRole('dialog').getByText('Throw out 7 items in Level 3?').waitFor();
  await inDialog('Throw out all 7').click();
  await page.getByText('Nothing past its date.').waitFor();
  expect((await app.running.thing(food.id)).quantity).toBe(2);
  await on('Disposed').click();
  await page.locator('.history li', { hasText: 'Discarded 3' }).filter({ hasText: 'Lot Older' }).filter({ hasText: 'Snacks' }).waitFor();
  await on('Undo').click();
  await on('Show dates').click();
  await first.waitFor();
  expect((await app.running.thing(food.id)).quantity).toBe(5);
});

it('defaults to the oldest, warns without blocking, takes another lot and counts from a second device', async () => {
  const desktop = await context.newPage();
  await desktop.setViewportSize({ width: 1104, height: 800 });
  await desktop.goto(`/${food.code}`);
  await desktop.locator('.lot-stock').waitFor();
  await page.goto(`/?q=Oat`);
  await on('Take Oat bites, 5 left').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Past best-by date').waitFor();
  await dialog.getByText(/Lot Fresh/).click();
  expect(await dialog.getByText('Past best-by date').count()).toBe(0);
  await inDialog('Take 1').click();
  await on('Take Oat bites, 4 left').click();
  await dialog.getByText('Past best-by date').waitFor();
  await inDialog('Take 1').click();
  await on('Take Oat bites, 3 left').waitFor();
  const older = desktop.locator('.lot-stock li', { hasText: 'Lot Older' });
  await older.getByText('2 left').waitFor();
  await older.getByText('Count', { exact: true }).click();
  await desktop.getByLabel('New count', { exact: true }).fill('0');
  await desktop.getByText('Save count', { exact: true }).click();
  await on('Stow Oat bites, 1 left').click();
  await dialog.getByText(/Lot Older/).click();
  await inDialog('Stow 1').click();
  await on('Take Oat bites, 2 left').waitFor();
  expect((await app.running.detail(food.id)).history.slice(0, 4)).toMatchObject([
    { type: 'restocked', detail: { lot: { number: 'Older' } } },
    { type: 'counted', detail: { lot: { number: 'Older', quantity: 0 } } },
    { type: 'picked', detail: { lot: { number: 'Older' } } },
    { type: 'picked', detail: { lot: { number: 'Fresh' } } },
  ]);
});

it('recovers the undo for a quick disposal whose reply was lost', async () => {
  await page.goto('/list/dates');
  await page.route('**/api/disposals', async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await on('Throw out 3').click();
  await on('Try again').click();
  await on('Undo').click();
  await on('Throw out 3').waitFor();
  expect((await app.running.detail(food.id)).history.map((event) => event.type)).toEqual(['restored', 'discarded', 'added']);
});
