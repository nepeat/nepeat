import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { Thing } from '../src/shared/types.js';
import { launchChromium, serveBrowserApp } from './browser-app.js';
import { names, shown } from './helpers.js';

export const PHONE = { width: 382, height: 580 };
export const PHONE_ON_ITS_SIDE = { width: 594, height: 368 };
export const OPEN_PHONE = { width: 669, height: 867 };
export const OPEN_PHONE_ON_ITS_SIDE = { width: 951, height: 585 };
export const DESKTOP = { width: 1440, height: 900 };

const directory = mkdtempSync(join(tmpdir(), 'binventory-drag-'));
let browser: Browser;
let problems: string[];
export let app: Awaited<ReturnType<typeof serveBrowserApp>>;
export let context: BrowserContext;
export let page: Page;
export let house: Thing;
export let garage: Thing;
export let shelf: Thing;
export let crate: Thing;
export let tote: Thing;
export let pouch: Thing;
export let kitchen: Thing;
export let car: Thing;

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
  house = await add({ type: 'location', name: 'House' });
  garage = await add({ type: 'location', name: 'Garage', parent: house.id });
  shelf = await add({ type: 'bin', portable: false, name: 'Shelf', parent: garage.id });
  crate = await add({ type: 'bin', name: 'Crate', parent: shelf.id });
  tote = await add({ type: 'bin', name: 'Tote', parent: garage.id });
  pouch = await add({ type: 'bin', name: 'Pouch', parent: tote.id });
  kitchen = await add({ type: 'location', name: 'Kitchen', parent: house.id });
  car = await add({ type: 'location', portable: true, name: 'Car' });
});
afterEach(async () => {
  await context?.close();
  await app?.close();
  expect(problems).toEqual([]);
});

export async function open(path: string, viewport: { width: number; height: number }) {
  await context?.close();
  context = await browser.newContext({ baseURL: app.address, viewport, hasTouch: true });
  page = await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto(path);
  await row(house).waitFor();
}

export const row = ({ id }: Thing) => page.locator(`.branch[data-place="${id}"]`);
export const carried = () => page.locator('.carried');
export const notice = () => page.locator('.moved');
export const undo = () => notice().getByRole('button', { name: 'Undo' });
export const question = (text: string) => page.getByRole('dialog', { name: text });
/** The same sentence with the tag behind every name in it. */
export const withTags = (text: string) =>
  [house, garage, shelf, crate, tote, pouch, kitchen, car].reduce((text, thing) => text.replaceAll(new RegExp(`\\b${thing.name}\\b`, 'g'), shown(thing)), text);
export const address = () => new URL(page.url()).pathname;
/** The names of the places around it, as they are saved. */
export const pathOf = async ({ code }: Thing) => names((await app.running.thing(code)).path);
/** The same, as the tree on the screen shows them. */
export const shownIn = (thing: Thing) =>
  row(thing).evaluate((line) => {
    const around: string[] = [];
    for (let item = line.closest('li')!.parentElement!.closest('li'); item; item = item.parentElement!.closest('li')) {
      around.unshift(item.querySelector('a .words')!.textContent);
    }
    return around;
  });

export interface Pointer {
  down: (x: number, y: number) => Promise<unknown>;
  move: (x: number, y: number) => Promise<unknown>;
  up: () => Promise<unknown>;
}

export async function middle(thing: Thing): Promise<[number, number]> {
  const { x, y, width, height } = (await row(thing).boundingBox())!;
  return [x + width / 2, y + height / 2];
}
export async function lift(pointer: Pointer, thing: Thing) {
  await row(thing).scrollIntoViewIfNeeded();
  await pointer.down(...(await middle(thing)));
  await carried().waitFor();
}
/** Follows a place that moves because the tree scrolls, as a person does. */
export async function over(pointer: Pointer, thing: Thing) {
  const floor = await page.evaluate<number>("document.querySelector('.tabs')?.getBoundingClientRect().top || innerHeight");
  let last = Infinity;
  for (;;) {
    const [x, y] = await middle(thing);
    if (Math.abs(y - last) < 1 && y < floor) return;
    last = y;
    await pointer.move(x, Math.min(y, floor - 8));
    await page.waitForTimeout(60);
  }
}
export async function overTopLevel(pointer: Pointer) {
  const { x, y, width, height } = (await page.locator('.top-level span').boundingBox())!;
  await pointer.move(x + width / 2, y + height / 2);
}

