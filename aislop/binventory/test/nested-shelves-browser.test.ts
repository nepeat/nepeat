import type { Browser, Locator, Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, expect, inject, it, vi } from 'vitest';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { shown, tagOf } from './helpers.js';

const CLOSED = { width: 382, height: 580 };
const SIZES = [
  ['a closed phone', CLOSED],
  ['an open phone on its side', { width: 951, height: 585 }],
  ['a desktop', { width: 1280, height: 860 }],
] as const;

/** A shelf with its levels from the lowest up. */
type Shelf = [Thing, ...Thing[]];

const site = inject('site');
let browser: Browser;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let basement: Thing;
let rack: Shelf;
let problems: string[];

vi.setConfig({ testTimeout: 40_000, hookTimeout: 60_000 });

beforeAll(async () => {
  browser = await openChromium();
});
beforeEach(async () => {
  app = await serveBrowserApp(site);
  problems = [];
  basement = await app.running.add({ type: 'location', name: 'Basement' });
  rack = await addShelf('Metal rack', basement, 4);
});
afterEach(async () => {
  await page?.context().close();
  await app?.close();
  expect(problems).toEqual([]);
});

async function addShelf(name: string, parent: Thing, tiers: number, more = {}): Promise<Shelf> {
  const response = await app.running.send('POST', '/api/shelves', { name, parent: parent.id, tiers, ...more });
  const [shelf, ...levels] = (await response.json()) as Shelf;
  return [shelf, ...levels.reverse()];
}
async function open(path: string, viewport: { width: number; height: number } = CLOSED) {
  await page?.context().close();
  const context = await browser.newContext({ baseURL: app.address, viewport, hasTouch: true });
  page = await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto(path);
}
const drawing = () => page.locator('.rack-full');
const nested = () => drawing().locator('.rack-on-level');
const box = (thing: Thing) => drawing().locator('.box').filter({ hasText: tagOf(thing) });
const place = async (locator: Locator) => (await locator.boundingBox())!;
const isInside = async (inner: Locator, outer: Locator) => {
  const [a, b] = [await place(inner), await place(outer)];
  return a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height;
};

it.each(SIZES)('draws all levels of a shelf that stands on top or on a level in between, on %s', async (_, size) => {
  const tower = await addShelf('Tower', rack[4]!, 10, { look: 'wire', portable: true });
  await addShelf('Cellar tower', rack[2]!, 10);
  const tote = await app.running.add({ type: 'bin', name: 'Yarn', parent: tower[7]!.id });
  await open(`/${rack[0].code}`, size);
  await nested().first().waitFor();
  const levels = drawing().locator('> .rack-level');
  for (const [index, count] of [[0, 1], [1, 0], [2, 1], [3, 0]] as const) {
    const inside = levels.nth(index).locator('.rack-on-level');
    expect(await inside.count()).toBe(count);
    if (count === 0) continue;
    expect(await inside.locator('.rack-level').count()).toBe(10);
    expect(await isInside(inside, levels.nth(index))).toBe(true);
    expect((await place(inside)).height).toBeGreaterThan(4 * (await place(levels.nth(1))).height);
  }
  expect(await nested().first().locator('.rack-wire.rack-rolling').count()).toBe(1);
  expect(await isInside(box(tote), nested().first().locator('.rack-level').nth(3))).toBe(true);
  expect((await nested().first().locator('.rack-plate').innerText()).split(/\s+/)).toEqual(['Tower', tagOf(tower[0])]);
  expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
});

it('opens a box on the nested shelf, and the shelf itself from anywhere else on it', async () => {
  const tower = await addShelf('Tower', rack[4]!, 3);
  const tote = await app.running.add({ type: 'bin', name: 'Yarn', parent: tower[2]!.id });
  await open(`/${rack[0].code}`);
  await box(tote).tap();
  await page.waitForURL(`**/${tote.code}?in=${tower[2]!.code}`);
  await page.goto(`/${rack[0].code}`);
  const { width, height } = await place(nested());
  for (const position of [{ x: width - 30, y: height / 2 }, { x: 20, y: height - 12 }]) {
    await nested().tap({ position });
    await page.waitForURL(`**/${tower[0].code}?in=${rack[4]!.code}`);
    await page.goto(`/${rack[0].code}`);
  }
});

it('opens the nested shelf when tapping the number of extra bins', async () => {
  const tower = await addShelf('Tower', rack[4]!, 3);
  for (let i = 0; i < 10; i++) await app.running.add({ type: 'bin', name: `Yarn ${i}`, parent: tower[2]!.id });
  await open(`/${rack[0].code}`);
  const more = nested().locator('b.rack-more');
  await more.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await place(more);
  await page.touchscreen.tap(x + width / 2, y + height / 2);
  await expect.poll(() => new URL(page.url()).pathname).toBe(`/${tower[0].code}`);
});

