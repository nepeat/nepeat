import type { BrowserContext, Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { typeLikeScanner } from './scanner.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let context: BrowserContext;
let page: Page;

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  context = await (await openChromium()).newContext({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
  page = await context.newPage();
});
afterEach(async () => {
  await context.close();
  await app.close();
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const results = () => page.locator('dialog .rows');
const manuals = () => page.locator('.manual-links');

it('links from the paper by type and from a machine by scan, with one reminder for the same paper', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Red binders' });
  const meter = await app.running.add({ name: 'Bench meter', product: { name: 'DM-80' } });
  const guide = await app.running.add({ name: 'Quick start', oneOffKind: 'Manual', parent: bin.id });
  await page.goto(`/${meter.code}`);
  await page.locator('p.kind').waitFor();
  expect(await page.getByText(/manual/i).count()).toBe(0);
  await page.goto(`/${guide.code}/edit`);
  await button('Link to a type or thing').click();
  await page.getByRole('dialog').getByRole('textbox').fill('DM-80');
  await results().getByText('Every DM-80').click();
  await manuals().getByText('Every DM-80').click();
  await manuals().getByText(/Quick start/).first().waitFor();
  expect(await manuals().innerText()).toContain('Red binders');
  await page.goto(`/${meter.code}`);
  await button('Link a manual').click();
  await page.getByRole('dialog').waitFor();
  await typeLikeScanner(page, `${guide.code}\n`);
  await results().getByText(/Quick start/).first().click();
  await button('Unlink').waitFor();
  expect(await manuals().locator('li > div').count()).toBe(1);
  await page.locator('summary', { hasText: 'Sell or get rid of it' }).click();
  const reminder = page.locator('.liquidate .notice');
  expect(await reminder.innerText()).toContain('Red binders');
  expect(await reminder.locator('a').count()).toBe(1);
  await button('Unlink').click();
  await button('Unlink').waitFor({ state: 'detached' });
  expect(await manuals().innerText()).toContain('every DM-80');
  await app.running.act(guide.id, 'liquidate', { state: 'given_away' });
  await page.reload();
  await manuals().getByText('Given away').waitFor();
  expect(await reminder.count()).toBe(0);
});

it('links a single thing from Edit, removes the link from the paper and searches from the type', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const meter = await app.running.add({ name: 'Pocket meter', product: { name: 'DM-75' } });
  const sheet = await app.running.add({ name: 'Handwritten notes', oneOffKind: 'Notes' });
  await page.goto(`/${meter.code}/edit`);
  await button('Link a manual').click();
  await page.getByRole('dialog').getByRole('textbox').fill('Handwritten');
  await results().getByText(/Handwritten/).first().click();
  await manuals().getByRole('link', { name: /Handwritten/ }).click();
  await manuals().getByText(/Pocket meter/).first().waitFor();
  await button('Unlink').click();
  await manuals().waitFor({ state: 'detached' });
  expect((await app.running.detail(sheet.id)).belongsTo).toBeUndefined();
  await page.goto(`/types/${meter.product!.id}`);
  await button('Link a manual').click();
  await page.getByRole('dialog').getByRole('textbox').fill(sheet.code);
  await results().getByText(/Handwritten/).first().click();
  await button('Unlink').waitFor();
  expect((await app.running.detail(meter.id)).typeManuals?.[0]?.id).toBe(sheet.id);
  await button('Unlink').click();
  await manuals().waitFor({ state: 'detached' });
});
