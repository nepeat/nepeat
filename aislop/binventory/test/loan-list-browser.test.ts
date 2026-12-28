import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';

const site = inject('site');
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let lens: Thing;
let cells: Thing;
let home: Thing;

beforeEach(async () => {
  app = await serveBrowserApp(site);
  home = await app.running.add({ type: 'bin', name: 'Olive tote' });
  lens = await app.running.add({ parent: home.id, name: 'Prime lens', serialNumber: 'LENS-008' });
  cells = await app.running.add({ parent: home.id, type: 'consumable', quantity: 8, name: 'Prime cells' });
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
});

afterEach(async () => {
  await page?.close();
  await app?.close();
});

async function lend(item: Thing, borrower: string) {
  const { lendVersion } = await app.running.detail(item.id);
  const saved = await app.running.send('POST', `/api/loans/${item.id}`, {
    version: lendVersion, borrower, due: '2026-12-30', ...(item.quantity && { quantity: 5 }),
  });
  expect(saved.ok).toBe(true);
}

it('shows Home only active loans, grouped by borrower with a return day', async () => {
  await page.goto('/');
  await page.locator('.next-count', { hasText: 'Olive tote' }).waitFor();
  expect(await page.locator('.home-reminders a[href="/loans"]').count()).toBe(0);
  await lend(lens, 'Olivia');
  await lend(cells, 'Ali');
  await lend(await app.running.add({ name: 'Lens hood' }), 'Olivia');
  await page.goto('/');
  await page.locator('.home-reminders a[href="/loans"]', { hasText: '3 loans' }).tap();
  await page.getByRole('heading', { name: 'Olivia' }).waitFor();
  expect(await page.locator('.loan-list h2').allInnerTexts()).toEqual(['Ali', 'Olivia']);
  expect(await page.locator('.loan-list section').last().locator('li').count()).toBe(2);
  expect(await page.locator('.loan-list').innerText()).toContain('Due Dec 30, 2026');
  await page.locator('.loan-list a', { hasText: 'Prime lens' }).tap();
  await page.getByRole('button', { name: 'It is back' }).waitFor();
});

it.each([[382, 580], [669, 867], [951, 585], [1104, 800]])('keeps loans legible and out of Take and Stow at %i by %i', async (width, height) => {
  await lend(lens, 'Olivia');
  await lend(cells, 'Ali');
  await page.setViewportSize({ width, height });
  await page.goto('/?q=Prime');
  const rows = page.locator('.rows-search');
  await rows.getByText(/Lent to Olivia since/).first().waitFor();
  await rows.getByText(/Lent to Ali since/).first().waitFor();
  expect(await rows.innerText()).not.toContain('Olive tote');
  expect(await rows.locator('.take-or-stow').count()).toBe(0);
  expect(await page.locator('html').evaluate((element) => element.scrollWidth)).toBe(width);
  await page.goto('/loans');
  await page.getByRole('heading', { name: 'Olivia' }).waitFor();
  expect(await page.locator('html').evaluate((element) => element.scrollWidth)).toBe(width);
  await page.locator('.loan-list a', { hasText: 'Prime cells' }).tap();
  await page.getByRole('button', { name: 'It is back' }).waitFor();
});

it('says how many are still here beside how many are lent', async () => {
  await lend(cells, 'Ali');
  for (const [width, address] of [[382, '/?q=Prime'], [669, `/${home.code}`], [1104, '/?q=Prime']] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(address);
    await page.locator('.rows > li', { hasText: 'Prime cells' }).getByText('3 left · 5 lent').waitFor();
    expect(await page.locator('html').evaluate((element) => element.scrollWidth)).toBe(width);
  }
});

it('links from the Move refusal to the loan rather than the edit form', async () => {
  await lend(lens, 'Olivia');
  await page.goto('/move');
  await page.locator('.picker input[type=text]').first().fill(lens.name);
  await page.locator('.matches').getByRole('link', { name: 'It is back' }).tap();
  await page.getByRole('button', { name: 'It is back' }).waitFor();
});
