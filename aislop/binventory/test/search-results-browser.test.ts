import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { tagOf } from './helpers.js';
import { typeLikeScanner } from './scanner.js';

const site = inject('site');
const closed = { width: 382, height: 580 };
const open = { width: 669, height: 867 };
const side = { width: 951, height: 585 };
const desk = { width: 1104, height: 800 };
const mac = '02:00:5E:10:2A:03';
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let bin: Thing;
let first: Thing;
let cable: Thing;

beforeEach(async () => {
  app = await serveBrowserApp(site);
  const { add } = app.running;
  bin = await add({ type: 'bin', name: 'Patch kit' });
  first = await add({
    name: 'Network switch',
    serialNumber: 'SW-7141',
    assetTag: 'LAB-013',
    identifiers: ['02:00:5E:10:2A:01', mac],
    parent: bin.id,
  });
  await add({ name: first.name, serialNumber: 'SW-7142', parent: bin.id });
  cable = await add({ type: 'consumable', name: 'Network cable', quantity: 8, barcode: 'ROLL-42', parent: bin.id });
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: open, hasTouch: true });
});

afterEach(async () => {
  await page?.close();
  await app?.close();
});

const row = (thing: Thing) => page.locator('.rows-search > li', { hasText: tagOf(thing) });
const take = () => row(cable).getByRole('button', { name: /^Take one/ });
const stow = () => row(cable).getByRole('button', { name: /^Stow one/ });

it('shows only the numbers on the label and the other number that explains the match', async () => {
  const old = await app.running.addOld('ITM-0042', 'Tool roll');
  for (const [query, expected] of [
    ['switch', ['SW-7141', 'LAB-013']],
    ['LAB-013', ['SW-7141', 'LAB-013']],
    ['SW7141', ['SW-7141', 'LAB-013']],
    ['02-00-5e-10-2a-03', ['SW-7141', 'LAB-013', mac]],
    ['switch 102a03', ['SW-7141', 'LAB-013', mac]],
  ] as const) {
    await page.goto(`/?q=${encodeURIComponent(query)}`);
    await row(first).waitFor();
    expect(await row(first).locator('.number b').allTextContents()).toEqual(expected);
  }
  await page.goto('/?q=roll-42');
  await row(cable).getByText('Barcode ROLL-42').waitFor();
  await page.goto('/?q=i42');
  await row(old).getByText('Old code ITM-0042').waitFor();
});

it.each(['/move', '/stow', '/count'])('keeps the numbers in the choice and never offers a stock change at %s', async (path) => {
  await page.goto(path === '/stow' ? `/stow/${bin.code}` : path);
  await page.locator('.picker input[type=text]').first().fill('network');
  await row(cable).waitFor();
  const choice = row(first).getByRole('button', { name: /Serial SW-7141.*Asset tag LAB-013/ });
  await choice.waitFor();
  expect(await choice.locator('.number b').allTextContents()).toEqual(['SW-7141', 'LAB-013']);
  expect(await page.locator('.matches .take-or-stow').count()).toBe(0);
  if (path === '/move') {
    await choice.tap();
    await page.getByRole('textbox', { name: 'Code or name of the new place' }).waitFor();
  }
});

it('offers Take and Stow in Scan, where the row opens the thing', async () => {
  await page.goto('/scan');
  await page.locator('.picker input[type=text]').first().fill('network');
  await take().tap();
  await stow().tap();
  await row(cable).locator('.row').tap();
  await page.waitForURL(`**/${cable.code}`);
  expect((await app.running.detail(cable.code)).history.map(({ type }) => type)).toEqual(['added']);
});

it('opens a unique complete displayed tag in Scan but asks about a partial or ambiguous one', async () => {
  await page.setViewportSize(closed);
  const find = async (text: string) => {
    await page.goto('/scan');
    await page.getByLabel('Code, name or serial').fill(text);
    await page.getByRole('button', { name: 'Find', exact: true }).click();
    await page.locator('.matches .asked, .title-line').first().waitFor();
  };
  const tag = tagOf(cable);
  await find(tag.slice(0, -1));
  await row(cable).waitFor();
  await find(tag);
  expect(new URL(page.url()).pathname).toBe(`/${cable.code}`);
  const other = await app.running.add({ name: 'Spare', barcode: tag });
  await find(tag);
  await page.locator('.rows-search .row-title', { hasText: tag }).waitFor();
  await row(other).waitFor();
  const hidden = await app.running.add({ name: 'Empty crate', type: 'bin', hideWhenEmpty: true });
  await find(tagOf(hidden));
  expect(new URL(page.url()).pathname).toBe(`/${hidden.code}`);
});