/** What happens when the person looks at another app and comes back. */
const comeBack = () =>
  page.evaluate(`for (const state of ['hidden', 'visible']) {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }`);

/** What a drag does with every kind of pointer. */
export function testDragging(take: () => Promise<Pointer>, layouts: [name: string, path: () => string, size: typeof PHONE][]) {
  it.each(layouts)('moves a place into another one and back, on %s', async (_, path, size) => {
    await open(path(), size);
    const before = address();
    const pointer = await take();
    await lift(pointer, tote);
    await over(pointer, kitchen);
    await carried().getByText(withTags('Into Kitchen')).waitFor();
    expect(await row(kitchen).getAttribute('data-drop')).toBe('here');
    await pointer.up();

    await notice().getByText(withTags('Tote moved from Garage to Kitchen.')).waitFor();
    expect(await shownIn(tote)).toEqual(['House', 'Kitchen']);
    expect(await pathOf(pouch)).toEqual(['House', 'Kitchen', 'Tote']);
    expect([address(), await carried().count()]).toEqual([before, 0]);

    await undo().click();
    await notice().getByText(withTags('Tote is back in Garage.')).waitFor();
    expect(await shownIn(tote)).toEqual(['House', 'Garage']);
    expect(await pathOf(pouch)).toEqual(['House', 'Garage', 'Tote']);
  });

  it('opens a folded place that it rests on, and drops a place further in', async () => {
    await open('/places', PHONE);
    const pointer = await take();
    expect(await row(crate).count()).toBe(0);
    await lift(pointer, tote);
    await over(pointer, shelf);
    await row(crate).waitFor();
    await over(pointer, crate);
    await pointer.up();
    await notice().getByText(withTags('Tote moved from Garage to Crate.')).waitFor();
    expect(await shownIn(tote)).toEqual(['House', 'Garage', 'Shelf', 'Crate']);
    expect(await pathOf(tote)).toEqual(['House', 'Garage', 'Shelf', 'Crate']);
  });

  it('moves a place to the top level and back', async () => {
    await open('/places', PHONE);
    const pointer = await take();
    await lift(pointer, tote);
    await overTopLevel(pointer);
    await carried().getByText(withTags('On its own')).waitFor();
    await pointer.up();
    await notice().getByText(withTags('Tote moved out of Garage.')).waitFor();
    expect([await shownIn(tote), await pathOf(tote)]).toEqual([[], []]);
    await undo().click();
    await notice().getByText(withTags('Tote is back in Garage.')).waitFor();
    expect([await shownIn(tote), await pathOf(tote)]).toEqual([['House', 'Garage'], ['House', 'Garage']]);
  });

  it('shows where a place cannot go, and leaves it there', async () => {
    await open('/places', PHONE);
    await row(tote).getByRole('button').click();
    const pointer = await take();
    for (const [target, reason] of [
      [pouch, 'Pouch is inside Tote, so Tote cannot go in it.'],
      [garage, 'Tote is already in Garage.'],
    ] as const) {
      await lift(pointer, tote);
      const refused = await page.locator('[data-drop="refused"]').evaluateAll((rows) => rows.map((each) => each.getAttribute('data-place')));
      expect(refused.sort()).toEqual([garage.id, tote.id, pouch.id].sort());
      await over(pointer, target);
      await carried().getByText(withTags(reason)).waitFor();
      await pointer.up();
      await carried().waitFor({ state: 'detached' });
    }
    expect([await notice().count(), await pathOf(tote), address()]).toEqual([0, ['House', 'Garage'], '/places']);
  });

  it('asks before it moves a stationary place, which then moves like any other', async () => {
    await open('/places', PHONE);
    const pointer = await take();
    const asked = question(withTags('Garage is stationary. Move it to Kitchen?'));
    const drop = async () => {
      await lift(pointer, garage);
      await over(pointer, kitchen);
      await carried().getByText(withTags('Into Kitchen')).waitFor();
      await pointer.up();
      await asked.waitFor();
      expect([address(), await pathOf(garage), await notice().count()]).toEqual(['/places', ['House'], 0]);
    };
    await drop();
    await asked.getByRole('button', { name: 'Cancel' }).click();
    await asked.waitFor({ state: 'detached' });
    expect([await shownIn(garage), await pathOf(garage), await notice().count()]).toEqual([['House'], ['House'], 0]);

    await drop();
    await asked.getByRole('button', { name: 'Move', exact: true }).click();
    await notice().getByText(withTags('Garage moved from House to Kitchen.')).waitFor();
    expect([await shownIn(garage), await pathOf(shelf)]).toEqual([['House', 'Kitchen'], ['House', 'Kitchen', 'Garage']]);
    expect((await app.running.thing(garage.code)).portable).toBe(false);
    await undo().click();
    await notice().getByText(withTags('Garage is back in House.')).waitFor();
    expect([await shownIn(garage), await pathOf(shelf)]).toEqual([['House'], ['House', 'Garage']]);
  });

  it('moves a stationary bin without a question and offers Undo', async () => {
    await open('/places', PHONE);
    const pointer = await take();
    await lift(pointer, shelf);
    const refused = await page.locator('[data-drop="refused"]').evaluateAll((rows) => rows.map((each) => each.getAttribute('data-place')));
    expect(refused.sort()).toEqual([garage.id, shelf.id].sort());
    await over(pointer, kitchen);
    await pointer.up();
    await notice().getByText(withTags('Shelf moved from Garage to Kitchen.')).waitFor();
    expect(await page.getByRole('dialog').count()).toBe(0);
    expect([await shownIn(shelf), await pathOf(crate)]).toEqual([['House', 'Kitchen'], ['House', 'Kitchen', 'Shelf']]);
    expect((await app.running.thing(shelf.code)).portable).toBe(false);
    await undo().click();
    await notice().getByText(withTags('Shelf is back in Garage.')).waitFor();
    expect([await shownIn(shelf), await pathOf(crate)]).toEqual([['House', 'Garage'], ['House', 'Garage', 'Shelf']]);
  });

  it('goes on while newer data arrives, and shows it afterwards', async () => {
    await open('/places', PHONE);
    const pointer = await take();
    await lift(pointer, tote);
    await over(pointer, kitchen);
    const cellar = await app.running.add({ type: 'location', name: 'Cellar', parent: house.id });
    await app.running.move(car.code, garage.id);
    const loaded = page.waitForResponse('**/api/overview');
    await comeBack();
    await loaded;
    await page.waitForTimeout(200);
    expect([await row(cellar).count(), await row(kitchen).getAttribute('data-drop'), await carried().count()]).toEqual([0, 'here', 1]);
    await pointer.up();
    await notice().getByText(withTags('Tote moved from Garage to Kitchen.')).waitFor();
    await row(cellar).waitFor();
    expect([await shownIn(tote), await shownIn(car)]).toEqual([['House', 'Kitchen'], ['House', 'Garage']]);
  });
}

/** Scrolls down and up by holding a place near the edges, and stops in between. */
export async function testEdges(take: () => Promise<Pointer>, path: string, size: typeof PHONE) {
  for (let number = 1; number <= 20; number++) await app.running.add({ type: 'location', name: `Room ${number}`, parent: house.id });
  await open(path, size);
  const top = () => page.evaluate<number>("(document.querySelector('.pane-tree') ?? document.scrollingElement).scrollTop");
  const floor = await page.evaluate<number>("document.querySelector('.tabs')?.getBoundingClientRect().top || innerHeight");
  const pointer = await take();
  await lift(pointer, tote);
  const [x] = await middle(tote);
  await pointer.move(x, floor - 8);
  await expect.poll(top).toBeGreaterThan(150);
  await overTopLevel(pointer);
  await expect.poll(top).toBe(0);
  await pointer.move(x, size.height / 2);
  await page.waitForTimeout(150);
  expect(await top()).toBe(0);
  await pointer.up();
}
