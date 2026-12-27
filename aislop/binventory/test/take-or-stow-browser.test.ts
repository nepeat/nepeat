import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Locator, Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { Thing } from '../src/shared/types.js';
import { launchChromium, serveBrowserApp } from './browser-app.js';

const OPEN_ON_ITS_SIDE = { width: 951, height: 585 };
const OPEN = { width: 669, height: 867 };
const CLOSED = { width: 382, height: 580 };
const DESKTOP = { width: 1440, height: 900 };
const LONG = 'Assorted stainless steel pan head machine screws, M3 to M6, with nuts, washers and spring lock washers, left over from the workbench';

const directory = mkdtempSync(join(tmpdir(), 'binventory-take-or-stow-'));
let browser: Browser;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let rack: Thing;
let bin: Thing;
let straps: Thing;
let problems: string[];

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
  problems = [];
  const { add } = app.running;
  rack = await add({ type: 'location', name: 'Garage' });
  bin = await add({ type: 'bin', name: 'Fasteners', parent: rack.id });
  straps = await add({ type: 'consumable', name: 'Straps', parent: bin.id, quantity: 8 });
  await add({ type: 'consumable', name: 'Hooks', parent: bin.id, quantity: 0 });
  await add({ type: 'consumable', name: LONG, parent: bin.id, quantity: 1250 });
  await add({ type: 'consumable', name: 'Glue', parent: bin.id, level: 'low' });
  await add({ type: 'asset', name: 'Stapler', parent: bin.id });
  await add({ type: 'bin', name: 'Small parts', parent: bin.id });
});
afterEach(async () => {
  await page?.context().close();
  await app?.close();
  expect(problems).toEqual([]);
});

async function open(path: string, viewport: { width: number; height: number }) {
  const context = await browser.newContext({ baseURL: app.address, viewport, hasTouch: true });
  page = await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto(path);
  await take().waitFor();
}
const button = (name: string | RegExp) => page.getByRole('button', { name });
const take = (name = 'Straps') => button(new RegExp(`^Take one ${name}`));
const stow = (name = 'Straps') => button(new RegExp(`^Stow one ${name}`));
const row = (name: string) => page.locator('.rows > li').filter({ hasText: name });
const heightOf = async (part: Locator) => (await part.boundingBox())!.height;
const left = async () => (await app.running.thing(straps.code)).quantity;
const changes = async () => (await app.running.detail(straps.code)).history.map(({ type, detail }) => [type, detail.take ?? detail.add]).slice(0, -1);

it.each([
  ['an open phone', OPEN, true],
  ['an open phone on its side', OPEN_ON_ITS_SIDE, true],
  ['a closed phone', CLOSED, false],
])('fits beside a long name on %s', async (_, size, isOneLine) => {
  await open(`/${bin.code}`, size);
  expect(await page.locator('html').evaluate((html) => html.scrollWidth - html.clientWidth)).toBe(0);
  const edges = [];
  for (const name of ['Straps', 'Hooks', LONG]) {
    for (const part of [take(name), stow(name)]) {
      const { x, width, height } = (await part.boundingBox())!;
      expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
      expect(x + width).toBeLessThanOrEqual(size.width - 16);
      edges.push(x);
    }
  }
  expect(new Set(edges).size).toBe(2);
  if (isOneLine) for (const each of await page.locator('.rows > li').all()) expect(await heightOf(each)).toBeLessThanOrEqual(46);
  expect(await page.locator('.rows a button').count()).toBe(0);
  expect(await button(/^(Take|Stow) one/).count()).toBe(6);
  expect(await take('Hooks').isDisabled()).toBe(true);
});

it('saves taps in a row as one change, also when the thing is opened right after them', async () => {
  await open(`/${bin.code}`, CLOSED);
  for (let count = 0; count < 3; count++) await take().tap();
  expect(await row('Straps').innerText()).toContain('5 left');
  expect(await left()).toBe(8);
  await row('Straps').locator('a').tap();
  await page.getByRole('heading', { name: 'Straps' }).waitFor();
  expect(await page.locator('.title-line').innerText()).toContain('5 left');
  await page.getByText('Took 3, 5 left').waitFor();
  expect(await changes()).toEqual([['picked', 3]]);
});

it('counts in the list of the desktop and on the page beside it, and saves after a moment', async () => {
  await open(`/${straps.code}?in=${bin.code}`, DESKTOP);
  expect(await page.locator('.rows-dense').count()).toBe(1);
  await stow().click();
  await stow().click();
  expect(await row('Straps').innerText()).toContain('10 left');
  expect(await page.locator('.title-line').innerText()).toContain('10 left');
  await expect.poll(left, { timeout: 5000 }).toBe(10);
  await page.getByText('Added 2, 10 now').waitFor();
  expect(new URL(page.url()).pathname).toBe(`/${straps.code}`);
});

it('counts what two devices take at the same time, and both show what is left', async () => {
  await open(`/${bin.code}`, CLOSED);
  const other = await browser.newPage({ baseURL: app.address, viewport: DESKTOP });
  await other.goto(`/${bin.code}`);
  const takeThere = other.getByRole('button', { name: /^Take one Straps/ });
  await takeThere.click();
  await take().tap();
  await takeThere.click();
  await takeThere.click();
  await expect.poll(left, { timeout: 5000 }).toBe(4);
  await button('Take one Straps, 4 left').waitFor();
  await other.getByRole('button', { name: 'Take one Straps, 4 left' }).waitFor();
  await other.close();
  expect((await changes()).toSorted()).toEqual([['picked', 1], ['picked', 3]]);
});

it.each([['an open phone', OPEN], ['a desktop', DESKTOP]])('takes nothing twice when an answer was lost, on %s', async (_, size) => {
  await open(`/${bin.code}`, size);
  const nameWidth = async () => (await row('Straps').locator('.row-title').boundingBox())!.width;
  const width = await nameWidth();
  await page.route('**/pick', async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await take().tap();
  await take().tap();
  await row('Straps').getByRole('alert').waitFor();
  expect(await left()).toBe(6);
  if (size === DESKTOP) expect(await nameWidth()).toBeCloseTo(width, 0);
  await button('Try again: Take 2, Straps').tap();
  await take().waitFor();
  expect(await row('Straps').innerText()).toContain('6 left');
  expect(await changes()).toEqual([['picked', 2]]);
});