async function nestedRacks() {
  const room = await app.running.add({ type: 'location', name: 'Basement' });
  const top = async (parent: string, name: string, tiers: number) => {
    const rack = await app.running.send('POST', '/api/shelves', { parent, name, tiers });
    return (await rack.json() as Thing[])[1]!;
  };
  const outer = await top(room.id, 'Metal rack 1', 4);
  const inner = await top(outer.id, 'Tower', 10);
  const kites = await app.running.add({ type: 'bin', name: 'Kites', parent: inner.id });
  return { outer, inner, kites };
}

it.each([closed, open])('leaves both rack names readable with their levels at $width px', async (size) => {
  const { kites } = await nestedRacks();
  await page.setViewportSize(size);
  await page.goto('/?q=kites');
  const path = row(kites).locator('.search-path');
  await path.waitFor();
  await page.evaluate('document.fonts.ready');
  const clipped = await path.locator('.words').evaluateAll((words) =>
    words.filter((word) => word.scrollWidth > word.clientWidth + 1).map((word) => word.textContent));
  expect(clipped.filter((name) => name !== 'Basement')).toEqual([]);
  expect(await path.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

it('keeps rack names and the bin finder beside an open count', async () => {
  const { inner, outer } = await nestedRacks();
  await app.running.add({ name: 'String', parent: outer.id });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/count/${inner.code}`);
  const queue = page.locator('.rows-counted');
  const next = queue.locator(`a[href="/count/${outer.code}"]`);
  await next.waitFor();
  expect(await next.innerText()).toMatch(/Metal rack 1.*Level 4/s);
  await page.getByLabel('Code or name of another bin').fill(bin.code);
  await page.locator('.pane-list .picker').getByRole('button', { name: 'Find', exact: true }).click();
  await page.waitForURL(`**/count/${bin.code}`);
  await page.getByRole('checkbox', { name: /Network cable/ }).waitFor();
  await page.locator('.pane-list .picker').focus();
  await typeLikeScanner(page, `${cable.code}\n`);
  await page.getByRole('button', { name: 'Compare (1 ticked)' }).waitFor();
  expect(await page.getByLabel('Code or name of another bin').inputValue()).toBe('');
});

it('keeps the shelf or bin beside its level or slot on the last visible line of a phone result', async () => {
  const house = await app.running.add({ type: 'location', name: 'House' });
  const room = await app.running.add({ type: 'location', name: 'Basement', parent: house.id });
  const rack = await app.running.send('POST', '/api/shelves', { parent: room.id, name: 'Steel rack 1', tiers: 4 });
  const [, level] = await rack.json() as Thing[];
  const bin = await app.running.add({ type: 'bin', name: 'Optics', parent: level!.id, split: { axis: 'across', cuts: [3] } });
  const slot = (await app.running.detail(bin.code)).contents[0]!;
  const radio = await app.running.add({ name: 'Radio', parent: level!.id });
  const plug = await app.running.add({ name: 'Radio plug', parent: slot.id });
  await page.setViewportSize(closed);
  await page.goto('/?q=radio');
  await row(plug).waitFor();
  await page.evaluate('document.fonts.ready');
  for (const thing of [radio, plug]) {
    const visible = await row(thing).locator('.path').evaluate((path) => {
      const top = path.getBoundingClientRect().top;
      return [...path.querySelectorAll('li')].filter((node) => node.getBoundingClientRect().top >= top - 1)
        .map((node) => node.querySelector('.words')!.textContent);
    });
    expect(visible).toEqual(thing.path.slice(1).map((node) => node.name));
  }
});

it('shows the room, rack, level, color and drawer without suggesting where along the level to look', async () => {
  const room = await app.running.add({ type: 'location', name: 'Library' });
  const rack = await app.running.send('POST', '/api/shelves', { parent: room.id, name: 'West rack', tiers: 5, look: 'built-in' });
  const level = (await rack.json() as Thing[]).find(({ tier }) => tier === 2)!;
  const frame = await app.running.add({
    type: 'bin', name: 'Parts', binColor: 'yellow', parent: level.id,
    organizer: [{ columns: 3, height: 1 }, { columns: 2, height: 1 }],
  });
  const drawer = await app.running.add({ type: 'bin', name: 'Brass', parent: frame.id, drawer: 'B2' });
  const item = await app.running.add({ name: 'Plated washers', parent: drawer.id });
  for (const size of [closed, open, side, desk]) {
    await page.setViewportSize(size);
    await page.goto('/?q=washres');
    await page.getByText('Showing results for washers').waitFor();
    const path = row(item).locator('.search-path');
    expect((await path.innerText()).replace(/\s+/g, ' ')).toMatch(/Library.*West rack.*Level 2.*yellow.*Parts.*B2.*Brass/);
    expect(await path.locator('b.search-cell').innerText()).toBe('B2');
    expect(await path.locator('.place-marker').count()).toBe(0);
    const drawing = path.getByRole('img', { name: 'Level 2 of 5' });
    expect(await drawing.locator('path').count()).toBe(5);
    expect(await drawing.locator('rect[fill]').getAttribute('y')).toBe('20');
    expect(await path.evaluate((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  await row(item).locator('a.row').click();
  await page.waitForURL(`**/${item.code}?q=washres`);
  await page.goto('/?q=washres&scanned');
  await page.getByText(/^Nothing matches/).waitFor();
  await page.goto('/?q=network');
  await row(first).waitFor();
  expect(await row(first).locator('.shelf-marker').count()).toBe(0);
});

it('marks the same drawer for the drawer and its contents, but none for the organizer', async () => {
  const { add } = app.running;
  const room = await add({ type: 'location', name: 'Lab' });
  const frame = await add({
    type: 'bin', name: 'Signal organizer', binColor: 'black', parent: room.id,
    organizer: [8, 8, 8, 8, 2, 2].map((columns) => ({ columns, height: columns === 2 ? 2 : 1 })),
  });
  const drawer = await add({ type: 'bin', name: 'Signal leads', parent: frame.id, drawer: 'F1' });
  const item = await add({ name: 'Signal splitter', parent: drawer.id });
  for (const size of [closed, { width: 951, height: 669 }, desk]) {
    await page.setViewportSize(size);
    await page.goto('/?q=signal');
    await row(item).waitFor();
    const path = row(item).locator('.search-path');
    const lines = await path.locator('ol').allInnerTexts();
    expect(lines.map((s) => s.replace(/\s+/g, ' '))).toEqual(['Lab Signal organizer', 'F1 Signal leads']);
    expect(await path.locator('b.search-cell').innerText()).toBe('F1');
    for (const thing of [drawer, item]) {
      const route = row(thing).locator('.search-path');
      const drawing = route.getByRole('img', { name: 'Drawer F1' });
      expect(await route.locator('.icon').count()).toBe(0);
      expect(await drawing.locator('.drawer-row').evaluateAll((rows) => rows.map((r) => r.childElementCount)))
        .toEqual([8, 8, 8, 8, 2, 2]);
      expect(await drawing.locator('.drawer-mark').count()).toBe(1);
      const lit = drawing.locator('.drawer-row:last-child > .drawer-mark:first-child');
      expect(await lit.evaluate((el) => el.ownerDocument.defaultView.getComputedStyle(el).backgroundColor)).toBe('rgb(255, 210, 31)');
      expect((await lit.boundingBox())!.height).toBeGreaterThanOrEqual(4);
      expect(await route.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    const unlit = row(frame).locator('.search-path .drawer-sketch');
    expect(await unlit.count()).toBe(1);
    expect(await unlit.locator('.drawer-mark').count()).toBe(0);
  }
});

it('pairs case, compartment and slot addresses with their places and spaces an ordinary colored bin', async () => {
  const { add, detail } = app.running;
  const box = await add({ type: 'bin', name: 'Parts', toolbox: { slots: 4, cases: [null, { name: 'Meter kit' }] } });
  const [kit] = (await detail(box.code)).contents;
  const fuse = await add({ name: 'Meter fuse', parent: kit!.id, compartment: 'B4' });
  const split = await add({ type: 'bin', name: 'Leads', split: { axis: 'deep', cuts: [2] } });
  const [front] = (await detail(split.code)).contents;
  const probe = await add({ name: 'Meter probe', parent: front!.id });
  const tote = await add({ type: 'bin', name: 'Tools', binColor: 'blue' });
  const stand = await add({ name: 'Meter stand', parent: tote.id });
  await page.setViewportSize(closed);
  await page.goto('/?q=meter');
  await row(fuse).waitFor();
  expect(await row(kit!).locator('.toolbox-mark:nth-child(2)').count()).toBe(1);
  const path = row(fuse).locator('.search-path');
  expect(await path.locator('.search-cell').allInnerTexts()).toEqual(['Case 2:', 'B4']);
  expect(await path.locator('.cell-mark').evaluate((el) => [el.style.gridRowStart, el.style.gridColumnStart]))
    .toEqual(['2', '4']);
  expect(await row(probe).locator('.search-cell').innerText()).toBe('Front');
  expect(await row(probe).locator('.split-sketch rect[fill]').getAttribute('y')).toBe('16');
  expect(await row(stand).locator('.directions li').evaluate((el) => {
    const [icon, color, name] = [...el.children].map((child) => child.getBoundingClientRect());
    return icon!.right < color!.left && color!.right < name!.left;
  })).toBe(true);
});

it('shows close names in the Places and Types filters without guessing at part numbers', async () => {
  await app.running.add({ name: 'Sleeve', product: { name: 'Binder', vendor: 'Example', partNumbers: ['Spiral'] } });
  for (const size of [closed, desk]) {
    await page.setViewportSize(size);
    await page.goto('/places?filter=pacth');
    await page.getByText('Showing results for patch').waitFor();
    await page.goto('/types?filter=exmaple');
    await page.getByText('Showing results for example').waitFor();
    await page.getByLabel('Filter types').fill('spirl');
    await page.getByText('No matching types.').waitFor();
  }
});

it('saves taps together when the query changes and keeps the same retry after a lost answer', async () => {
  await page.goto('/?q=network');
  await page.route('**/pick', async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await take().tap();
  await take().tap();
  expect(await row(cable).innerText()).toContain('6 left');
  expect(new URL(page.url()).pathname).toBe('/');
  const search = page.getByRole('searchbox');
  await search.fill('switch');
  await row(first).waitFor();
  await search.fill('network');
  await row(cable).getByRole('alert').waitFor();
  await row(cable).getByRole('button', { name: /Try again: Take 2/ }).tap();
  await take().waitFor();
  expect(await row(cable).innerText()).toContain('6 left');
  const { history, thing } = await app.running.detail(cable.code);
  expect(thing.quantity).toBe(6);
  expect(history.map(({ type }) => type)).toEqual(['picked', 'added']);
});

it('only changes counted stock that is still here, and only from search', async () => {
  const empty = await app.running.add({ name: 'Network ties', type: 'consumable', quantity: 0 });
  const gone = await app.running.add({ name: 'Network labels', type: 'consumable', quantity: 8 });
  await app.running.act(gone.code, 'liquidate', { state: 'thrown_out' });
  await app.running.add({ name: 'Network tape', type: 'consumable', level: 'low' });
  await page.goto('/?q=network');
  await row(gone).waitFor();
  expect(await page.locator('.take-or-stow').count()).toBe(2);
  expect(await row(empty).getByRole('button', { name: /^Take one/ }).isDisabled()).toBe(true);
  await row(empty).getByRole('button', { name: /^Stow one/ }).tap();
  expect(await row(empty).innerText()).toContain('1 left');
  await page.goto('/list/low');
  await page.getByText('Network tape').waitFor();
  expect(await page.locator('.take-or-stow').count()).toBe(0);
});

it.each([closed, open, side, desk])('keeps long names clear of the numbers and taps at $width px', async (size) => {
  const long = 'Network switch '.repeat(12);
  const unit = await app.running.add({ name: long, serialNumber: 'SW24-B7141', assetTag: 'LAB-028', parent: bin.id });
  const spool = await app.running.add({ name: long, type: 'consumable', quantity: 1250, parent: bin.id });
  await page.setViewportSize(size);
  await page.goto('/?q=network');
  await row(spool).waitFor();
  await page.evaluate('document.fonts.ready');
  for (const thing of [unit, spool]) {
    const bounds = (await row(thing).boundingBox())!;
    if (size.width > closed.width) expect(bounds.height).toBeLessThanOrEqual(48);
    const details = await row(thing).locator('.number, .take-or-stow button').all();
    expect(details).toHaveLength(2);
    for (const part of details) {
      const { x, width, height } = (await part.boundingBox())!;
      expect(x + width).toBeLessThanOrEqual(Math.min(bounds.x + bounds.width, size.width) + 1);
      expect(await part.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      if (thing === spool) expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
    }
  }
  if (size.width < side.width) return;
  await row(cable).locator('a.row').tap();
  await page.locator('.title-line').waitFor();
  await take().tap();
  expect(await page.locator('.title-line').innerText()).toContain('7 left');
  expect(await row(unit).locator('.number b').allTextContents()).toEqual(['SW24-B7141', 'LAB-028']);
});
