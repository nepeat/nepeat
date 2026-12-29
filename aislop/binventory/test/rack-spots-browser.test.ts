import type { Locator, Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import type { RackView, Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';

const site = inject('site');
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let shelf: Thing;
let level: Thing;
type Position = [left: number, width: number, stack?: number];
const positions = new Map<string, Position>();

function locate(rack: RackView) {
  for (const { things, level } of rack.levels) {
    for (const thing of things) {
      if (thing.rack) locate(thing.rack);
      const position = positions.get(thing.id);
      if (!position) continue;
      const [left, width, stack] = position;
      thing.spot = {
        id: thing.id, level: level.id, left, width, photo: 'workshop', at: 1,
        ...(stack !== undefined && { stack }),
        box: [[left, 0], [left + width, 0], [left + width, 1], [left, 1]],
      };
    }
  }
}

beforeEach(async () => {
  positions.clear();
  app = await serveBrowserApp(site);
  [shelf, level] = await (await app.running.send('POST', '/api/shelves', { name: 'Workshop', tiers: 1 })).json() as [Thing, Thing];
  const browser = await openChromium();
  page = await browser.newPage({ baseURL: app.address, viewport: { width: 382, height: 580 } });
});

afterEach(async () => {
  await page?.close();
  await app?.close();
});

async function bin(name: string, position?: Position, parent = level) {
  const thing = await app.running.add({ type: 'bin', name, parent: parent.id, binColor: 'yellow' });
  if (position) positions.set(thing.id, position);
  return thing;
}

async function open(marked?: Thing, next?: Thing) {
  for (const thing of next ? [shelf, next] : [shelf]) {
    const detail = await app.running.detail(thing.code);
    detail.racks?.forEach(locate);
    await page.route((url) => url.pathname === `/api/things/${thing.code}`, (route) => route.fulfill({ json: detail }));
  }
  await page.goto(`/${shelf.code}${marked ? `?at=${marked.code}` : ''}`);
}

const rect = async (locator: Locator) => (await locator.boundingBox())!;
const box = (thing: Thing) => page.locator(`.rack-full .box[href^="/${thing.code}?"]`);

it.each([382, 669, 951, 1280])('keeps measured widths and gaps, with unknown positions separate at %i', async (width) => {
  const right = await bin('Adapters', [0.65, 0.3]);
  const left = await bin('Wires', [0.1, 0.2]);
  const unknown = await bin('Cable ties');
  await page.setViewportSize({ width, height: 700 });
  await open(unknown, right);
  const placed = page.locator('.rack-full .rack-placed');
  await expect.poll(() => placed.locator('.box').count()).toBe(2);
  expect(await placed.locator('.box').allTextContents()).toEqual([expect.stringContaining(left.name), expect.stringContaining(right.name)]);
  const [row, a, b] = await Promise.all([rect(placed), rect(box(left)), rect(box(right))]);
  expect(Math.abs((a.x - row.x) / row.width - 0.1)).toBeLessThan(0.04);
  expect(Math.abs((b.x - row.x) / row.width - 0.65)).toBeLessThan(0.04);
  expect(Math.abs(a.width / row.width - 0.2)).toBeLessThan(0.04);
  expect(Math.abs(b.width / row.width - 0.3)).toBeLessThan(0.04);
  expect(a.y).toBe(b.y);
  const other = page.locator('.rack-full .rack-unknown');
  expect(await other.innerText()).toContain('Position unknown');
  expect(await other.locator('.box-marked').innerText()).toContain(unknown.name);
  expect(await other.locator('svg.box-pointer').count()).toBe(0);
  await box(right).click();
  await expect.poll(() => page.locator('.reach .rack-placed .box-marked').count()).toBe(1);
  const small = await rect(page.locator('.reach .rack-placed'));
  expect((await rect(page.locator('.reach .box-marked'))).x - small.x).toBeGreaterThan(small.width / 2);
});

it('marks the bin without pointing at a position when nothing was measured', async () => {
  const yarn = await bin('Yarn');
  await bin('Thread');
  await open(yarn, yarn);
  await expect.poll(() => page.locator('.rack-full .rack-unknown .box').count()).toBe(2);
  expect(await page.locator('.rack-full .box-marked .box-pointer').innerText()).toBe('?');
  await box(yarn).click();
  await expect.poll(() => page.locator('.reach .rack-unknown .box-marked').count()).toBe(1);
  expect(await page.locator('.reach svg.box-pointer').count()).toBe(0);
});

it('keeps every overlapping or narrow bin visible, even with more unlocated bins than fit', async () => {
  const bins = [];
  for (let i = 0; i < 10; i++) bins.push(await bin(`Socket ${10 - i}`, [i / 10, 0.1]));
  const marked = await bin('Bolts', [0.9, 0.1]);
  for (let i = 0; i < 8; i++) await bin(`Clips ${i}`);
  await open(marked);
  const placed = page.locator('.rack-full .rack-placed');
  await expect.poll(() => placed.locator('.box').count()).toBe(11);
  expect(await page.locator('.rack-unknown .rack-more').count()).toBe(1);
  expect(await box(marked).locator('svg.box-pointer').count()).toBe(1);
  const row = await rect(placed);
  const boxes = await Promise.all([...bins, marked].map((bin) => rect(box(bin))));
  for (const [index, a] of boxes.entries()) {
    expect(a.width).toBeGreaterThan(30);
    expect(a.x).toBeGreaterThanOrEqual(row.x);
    expect(a.x + a.width).toBeLessThanOrEqual(row.x + row.width);
    for (const b of boxes.slice(index + 1)) {
      expect(a.x).toBeLessThanOrEqual(b.x);
      expect(a.x + a.width <= b.x || a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true);
    }
  }
});

it.each([382, 1280])('orders uneven stacks by height despite horizontal jitter at %i', async (width) => {
  const left = [
    await bin('Washers', [0.06, 0.31, 0.9]),
    await bin('Bolts', [0.05, 0.31, 0.6]),
    await bin('Hooks', [0.07, 0.31, 0.3]),
    await bin('Clamps', [0.04, 0.31, 0]),
  ];
  const right = [
    await bin('Bearings', [0.49, 0.22, 0.6]),
    await bin('Bushings', [0.5, 0.22, 0.3]),
    await bin('Axles', [0.52, 0.22, 0]),
  ];
  const single = await bin('Fuses', [0.82, 0.1]);
  await page.setViewportSize({ width, height: 700 });
  await open();
  await expect.poll(() => page.locator('.rack-full .rack-placed .box').count()).toBe(8);
  const floor = await rect(box(single));
  for (const stack of [left, right]) {
    const boxes = await Promise.all(stack.map((thing) => rect(box(thing))));
    expect(boxes.at(-1)!.y).toBe(floor.y);
    for (const [index, above] of boxes.slice(0, -1).entries()) {
      expect(above.y + above.height).toBeLessThanOrEqual(boxes[index + 1]!.y);
    }
  }
});

it('retains the date link on a measured bin inside a nested shelf', async () => {
  const [, inner] = await (await app.running.send('POST', '/api/shelves', { parent: level.id, name: 'Supplies', tiers: 2 })).json() as [Thing, Thing];
  const tea = await bin('Tea', [0.6, 0.4], inner);
  const mint = await app.running.add({ type: 'consumable', parent: tea.id, name: 'Mint', lots: [{ number: 'Mint', kind: 'expires', date: '2020-01-01', quantity: 1 }] });
  await open(tea);
  const nested = page.locator('.rack-full .rack-on-level .rack-placed');
  await expect.poll(() => nested.locator('.box-marked').count()).toBe(1);
  expect(await nested.locator('.date-mark').getAttribute('href')).toBe(`/${mint.code}`);
});
