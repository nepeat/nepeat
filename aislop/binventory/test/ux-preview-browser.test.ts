import type { BrowserContext, Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let context: BrowserContext;
let page: Page;
let asked: string[];
let failed: string[];

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  context = await (await openChromium()).newContext({ baseURL: app.address, viewport: { width: 382, height: 580 }, reducedMotion: 'reduce' });
  page = await context.newPage();
  [asked, failed] = [[], []];
  page.on('request', (request) => {
    const { protocol, pathname } = new URL(request.url());
    if (protocol.startsWith('http') && !pathname.startsWith('/assets/')) asked.push(`${request.method()} ${pathname}`);
  });
  page.on('websocket', (socket) => asked.push(socket.url()));
  page.on('pageerror', (error) => failed.push(error.message));
});

afterEach(async () => {
  await context.close();
  await app.close();
});

const drawn = () => page.locator('main.ux-preview[aria-busy=false]').waitFor();
const ALLOWED = ['GET /admin/ux-preview', 'GET /api/admin/build', 'GET /api/print/font', 'POST /api/print/fold'];

const LONG = 90_000;
/** Presses all that can be pressed and one link of each block, and then the same in the dialogs that this opened. */
const PRESS = `(async () => {
  let pressed = 0;
  // Laying out so much again after each press would take most of the time.
  document.querySelector('main').style.display = 'none';
  for (const parts of ['.ux-block', 'body > dialog', 'body > dialog', 'body > dialog']) {
    for (const part of document.querySelectorAll(parts)) {
      const link = part.querySelector('a[href]');
      for (const each of [...part.querySelectorAll('button, summary, input:is([type=checkbox], [type=radio])'), ...(link ? [link] : [])]) {
        if (each.closest('[inert]') || !each.isConnected || each.disabled) continue;
        each.click();
        pressed++;
      }
      await new Promise((done) => setTimeout(done));
    }
  }
  return pressed;
})()`;

it('is one tap from the dashboard, jumps to a section and has both themes', async () => {
  await page.goto('/admin');
  await page.getByRole('link', { name: 'UX Preview' }).click();
  await drawn();
  expect(new URL(page.url()).pathname).toBe('/admin/ux-preview');
  expect(await page.evaluate<number>('Math.max(document.documentElement.scrollWidth, document.querySelector("main").scrollWidth)')).toBeLessThanOrEqual(382);
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Lists' }).click();
  await expect.poll(async () => (await page.getByRole('heading', { name: 'Lists', exact: true }).boundingBox())!.y).toBeLessThan(200);
  const ground = () => page.evaluate('getComputedStyle(document.body).backgroundColor');
  const light = await ground();
  await page.getByRole('button', { name: 'Dark', exact: true }).click();
  await expect.poll(ground).not.toBe(light);
  await page.getByRole('button', { name: 'Light', exact: true }).click();
  await expect.poll(ground).toBe(light);
  expect(failed).toEqual([]);
});

