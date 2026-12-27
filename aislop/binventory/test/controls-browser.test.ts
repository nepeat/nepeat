import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';

const site = inject('site');
const closed = { width: 382, height: 580 };
const side = { width: 951, height: 585 };
const desktop = { width: 1104, height: 800 };
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;

beforeEach(async () => {
  app = await serveBrowserApp(site);
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: closed });
});
afterEach(async () => {
  await page?.context().close();
  await app?.close();
});

const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });

it.for([closed, desktop])('starts the comparison at the top and never saves on a double tap of Compare at $width px', async (viewport) => {
  const bin = await app.running.add({ type: 'bin', name: 'Toolbox' });
  for (let i = 0; i < 25; i++) await app.running.add({ name: `Bit ${i}`, parent: bin.id });
  await page.setViewportSize(viewport);
  await page.goto(`/count/${bin.code}`);
  await page.locator('.ticks li').last().scrollIntoViewIfNeeded();
  const compare = button('Compare (0 ticked)');
  const { width, height } = (await compare.boundingBox())!;
  await compare.dblclick({ position: { x: width * 0.75, y: height / 2 } });
  const title = page.getByRole('heading', { name: 'Check the difference' });
  await title.waitFor();
  expect((await title.boundingBox())!.y).toBeGreaterThan(0);
  const save = button('Save count');
  await save.click({ trial: true });
  expect(await app.running.thing(bin.code)).toMatchObject({ lastCountedAt: null });
  await page.locator('.changes li').last().scrollIntoViewIfNeeded();
  await save.click();
  const result = page.getByRole('heading', { name: /is counted/ });
  await result.waitFor();
  expect((await result.boundingBox())!.y).toBeGreaterThan(0);
});

it('keeps the label selection through a failed session request and locks it while sending', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Tools' });
  await page.route('**/api/session', (route) => route.abort(), { times: 1 });
  await page.route('**/api/print/jobs', () => undefined);
  await page.goto(`/labels?codes=${bin.code}`);
  await page.getByText(/Could not prepare the labels/).waitFor();
  await button('Try again').click();
  await button(/^Send 1 label/).click();
  await button('Sending 1 of 1').waitFor();
  const choices = page.locator('.labels-choice');
  expect(await choices.evaluate((node) => node.inert)).toBe(true);
  await button('Stop').click({ trial: true });
});

it('folds a long tree of labels on the phone without hiding branches on its side', async () => {
  const room = await app.running.add({ type: 'location', name: 'Workshop' });
  const box = await app.running.add({ type: 'bin', name: 'Tools', parent: room.id });
  for (let i = 0; i < 12; i++) await app.running.add({ type: 'bin', name: `Tray ${i}`, parent: box.id });
  await page.setViewportSize(side);
  await page.goto(`/labels?in=${room.code}`);
  const tray = page.getByRole('checkbox', { name: /Tray 7/ });
  await tray.check();
  await page.setViewportSize(closed);
  const fold = button('Show what is in Tools');
  await fold.waitFor();
  expect(await tray.count()).toBe(0);
  await fold.click();
  expect(await tray.isChecked()).toBe(true);
  await fold.click();
  await page.setViewportSize(side);
  await tray.waitFor();
  expect(await tray.isChecked()).toBe(true);
  expect(await fold.count()).toBe(0);
});