it('is one entry with a short description for the keyboard and a screen reader', async () => {
  const tower = await addShelf('Tower', rack[4]!, 10);
  for (const level of tower.slice(1)) await app.running.add({ type: 'bin', name: 'Yarn', parent: level.id });
  await addShelf('Doll shelf', tower[3]!, 1);
  await open(`/${rack[0].code}`);
  await drawing().getByRole('link', { name: `${shown(rack[4]!)}, 1 thing` }).focus();
  await page.keyboard.press('Tab');
  const focused = () => page.evaluate<string>("document.activeElement.getAttribute('aria-label')");
  expect(await focused()).toBe(`${shown(tower[0])}, shelf with 10 levels, 11 things`);
  await page.keyboard.press('Tab');
  expect(await focused()).toBe(`${shown(rack[3]!)}, Empty`);
  expect(await drawing().getByRole('link').count()).toBe(4 + 1 + 3);
});

it('draws shelves inside each other until there is no room, and then a plain one', async () => {
  let level = rack[2]!;
  for (const name of ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth']) {
    const shelf = await addShelf(name, level, 2);
    await app.running.add({ name: 'Marble', parent: shelf[2]!.id });
    level = shelf[1]!;
  }
  await open(`/${rack[0].code}`);
  await nested().first().waitFor();
  const widths = await nested().evaluateAll((each) => each.map((one) => one.getBoundingClientRect().width));
  expect(widths.length).toBeGreaterThanOrEqual(4);
  for (const [index, width] of widths.entries()) expect(width).toBeLessThan(widths[index - 1] ?? Infinity);
  expect(await nested().locator('.rack-sketch').count()).toBe(1);
  expect(await nested().last().locator('> .rack-sketch').count()).toBe(1);
});

it('loads everything with the page, and scrolls past a very tall one on a closed phone', async () => {
  const tower = await addShelf('Tower', rack[4]!, 30);
  await addShelf('Doll shelf', tower[15]!, 4);
  await open('/');
  const asked: string[] = [];
  page.on('request', (request) => request.url().includes('/api/things/') && asked.push(request.url()));
  await page.evaluate(`document.body.append(Object.assign(document.createElement('a'), { href: '/${rack[0].code}', id: 'go' })); document.querySelector('#go').click()`);
  await nested().first().waitFor();
  expect(asked.map((url) => new URL(url).pathname.split('/').at(-1))).toEqual(asked.map(() => rack[0].code));
  const { x, width } = await place(nested().first());
  await page.mouse.move(x + width / 2, 300);
  const levels = page.getByRole('heading', { name: 'Levels' });
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, 700);
      return (await place(levels)).y;
    })
    .toBeLessThan(CLOSED.height);
});

it('marks the level on the nested shelf that a thing is on, in both drawings', async () => {
  const tower = await addShelf('Tower', rack[4]!, 10);
  const tote = await app.running.add({ type: 'bin', name: 'Yarn', parent: tower[7]!.id });
  const needle = await app.running.add({ name: 'Needle', parent: tote.id });
  const marks = (within: Locator) => within.locator('.rack-on-level .rack-level').evaluateAll((all) => all.map((level) => level.classList.contains('rack-marked')));
  const seventh = [false, false, false, true, false, false, false, false, false, false];
  await open(`/${needle.code}`);
  const reach = page.locator('.reach');
  await reach.locator('.rack-marked').waitFor();
  expect(await marks(reach)).toEqual(seventh);
  expect(await reach.locator('.rack-marked').count()).toBe(1);
  expect(await reach.innerText()).toMatch(/Level 7\u2060?#\w+\s+Tower\u2060?#\w+\s+on Metal rack, Level 4\u2060?#\w+/);
  await reach.click();
  await page.waitForURL(`**/${rack[0].code}?at=${tote.code}`);
  await drawing().locator('.box-marked').waitFor();
  expect(await marks(drawing())).toEqual(seventh);
  await expect
    .poll(async () => {
      const { y, height } = await place(box(tote));
      return y >= 0 && y + height <= (await place(page.locator('.tabs'))).y;
    })
    .toBe(true);
});

it.each(SIZES)('shows it on the small shelves of a place too, on %s', async (_, size) => {
  await addShelf('Wire shelf', basement, 5, { look: 'wire' });
  const tower = await addShelf('Tower', rack[4]!, 10);
  await app.running.add({ type: 'bin', name: 'Yarn', parent: tower[7]!.id });
  await open(`/${basement.code}`, size);
  const racks = page.locator('.racks > li');
  await racks.locator('.rack-on-level').waitFor();
  expect(await racks.count()).toBe(2);
  const small = racks.filter({ has: page.locator('.rack-on-level') });
  expect(await small.locator('.rack-on-level .rack-level').count()).toBe(10);
  expect(await small.locator('.rack-on-level .box').count()).toBe(1);
  const floors = await racks.locator('> a > .rack').evaluateAll((all) => all.map((each) => Math.round(each.getBoundingClientRect().bottom)));
  expect(floors[0]).toBe(floors[1]);
  await small.locator('a').click({ position: { x: 30, y: 60 } });
  await page.waitForURL(`**/${rack[0].code}`);
});