/** What people noticed as crooked or in the wrong color, as numbers. */
const MEASURE = `(() => {
  const all = (parts, inside = document) => [...inside.querySelectorAll(parts)];
  const block = (name) => all('.ux-block').find((each) => each.querySelector('h3').textContent === name);
  const box = (each) => each.getBoundingClientRect();
  const middle = (each) => box(each).top + box(each).height / 2;
  const color = (each) => getComputedStyle(each).borderTopColor;
  const uneven = all('.ux-block .notice').filter((each) => !each.closest('.moved') && !each.querySelector(':scope > .name-link')).filter((each) => {
    const content = document.createRange();
    content.selectNodeContents(each);
    const [around, within] = [box(each), box(content)];
    const gaps = [within.top - around.top, around.bottom - within.bottom, within.left - around.left];
    return Math.max(...gaps) - Math.min(...gaps) > 3;
  }).map((each) => each.textContent);
  const dated = all('li:has(> .date-hint)', block('Find a place'))[0];
  const other = all('li:not(:has(> .date-hint)) .row > .icon:last-child', block('Find a place'))[0];
  const [arrow, dates] = [dated.querySelector('.row > .icon:last-child'), dated.querySelector('.date-hint')].map(box);
  const [kind, date] = all('.lot-date .field', block('Lot')).map((field) => {
    const input = box(field.querySelector('input, select'));
    return [box(field.querySelector('span')).top, input.top, input.height].map(Math.round);
  });
  const [, zebras, add] = all('.section-head', block('Printers'))[0].children;
  const treeDates = document.querySelector('.pane-tree .date-hint');
  const words = document.createRange();
  if (treeDates) words.selectNodeContents(treeDates);
  const count = treeDates && document.createRange();
  count?.selectNodeContents(document.querySelector('.pane-tree .branch small'));
  const place = block('Found by a number').querySelector('.elevation');
  const isPhone = innerWidth < 640;
  const isCut = (each) => box(each).width === 0 || each.scrollWidth > each.clientWidth + 1;
  const found = all('li:has(.number, .date-badge)', block('Found by a number'));
  const [name, tag, where, number] = ['.row-title', '.row-title .name-tag', ':is(.path, .row-path)', '.number, .date-badge'].map((part) => found.map((each) => each.querySelector(part)));
  const nearest = where.map((each) => each.querySelector('li:last-child .words, .unseen + span .words'));
  const metas = all('.tree .row-meta', block('Places')).map((each) => {
    const [kind, inside, title] = [...each.children, each.previousElementSibling].map(box);
    return isPhone ? [kind.left - title.left, middle(each.children[0]) - middle(each.children[1])] : [kind.left, inside.right];
  });
  const alike = (values) => values.every((each) => Math.abs(each - values[0]) < 1.5);
  const levels = all('.pane-tree :is(.tree, .tree ul)').map((each) => all(':scope > li > .branch > a:first-of-type', each));
  const last = all('.ux-dialog .buttons:not(.job *)').map((each) => [...each.children]).filter((row) => row.some((each) => each.textContent === 'Cancel'));
  const isCentered = (each) => {
    const name = document.createRange();
    name.selectNode(each.lastChild);
    return [...name.getClientRects()].every((line) => Math.abs(line.left + line.width / 2 - box(each).left - box(each).width / 2) < 3);
  };
  return {
    uneven,
    corner: all('.ux-corner .corner-bad').map((each) => color(each) === color(document.querySelector('.notice-bad'))),
    rack: Math.abs(middle(place) - middle(place.nextElementSibling)) < 4 && box(place).right <= box(place.nextElementSibling).left,
    arrow: [arrow.width > 0, Math.abs(arrow.left - box(other).left) < 1, dates.right < arrow.left],
    lot: kind.join() === date.join(),
    heading: box(add).left - box(zebras).right < 24 && box(zebras).left > box(zebras.previousElementSibling).right + 8,
    names: all('.choice label:has(.rack-sketch) > span').every(isCentered),
    tree: !treeDates || [words.getClientRects().length, Math.round(box(words).right - box(count).right)].join() === '1,0',
    nearest: nearest.length > 3 && !nearest.some(isCut),
    first: isPhone || found.every((_, at) => [tag[at], where[at]].every((each) => Math.abs(middle(each) - middle(name[at])) < 3)),
    second: innerWidth > 1103 || found.every((_, at) => box(number[at]).top > Math.max(box(name[at]).bottom, box(where[at]).bottom) - 3),
    columns: [0, 1].every((at) => alike(metas.map((each) => each[at]))),
    levels: levels.every((links) => alike(links.map((each) => box(each.querySelector(':scope > span')).left))),
    grays: new Set(levels.flat().map((each) => each.querySelector('.icon:not([data-bin-color])')).filter(Boolean).map((each) => getComputedStyle(each).color)).size < 2,
    ends: last.length > 5 && last.every((row) => row[0].textContent === 'Cancel' && alike(row.map((each) => box(each).top)) && alike(row.map((each) => box(each).width))
      && Math.abs(box(row[0]).left - box(row[0].parentElement).left) < 1 && Math.abs(box(row.at(-1)).right - box(row[0].parentElement).right) < 1),
    sketch: [...new Set(all('.choice input:checked + span .rack-sketch').map((each) => getComputedStyle(each).colorScheme))],
  };
})()`;

it('keeps its lines, gaps and colors in every size and both themes', async () => {
  await page.goto('/admin/ux-preview');
  for (const [width, height] of [[382, 580], [669, 867], [951, 585], [1280, 800]] as const) {
    await page.setViewportSize({ width, height });
    await drawn();
    await page.locator('.ux-corner .corner-bad').nth(1).waitFor();
    expect({ width, ...await page.evaluate<object>(MEASURE) }).toEqual({
      width, uneven: [], corner: [true, true], rack: true, arrow: [true, true, true], lot: true, heading: true, names: true, tree: true,
      nearest: true, first: true, second: true, columns: true, levels: true, grays: true, ends: true, sketch: ['dark'],
    });
  }
  const sketch = () => page.evaluate<{ sketch: string[] }>(MEASURE).then((looks) => looks.sketch);
  await page.getByRole('button', { name: 'Dark', exact: true }).click();
  await expect.poll(sketch).toEqual(['light']);
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await sketch()).toEqual(['light']);
  await page.getByRole('button', { name: 'Light', exact: true }).click();
  await expect.poll(sketch).toEqual(['dark']);
  expect(failed).toEqual([]);
}, LONG);

it('reaches nothing real, whatever is pressed', async () => {
  await page.goto('/admin/ux-preview');
  await drawn();
  await page.evaluate('window.isSame = true');
  expect(await page.evaluate<number>(PRESS)).toBeGreaterThan(200);
  await page.waitForLoadState('networkidle');
  expect(await page.evaluate('window.isSame')).toBe(true);
  expect(new URL(page.url()).pathname).toBe('/admin/ux-preview');
  expect(context.pages()).toHaveLength(1);
  expect([...new Set(asked)].sort()).toEqual(ALLOWED);
  expect(failed).toEqual([]);
}, LONG);

