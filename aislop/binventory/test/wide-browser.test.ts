import type { Browser, Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { ThingInput } from '../src/shared/inputs.js';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { typeLikeScanner } from './scanner.js';
import { shown, tagOf } from './helpers.js';

const WIDE = { width: 1440, height: 900 };
const UPRIGHT_TABLET = { width: 1032, height: 1376 };

const site = inject('site');
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let browser: Browser;
let page: Page;
let bin: Thing;
let items: Thing[];

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeAll(async () => {
  browser = await openChromium();
});

beforeEach(async () => {
  app = await serveBrowserApp(site);
  const { running } = app;
  const shelf = await running.add({ type: 'location', name: 'Shelf' });
  bin = await running.add({ type: 'bin', name: 'Tote', parent: shelf.id });
  items = [];
  for (const name of ['Flour', 'Rice', 'Sugar']) {
    items.push(await running.add({ type: 'consumable', name, level: 'low', parent: bin.id }));
  }
  page = await browser.newPage({
    baseURL: app.address,
    viewport: WIDE,
  });
});
afterEach(async () => {
  await page?.close();
  await app?.close();
});

const open = (path: string) => page.goto(path);
const address = () => {
  const { pathname, search } = new URL(page.url());
  return pathname + search;
};
const row = (thing: Thing) => page.locator('.pane-list .row', { hasText: tagOf(thing) });
const title = () => page.locator('main h1').innerText();
const scan = (thing: Thing) => typeLikeScanner(page, `https://bins.example.com/${thing.code}\n`);

describe('the wide layout', () => {
  it('keeps a keyboard entry point when the selected place is folded away', async () => {
    await open(`/${bin.code}`);
    const tree = page.locator('.pane-tree');
    await tree.getByRole('button', { name: 'Show what is in Shelf' }).click();
    await tree.getByRole('link', { name: 'Add a location' }).focus();
    await page.keyboard.press('Tab');
    expect(await tree.locator('.branch a:focus').allInnerTexts()).toEqual([expect.stringContaining('Shelf')]);
  });

  it('loads all places only where they are shown, and says on Home how many there are to count', async () => {
    for (let index = 1; index <= 20; index++) {
      const crate = await app.running.add({ type: 'bin', name: `Crate ${index}` });
      await app.running.add({ name: `Drill ${index}`, parent: crate.id });
    }
    const loads: string[] = [];
    page.on('request', (request) => {
      const { pathname, search } = new URL(request.url());
      if (pathname === '/api/overview') loads.push(search);
    });
    const side = (name: string) => page.locator('.side').getByRole('link', { name, exact: true });
    await open('/');
    const queue = page.locator('.panel', { hasText: 'Count next' });
    await queue.locator('header b', { hasText: '22' }).waitFor();
    const shownFirst = await queue.locator('.row').count();
    expect(shownFirst).toBeGreaterThan(4);
    expect(shownFirst).toBeLessThan(19);
    expect(new Set(loads)).toEqual(new Set(['?home']));

    await side('Places').click();
    await expect.poll(() => page.locator('.pane-list .row').count()).toBe(22);
    expect(loads.at(-1)).toBe('');
    await side('Count').click();
    await expect.poll(() => page.locator('.pane-list .row').count()).toBe(22);
    await side('Home').click();
    await queue.locator('header b', { hasText: '22' }).waitFor();
    await expect.poll(() => loads.at(-1)).toBe('?home');
  });

  it('keeps deeply nested place names visible and clickable in the list and the side tree', async () => {
    let parent = bin;
    for (let i = 1; i <= 15; i++) {
      parent = await app.running.add({ type: 'bin', name: `Box ${i}`, parent: parent.id });
    }
    const leaf = await app.running.add({ type: 'bin', name: 'Mint', parent: parent.id });
    await app.running.add({
      type: 'consumable', name: 'Tea', parent: leaf.id,
      lots: [{ number: '', date: '2020-02', kind: 'best_by', quantity: 4 }],
    });
    for (const width of [382, 669, 951, 1440]) {
      await page.setViewportSize({ width, height: 580 });
      await open(width < 951 ? '/places' : `/${parent.code}`);
      await page.locator('.tree .branch').first().waitFor();
      const folded = page.locator('.fold[aria-expanded=false]');
      while ((await folded.count()) > 0) await folded.first().click();
      const link = page.locator(`.branch[data-place="${leaf.id}"] a`).first();
      expect(await link.locator('> span').first().evaluate((name) => name.getBoundingClientRect().width)).toBeGreaterThan(0);
      expect(await page.locator('.tree').evaluate((tree) => tree.scrollWidth - tree.clientWidth)).toBe(0);
      await link.click();
      await page.locator('main h1', { hasText: leaf.name }).waitFor();
      expect(address()).toBe(`/${leaf.code}`);
    }
  });

  it('filters places including folded bins, without changing which branches were open', async () => {
    const kit = await app.running.add({ name: 'Travel kit', type: 'bin', parent: bin.id, binColor: 'green' });
    const cable = await app.running.add({ name: 'Cables', type: 'bin', parent: kit.id, binColor: 'blue' });
    for (const width of [382, 1104]) {
      await page.setViewportSize({ width, height: 580 });
      await open('/places');
      const filter = page.getByLabel('Filter places');
      const hidden = page.locator(`.tree [data-place="${cable.id}"]`);
      await filter.fill('travel blue');
      const result = page.locator('.row');
      await result.getByText('Cables', { exact: true }).waitFor();
      expect(await result.count()).toBe(1);
      await filter.fill('green');
      await result.getByText('Travel kit', { exact: true }).waitFor();
      await filter.fill(`#${cable.id.slice(0, 5)}`);
      await result.getByText('Cables', { exact: true }).waitFor();
      expect(new URL(page.url()).pathname).toBe('/places');
      await page.getByRole('button', { name: 'Clear', exact: true }).click();
      await page.locator('.tree .branch').first().waitFor();
      expect(await hidden.count()).toBe(0);
    }
  });

  it.each([382, 951, 1104])('keeps the filter of Places after a place was opened, and starts again without it, at %i px', async (width) => {
    const kit = await app.running.add({ name: 'Travel kit', type: 'bin', parent: bin.id });
    await page.setViewportSize({ width, height: 585 });
    await open('/places');
    const filter = page.getByLabel('Filter places');
    const result = page.locator('.rows .row');
    await filter.fill('travel ki');
    await expect.poll(() => result.count()).toBe(1);
    await result.click();
    await page.waitForURL(`**/${kit.code}`);
    await page.goBack();
    await filter.waitFor();
    expect(await filter.inputValue()).toBe('travel ki');
    await result.getByText('Travel kit', { exact: true }).waitFor();
    expect(await result.count()).toBe(1);
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    expect([address(), await filter.inputValue()]).toEqual(['/places', '']);
    await filter.fill('travel');
    await page.getByRole('link', { name: 'Places', exact: true }).first().click();
    await expect.poll(() => filter.inputValue()).toBe('');
  });

  it.each([382, 951, 1104])('opens what a scanner types on Places and keeps it out of the filter, at %i px', async (width) => {
    const radio = await app.running.add({ name: 'Radio', parent: bin.id, serialNumber: 'EX-10442' });
    await page.setViewportSize({ width, height: 585 });
    await open('/places');
    const filter = page.getByLabel('Filter places');
    await filter.fill('tot');
    await scan(bin);
    await page.waitForURL(`**/${bin.code}`);
    await page.goBack();
    await filter.waitFor();
    expect(await filter.inputValue()).toBe('tot');
    await typeLikeScanner(page, 'EX-10442\n');
    await page.waitForURL(`**/${radio.code}*`);
    await page.goBack();
    await filter.waitFor();
    await filter.focus();
    await typeLikeScanner(page, 'https://bins.example.com/bin-zzzzzz\n');
    await page.waitForURL(/\/\?q=/);
    await page.getByText(/^Nothing matches/).waitFor();
    await page.goBack();
    await filter.waitFor();
    expect(await filter.inputValue()).toBe('tot');
  });

  it('starts above the width of an upright tablet, and keeps a form when the tablet is turned', async () => {
    await page.setViewportSize(UPRIGHT_TABLET);
    await open('/new');
    await page.getByLabel('Name').fill('Half finished');
    expect([await page.locator('.tabs').count(), await page.locator('.side').count()]).toEqual([1, 0]);
    await page.setViewportSize({ width: UPRIGHT_TABLET.height, height: UPRIGHT_TABLET.width });
    await page.locator('.side').waitFor();
    expect(await page.locator('.tabs').count()).toBe(0);
    expect(await page.getByLabel('Name').inputValue()).toBe('Half finished');
  });

  it('keeps the list next to what is opened, also after a reload and an edit', async () => {
    const [flour] = items as [Thing, Thing, Thing];
    await open('/list/low');
    await row(flour).click();
    await page.locator('main h1').waitFor();
    expect([address(), await title(), await row(flour).getAttribute('aria-current')]).toEqual([
      `/${flour.code}?list=low`,
      'Flour',
      'true',
    ]);

    await page.reload();
    await row(items[2]!).waitFor();
    await page.locator('main').getByRole('link', { name: 'Edit' }).click();
    await page.getByRole('button', { name: 'Save' }).click();
    await page.waitForURL(`**/${flour.code}?list=low`);

    await page.locator('main').getByText('Plenty', { exact: true }).click();
    await expect.poll(() => row(flour).count()).toBe(0);
    expect(await title()).toBe('Flour');
  });

  it('tells units apart in a bin without stretching a row or covering Take and Stow', async () => {
    const name = 'Lab server';
    const one = await app.running.add({ name, parent: bin.id, serialNumber: 'LAB-01', assetTag: 'KIT-1' });
    const two = await app.running.add({ name, parent: bin.id, serialNumber: '02'.repeat(50) });
    await open(`/${bin.code}`);
    await row(one).getByText('KIT-1').waitFor();
    expect(await row(one).locator('.number-serial b').innerText()).toBe('LAB-01');
    expect(await row(two).locator('.number-serial').getAttribute('title')).toBe(two.serialNumber);
    for (const width of [1104, 1281, 1440]) {
      await page.setViewportSize({ width, height: 780 });
      const columns = await page.locator('.pane-list').evaluate((pane) => ({
        overflow: pane.scrollWidth > pane.clientWidth,
        heights: [...pane.querySelectorAll('.row')].map((node) => node.clientHeight),
        serials: [...pane.querySelectorAll('.row .number-serial')].map((node) => node.getBoundingClientRect().left),
        names: [...pane.querySelectorAll('.row-title')].map((node) => node.clientWidth),
      }));
      expect(columns.overflow).toBe(false);
      expect(new Set(columns.heights).size).toBe(1);
      expect(new Set(columns.serials).size).toBe(1);
      expect(Math.min(...columns.names)).toBeGreaterThan(100);
    }
    await app.running.add({ name: 'Foil', type: 'consumable', quantity: 2, parent: bin.id });
    await page.reload();
    await page.setViewportSize({ width: 1281, height: 780 });
    await row(one).waitFor();
    expect(await row(one).locator('.row-title').evaluate((node) => node.clientWidth)).toBeGreaterThan(100);
    await page.locator('.take-or-stow button').first().click();
    await page.locator('.row-stock').getByText('1 left', { exact: true }).waitFor();
  });

  it('shows serials and asset tags next to a counted consumable, and leaves them out only where a name needs the room', async () => {
    const box = await app.running.add({ type: 'bin', name: 'Network spares' });
    const both = await app.running.add({ name: 'Switch', parent: box.id, serialNumber: 'EX-0042', assetTag: 'LAB-42' });
    const serialOnly = await app.running.add({ name: 'Router', parent: box.id, serialNumber: 'EX-0043' });
    const long = await app.running.add({ name: 'Access point for the far end of the garden', parent: box.id, serialNumber: 'EX-0044' });
    const cables = await app.running.add({ name: 'Cables', type: 'consumable', quantity: 24, parent: box.id });
    for (const width of [1104, 1440]) {
      await page.setViewportSize({ width, height: 780 });
      await open(`/${box.code}`);
      await row(long).waitFor();
      const part = async (thing: Thing, name: string) => (await row(thing).locator(name).boundingBox())!;
      const isShown = async (thing: Thing) => {
        const [line, number] = [(await row(thing).boundingBox())!, await part(thing, '.number-serial')];
        return number.y >= line.y - 1 && number.y + number.height <= line.y + line.height + 1;
      };
      expect([await isShown(both), await isShown(serialOnly), await isShown(long)]).toEqual([true, true, false]);
      const tag = await part(both, '.number-asset-tag');
      const serial = await part(serialOnly, '.number-serial');
      expect(serial.x + serial.width).toBeLessThanOrEqual(tag.x + 1);
      for (const thing of [both, serialOnly]) {
        const [name, number] = [await part(thing, '.row-title'), await part(thing, '.number-serial')];
        expect(name.x + name.width).toBeLessThanOrEqual(number.x + 1);
        expect(await row(thing).locator('.words').evaluate((words) => words.scrollWidth <= words.clientWidth)).toBe(true);
      }
      const heading = (await page.getByRole('button', { name: 'Sort by Asset tag' }).boundingBox())!;
      expect(Math.abs(heading.x + heading.width - tag.x - tag.width)).toBeLessThan(6);
      const take = (await page.getByRole('button', { name: /^Take one Cables/ }).boundingBox())!;
      const cableName = await part(cables, '.row-title');
      expect(cableName.x + cableName.width).toBeLessThanOrEqual(take.x + 1);
      expect(new Set(await page.locator('.pane-list .row').evaluateAll((rows) => rows.map((each) => each.clientHeight))).size).toBe(1);
    }
  });

  it('counts every asset as one, and says what is stored', async () => {
    const { running } = app;
    const add = (input: ThingInput) => running.add({ parent: bin.id, ...input });
    const server = await add({ name: 'Server', holdsThings: true });
    await add({ name: 'Card', parent: server.id });
    await add({ type: 'consumable', name: 'Foil', quantity: 4 });
    await add({ type: 'bin', name: 'Pouch' });
    const [sale, used, missing] = [await add({ name: 'Old lamp' }), await add({ name: 'Drill' }), await add({ name: 'Chisel' })];
    await running.act(sale.code, 'liquidate', { state: 'for_sale' });
    await running.act(used.code, 'pick', { inUse: true });
    const seen = (await running.detail(bin.code)).contents.filter(({ id }) => id !== missing.id && id !== used.id);
    await running.count(bin.code, seen.map(({ id }) => id));

    await open(`/${bin.code}`);
    const line = (name: string) => page.locator('.rows-dense > li', { has: page.locator('.row-title', { hasText: name }) });
    const cells = async (name: string) => [await line(name).locator('.row-stock').innerText(), await line(name).locator('.row-status').innerText()];
    await line('Server').waitFor();
    expect(await cells('Server')).toEqual(['1', 'Stored']);
    expect(await line('Server').locator('.row-inside').innerText()).toBe('1 inside');
    expect(await cells('Foil')).toEqual(['4 left', 'Stored']);
    expect(await cells('Pouch')).toEqual(['', '']);
    expect(await cells('Old lamp')).toEqual(['1', 'To sell']);
    expect(await cells('Drill')).toEqual(['1', 'In use']);
    expect(await cells('Chisel')).toEqual(['1', 'Unverified']);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.rows:not(.rows-dense) .row').first().waitFor();
    expect(await page.getByText('Stored', { exact: true }).count()).toBe(0);
  });

  it('opens the address on a label next to the place it belongs to', async () => {
    const [flour] = items as [Thing, Thing, Thing];
    await open(`/${flour.code}`);
    await page.locator('.pane-list .pane-title').filter({ hasText: 'Tote' }).waitFor();
    await page.locator('.pane-tree [aria-current]').filter({ hasText: 'Tote' }).waitFor();
    expect([await title(), await page.locator('.pane-list .pane-title').innerText()]).toEqual(['Flour', shown(bin)]);
    expect(await page.locator('.pane-tree [aria-current]').innerText()).toContain('Tote');
  });

  it('moves through a list with the arrow keys, and back in one step', async () => {
    await open('/list/low');
    await row(items[0]!).waitFor();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.locator('main h1').waitFor();
    const first = address();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect.poll(address).not.toBe(first);
    await expect.poll(() => page.evaluate('document.activeElement.ariaCurrent')).toBe('true');
    await page.goBack();
    await expect.poll(address).toBe('/list/low');
  });
});

describe('a scanner that types, on a wide screen', () => {
  it('keeps a natural column sort for search only and restores the original order on the third press', async () => {
    for (const serialNumber of ['Lab-10', '', 'Lab-2']) {
      await app.running.add({ name: 'Radio', parent: bin.id, serialNumber });
    }
    await open('/?q=Radio');
    const serials = () => page.locator('.pane-list .row').evaluateAll((rows) =>
      rows.map((item) => item.querySelector('.number-serial b')?.textContent ?? ''));
    const sort = page.getByRole('button', { name: /Serial/ });
    await sort.waitFor();
    const original = await serials();
    await sort.click();
    expect(await serials()).toEqual(['Lab-2', 'Lab-10', '']);
    await page.reload();
    await sort.waitFor();
    expect(await serials()).toEqual(['Lab-2', 'Lab-10', '']);
    await sort.press('Enter');
    expect(await serials()).toEqual(['Lab-10', 'Lab-2', '']);
    await page.getByRole('searchbox').press('Enter');
    await page.locator('.row[aria-current] .number-serial').getByText('Lab-10').waitFor();
    await open('/?q=Radio');
    await sort.click();
    expect(await serials()).toEqual(original);
    await open('/list/low');
    await page.getByRole('button', { name: 'Sort by Name' }).click();
    await page.getByRole('button', { name: 'Name, ascending' }).click();
    expect(await page.locator('.row-title .words').allTextContents()).toEqual(['Sugar', 'Rice', 'Flour']);
    await open('/?q=Radio');
    await sort.waitFor();
    expect(await serials()).toEqual(original);
  });

  it('uses the normal order while the column that a list is sorted by has no room, and says when it is sorted again', async () => {
    const places = ['Attic', 'Cellar', 'Barn'];
    for (const [index, name] of places.entries()) {
      const place = await app.running.add({ type: 'location', name });
      await app.running.add({ name: `Radio ${index + 1}`, parent: place.id });
    }
    await page.setViewportSize({ width: 1104, height: 780 });
    await open('/?q=Radio');
    const names = () => page.locator('.pane-list .row-title .words').allTextContents();
    const sorted = page.getByRole('button', { name: 'Where, ascending' });
    await page.getByRole('button', { name: 'Sort by Where' }).click();
    await sorted.waitFor();
    await expect.poll(names).toEqual(['Radio 1', 'Radio 3', 'Radio 2']);
    await page.locator('.pane-list .row', { hasText: 'Radio 3' }).click();
    await page.locator('main h1', { hasText: 'Radio 3' }).waitFor();
    await expect.poll(names).toEqual(['Radio 1', 'Radio 2', 'Radio 3']);
    expect(await sorted.isVisible()).toBe(false);
    await page.reload();
    await page.locator('.pane-list .row').first().waitFor();
    expect(await names()).toEqual(['Radio 1', 'Radio 2', 'Radio 3']);
    await page.getByRole('button', { name: 'Close' }).click();
    await sorted.waitFor();
    await expect.poll(names).toEqual(['Radio 1', 'Radio 3', 'Radio 2']);
  });

  it('opens the best match on Enter whatever the saved order is', async () => {
    const saw = await app.running.add({ name: 'Saw', parent: bin.id });
    await app.running.add({ name: 'Coping saw blades', parent: bin.id });
    await open('/?q=saw');
    await page.getByRole('button', { name: 'Sort by Name' }).click();
    expect(await page.locator('.pane-list .row-title .words').allTextContents()).toEqual(['Coping saw blades', 'Saw']);
    await page.getByRole('searchbox').press('Enter');
    await page.waitForURL(`**/${saw.code}?q=saw`);
  });

  it('keeps each row under the pointer while Take changes what a list is sorted by', async () => {
    const box = await app.running.add({ type: 'bin', name: 'Spares' });
    const add = (name: string, quantity: number) => app.running.add({ type: 'consumable', name, quantity, parent: box.id });
    const [ties, nuts] = [await add('Ties', 12), await add('Nuts', 11)];
    await open(`/${box.code}`);
    const sort = page.getByRole('button', { name: /^(Sort by )?Qty/ });
    await sort.click();
    const names = () => page.locator('.pane-list .row-title .words').allTextContents();
    expect(await names()).toEqual(['Nuts', 'Ties']);
    const { x, y } = (await page.getByRole('button', { name: /^Take one Ties/ }).boundingBox())!;
    const take = () => page.mouse.click(x + 5, y + 5);
    const left = async ({ id }: Thing) => (await app.running.thing(id)).quantity;
    await take();
    await take();
    await take();
    await expect.poll(() => left(ties)).toBe(9);
    await add('Bolts', 10);
    await page.locator('.pane-list').getByText('Bolts').waitFor();
    expect(await names()).toEqual(['Bolts', 'Nuts', 'Ties']);
    await sort.click();
    await sort.click();
    await sort.click();
    expect(await names()).toEqual(['Ties', 'Bolts', 'Nuts']);
    expect(await left(nuts)).toBe(11);
  });

  it('lists what has a part of a code on Enter, even with a single match', async () => {
    const old = await app.running.addOld('BIN-002', 'Crate');
    await open('/places');
    const search = page.getByRole('searchbox');
    for (const [text, thing] of [['bin-2', old], ['b2', old], ['002', old], [`#${bin.id.slice(0, 5)}`, bin], [`bin-${bin.id.slice(0, 5)}`, bin]] as const) {
      const before = address();
      await search.fill(text);
      await search.press('Enter');
      await expect.poll(address).not.toBe(before);
      expect(address()).toBe(`/?q=${encodeURIComponent(text)}`);
      await row(thing).waitFor();
    }
    await search.fill(bin.code);
    await search.press('Enter');
    await page.waitForURL(`**/${bin.code}`);
  });

  it('opens what was scanned from every list', async () => {
    const [flour] = items as [Thing, Thing, Thing];
    for (const path of ['/', '/places', '/list/low', '/history', '/?q=rice', `/${bin.code}`]) {
      await open(path);
      await page.getByRole('searchbox').waitFor();
      await scan(flour);
      await page.waitForURL(`**/${flour.code}`);
      expect([path, await page.getByRole('searchbox').inputValue()]).toEqual([path, '']);
    }
  });

  it('opens the Pole barcode from desktop search and asks if a maker used the same code', async () => {
    await open('/places');
    await page.getByRole('searchbox').waitFor();
    const code = bin.code.toUpperCase();
    await typeLikeScanner(page, `]C0${code}\n`);
    await page.waitForURL(`**/${bin.code}`);
    await app.running.add({ name: 'Drill', serialNumber: code });
    await typeLikeScanner(page, `]C0${code}\n`);
    await page.waitForURL(`**/?q=${code}`);
    // Sooner, it would be the rest of the label that was just scanned.
    await page.waitForTimeout(1500);
    await typeLikeScanner(page, `HTTPS://GEAR.EXAMPLE.ORG/${code}\n`);
    await page.waitForURL(`**/${bin.code}`);
  });

  it('opens a short address of the app, and not a bare barcode that looks like one', async () => {
    const { code } = await app.running.addOld('BIN-1234', 'Crate');
    await open('/places');
    await page.getByRole('searchbox').waitFor();
    await typeLikeScanner(page, 'B1234\n');
    await page.waitForURL('**/?q=B1234');
    await typeLikeScanner(page, 'HTTPS://BINVENTORY.EXAMPLE.COM/B1234\n');
    await page.waitForURL(`**/${code}`);
  });

  it('starts counting a bin, and then ticks what is in it', async () => {
    const [flour] = items as [Thing, Thing, Thing];
    await open('/count');
    await page.getByRole('button', { name: 'Open camera' }).waitFor();
    await scan(bin);
    await page.waitForURL(`**/count/${bin.code}`);
    await page.getByRole('checkbox').first().waitFor();
    await scan(flour);
    await page.getByRole('button', { name: 'Compare (1 ticked)' }).waitFor();
  });

  it('neither saves nor leaves a form', async () => {
    await open('/new');
    await page.getByLabel('Name').fill('Draft');
    await page.locator('.form').getByText('Consumable').click();
    const submissions: string[] = [];
    page.on('request', (request) => {
      const { pathname } = new URL(request.url());
      if (/^\/api\/(scan|search)$/.test(pathname) || request.method() === 'POST') submissions.push(pathname);
    });
    await scan(bin);
    expect(address()).toBe('/new');
    expect(await page.getByLabel('Name').inputValue()).toBe('Draft');
    expect(submissions).toEqual([]);
  });

  it('neither saves nor leaves a form in a dialog', async () => {
    await open(`/${bin.code}`);
    await page.getByRole('button', { name: 'New item' }).click();
    const dialog = page.getByRole('dialog', { name: 'New item' });
    const serial = dialog.getByRole('textbox', { name: 'Serial number', exact: true });
    await serial.focus();
    await scan(items[0]!);
    expect(await serial.inputValue()).toContain(items[0]!.code);
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Draft');
    await dialog.getByText('Consumable').click();
    await scan(items[1]!);
    await page.keyboard.press('/');
    await page.waitForTimeout(500);
    expect([address(), await dialog.getByRole('textbox', { name: 'Name', exact: true }).inputValue()]).toEqual([`/${bin.code}`, 'Draft']);
    expect((await app.running.detail(bin.code)).contents).toHaveLength(3);
  });

  it('leaves "/" to jump to the search when it is pressed alone', async () => {
    await open('/new');
    await page.getByLabel('Name').waitFor();
    await page.keyboard.press('/');
    await page.keyboard.type('rice', { delay: 90 });
    await page.waitForURL('**/?q=rice');
    await row(items[1]!).waitFor();
  });
});