const game = '/admin/ux-preview/game';

it('plays with a cat of its own, and feeds and saves nothing whatever is pressed', async () => {
  const { db } = app.running;
  const real = () => Promise.all([db.first('SELECT cat_points, cat_visit, gamification FROM users WHERE id = 1'), db.first('SELECT cat_name, cat_seat, cat_fed_until, cat_work FROM households WHERE id = 1')]);
  const before = await real();
  await page.goto('/admin/ux-preview');
  await drawn();
  await page.getByRole('link', { name: 'Game', exact: true }).click();
  await page.waitForURL('**' + game);
  await page.getByRole('button', { name: 'Save', exact: true }).waitFor();
  asked = [];
  await page.evaluate('window.isSame = true');
  expect(await page.evaluate<number>(PRESS)).toBeGreaterThan(40);
  await page.waitForLoadState('networkidle');
  expect(await page.evaluate('window.isSame')).toBe(true);
  expect(asked.filter((each) => each !== 'GET /api/admin/build')).toEqual([]);
  expect(await real()).toEqual(before);
  expect(failed).toEqual([]);
}, LONG);

it('sets off each moment of the cat on every tap, at any level', async () => {
  await page.goto(game);
  const bar = page.locator('.game-bar .cat-link');
  const says = (text: string) => expect.poll(() => bar.getAttribute('aria-label')).toBe(text);
  const press = (name: string) => page.getByRole('button', { name, exact: true }).click();
  const news = page.locator('.cat-news');
  await says('Emma, Content, level 4');
  await press('Mission done');
  await page.getByText('✓ Done').waitFor();
  expect(await page.locator('.tabs .emma.munch').count()).toBe(1);
  expect(await news.count()).toBe(0);
  await press('Next level');
  await expect.poll(() => news.innerText()).toMatch(/Level 5!$/);
  await press('Next level');
  await expect.poll(() => news.innerText()).toMatch(/Level 6!$/);
  await press('3 levels at once');
  await expect.poll(() => news.innerText()).toMatch(/Level 9!$/);
  await page.getByRole('spinbutton', { name: 'Level' }).fill('30');
  await page.keyboard.press('Tab');
  await page.locator('.game-level').getByText('Level 30', { exact: true }).waitFor();
  await page.getByRole('heading', { name: /^Level 30 · / }).waitFor();
  await page.getByRole('slider', { name: /^Food/ }).fill('3');
  await says('Emma, Famished!, level 30');
  await press('Asleep');
  await says('Emma, Asleep, level 30');
  await press('Crown, Peckish');
  await says('Emma, Peckish, level 30');
  await page.getByRole('switch', { name: 'Gamification' }).uncheck();
  await expect.poll(() => bar.count()).toBe(0);
  await press('Next level');
  expect(await page.locator('.cat-news, .game-bar .emma, .tabs .emma').count()).toBe(0);
  expect(failed).toEqual([]);
});

it('plays a sound that is asked for while the switch is off, and none of its own', async () => {
  await context.addInitScript(`window.notes = 0; const { start } = OscillatorNode.prototype;
    OscillatorNode.prototype.start = function (...when) { window.notes++; return start.apply(this, when); }`);
  await page.goto(game);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.locator('.emma.munch').first().waitFor({ state: 'attached' });
  expect(await page.evaluate('performance.getEntriesByType("resource").filter(({ name }) => name.includes("cat-sounds")).length')).toBe(0);
  let notes = 0;
  for (const name of ['Meow', 'Munch', 'Sulk', 'Win']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect.poll(() => page.evaluate<number>('window.notes')).toBeGreaterThan(notes);
    notes = await page.evaluate<number>('window.notes');
  }
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.locator('.emma.munch').first().waitFor({ state: 'attached' });
  expect(await page.evaluate('window.notes')).toBe(notes);
});

it('stands still with its switch and fits every size', async () => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(game);
  const still = page.getByRole('switch', { name: 'Reduce motion' });
  const moving = () => page.evaluate<number>('document.getAnimations().filter(({ effect }) => effect.target.closest(".emma")).length');
  await page.getByRole('button', { name: 'Next level' }).click();
  await expect.poll(moving).toBeGreaterThan(0);
  await still.check();
  await expect.poll(moving).toBe(0);
  await page.getByRole('button', { name: 'Next level' }).click();
  await page.locator('.emma.munch').first().waitFor({ state: 'attached' });
  expect(await moving()).toBe(0);
  for (const [width, height] of [[382, 580], [669, 867], [951, 585], [1280, 800]] as const) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate<number>('Math.max(document.documentElement.scrollWidth, document.querySelector("main").scrollWidth - document.querySelector("main").clientWidth + innerWidth)')).toBeLessThanOrEqual(width);
  }
});
