import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Browser, Locator, Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { prepareZXingModule } from 'zxing-wasm/writer';
import { CLEAR } from '../bench/scene.js';
import type { Order, OrderInput } from '../src/shared/orders.js';
import type { Thing } from '../src/shared/types.js';
import { openChromium } from './browser-app.js';
import { fakeCamera, openScanner, serveScanApp } from './scan-browser-fixture.js';
import { shown, tagOf } from './helpers.js';
import { photoOf } from './photo.js';

/** The page sizes of a folding phone in Safari, with its bars showing. */
const CLOSED = { width: 382, height: 580 };
const CLOSED_ON_ITS_SIDE = { width: 594, height: 368 };
const OPEN = { width: 669, height: 867 };
const OPEN_ON_ITS_SIDE = { width: 951, height: 585 };
const EVERY_POSE = [OPEN_ON_ITS_SIDE, CLOSED, OPEN, CLOSED_ON_ITS_SIDE, OPEN_ON_ITS_SIDE, CLOSED_ON_ITS_SIDE, CLOSED];

const site = inject('site');
let browser: Browser;
let app: Awaited<ReturnType<typeof serveScanApp>>;
let page: Page;
let items: Thing[];
let problems: string[];

vi.setConfig({ testTimeout: 40_000, hookTimeout: 60_000 });

beforeAll(async () => {
  const wasm = readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/writer/zxing_writer.wasm'));
  prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(wasm).buffer } });
  browser = await openChromium([fakeCamera, '--use-fake-ui-for-media-stream']);
});
beforeEach(async () => {
  app = await serveScanApp(site);
  problems = [];
  items = [];
  for (let number = 1; number <= 24; number++) {
    items.push(await app.running.add({ type: 'consumable', name: `Jar ${number}`, level: 'low', parent: app.bin.id }));
  }
});
afterEach(async () => {
  await page?.close();
  await app?.close();
  expect(problems).toEqual([]);
});

async function open(path: string, size = CLOSED) {
  page = await browser.newPage({ baseURL: app.address, viewport: size });
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto(path);
}
const box = async (part: Locator) => (await part.boundingBox())!;
const field = (label: string) => page.getByLabel(label, { exact: true });
const button = (name: string | RegExp) => page.getByRole('button', { name });

/** Until the new layout is drawn and the scroll position is corrected. */
const settled = () => page.evaluate('new Promise((done) => setTimeout(done, 100))');

/** Goes through every pose, and checks in each that the page is still the one from before. */
async function fold(check: () => Promise<void>) {
  await page.locator('main').evaluate((main) => Object.assign(main, { isTheSame: true }));
  for (const size of EVERY_POSE) {
    await page.setViewportSize(size);
    await settled();
    expect(await page.locator('main').evaluate((main) => 'isTheSame' in main)).toBe(true);
    expect(await page.locator('html').evaluate((html) => html.scrollWidth - html.clientWidth)).toBe(0);
    await check();
  }
}

describe('each pose', () => {
  it('puts the tabs at the side when there is little height or much width', async () => {
    await open('/');
    const tabs = page.getByRole('navigation', { name: 'Main' });
    const shape = async () => {
      const { x, y, width, height } = await box(tabs);
      return { x, bottom: y + height, isUpright: height > width, width };
    };
    expect(await shape()).toMatchObject({ x: 0, bottom: CLOSED.height, isUpright: false });
    await page.setViewportSize(OPEN);
    expect(await shape()).toMatchObject({ x: 0, bottom: OPEN.height, isUpright: false });
    for (const size of [CLOSED_ON_ITS_SIDE, OPEN_ON_ITS_SIDE]) {
      await page.setViewportSize(size);
      expect(await shape()).toMatchObject({ x: 0, bottom: size.height, isUpright: true });
      expect((await shape()).width).toBeLessThan(80);
      for (const tab of await tabs.locator('a, button').all()) {
        const { y, height } = await box(tab);
        expect([height >= 44, y + height <= size.height]).toEqual([true, true]);
      }
    }
  });

  it('shows recent activity and what to count next on the home page when it is open', async () => {
    await open('/');
    await page.getByText(`Count ${shown(app.shelf)} next`).waitFor();
    expect(await page.getByRole('heading', { name: 'Recent activity' }).count()).toBe(0);
    for (const size of [OPEN, OPEN_ON_ITS_SIDE]) {
      await page.setViewportSize(size);
      await page.getByRole('heading', { name: 'Recent activity' }).waitFor();
      await page.getByRole('heading', { name: 'Count next' }).waitFor();
      await page.locator('.home .history').getByText('Jar 24').waitFor();
    }
  });

  it.each([
    ['the places', '/places', '.tree .branch', '.row-meta'],
    ['the history', '/history', '.history li', 'time'],
    ['a list', '/list/low', '.rows > li', '.path'],
    ['the search results', '/?q=Jar', '.rows > li', '.path'],
    ['what to count next', '/count', 'section .rows > li', '.path'],
  ])('shows %s in one column, with one line for each entry when it is open', async (_, path, entry, column) => {
    let parent = (await app.running.add({ type: 'location', name: 'A room with a name that is much too long for one line of any phone' })).id;
    for (const name of ['Rack', 'Drawer', 'Case', 'Pouch with a name that is much too long for one line, even at the top level']) {
      parent = (await app.running.add({ type: 'bin', name, parent })).id;
      await app.running.add({ type: 'consumable', name: `Jar from the ${name}`, level: 'low', parent });
    }
    await open(path);
    await page.locator(entry).nth(3).waitFor();
    const folded = page.locator('.fold[aria-expanded=false]');
    while ((await folded.count()) > 0) await folded.first().click();
    const boxes = (selector: string) =>
      page.locator(selector).evaluateAll((parts) => parts.map((part) => {
        const { left, top, bottom, height } = part.getBoundingClientRect();
        return { left, top, bottom, height };
      }));
    await fold(async () => {
      const entries = await boxes(entry);
      expect(entries.slice(1).filter(({ top }, index) => top < entries[index]!.bottom - 1)).toEqual([]);
      if (page.viewportSize()!.width < OPEN.width) return;
      expect(entries.filter(({ height }) => height < 44 || height > 48)).toEqual([]);
      expect(new Set((await boxes(`${entry} ${column}`)).map(({ left }) => Math.round(left))).size).toBe(1);
    });
  });

  it('opens an entry of the history with a tap anywhere on its line when it is open', async () => {
    for (const size of [OPEN, OPEN_ON_ITS_SIDE]) {
      await open('/history', size);
      const { x, y } = await box(page.locator('.history time').first());
      await page.mouse.click(x + 5, y + 5);
      await expect.poll(() => page.url()).toBe(`${app.address}/${items.at(-1)!.code}?list=history`);
      await page.close();
    }
  });

  it('puts the mark of the chosen row next to its text in every list, and not on it', async () => {
    const [jar] = items as [Thing];
    const lists = [`/${jar.code}?list=history`, `/${jar.code}?list=low`, `/${app.bin.code}`, `/count/${app.bin.code}`];
    for (const path of lists) {
      await open(path, OPEN_ON_ITS_SIDE);
      await page.locator('.pane [aria-current]').first().waitFor();
      const space = await page.evaluate<number>(`(() => {
        const chosen = document.querySelector('.pane [aria-current]').closest('li');
        const marked = [chosen, ...chosen.querySelectorAll('*')].find((each) => getComputedStyle(each).boxShadow.includes('inset'));
        const parts = [...marked.querySelectorAll('.icon, a, b, span, small')].map((part) => part.getBoundingClientRect().left);
        return Math.min(...parts) - marked.getBoundingClientRect().left;
      })()`);
      expect([path, space >= 8]).toEqual([path, true]);
      await page.close();
    }
  });

  it('covers nothing on the home page of an installed app, where the controls of the phone are on one side', async () => {
    await open('/', { width: 678, height: 466 });
    for (const side of ['left', 'right']) {
      await page.evaluate(`document.documentElement.style = '--inset-${side}: 84px'`);
      await page.locator('.action').last().click({ trial: true });
      const [from, to] = side === 'left' ? [84 + 72, 678] : [72, 678 - 84];
      await expect.poll(async () => {
        const [add, tabs] = [await box(page.locator('.action').last()), await box(page.getByRole('navigation', { name: 'Main' }))];
        return [tabs.width, add.x > from, add.x + add.width <= to];
      }).toEqual([from, true, true]);
      expect(await page.locator('.home-parts > div').evaluate((part) => part.scrollWidth > part.clientWidth)).toBe(false);
    }
  });

  it('shows the list next to what was opened from it, also when it was opened on the closed phone', async () => {
    const jar = items[3]!;
    await open('/list/low');
    await page.getByRole('link', { name: jar.name, exact: false }).filter({ hasText: tagOf(jar) }).click();
    await page.getByRole('heading', { name: jar.name }).waitFor();
    expect(await page.locator('.pane').count()).toBe(0);

    await page.setViewportSize(OPEN_ON_ITS_SIDE);
    const list = page.getByRole('region', { name: 'Running low or out' });
    await list.getByText(tagOf(jar)).waitFor();
    const [left, right] = [await box(list), await box(page.locator('main'))];
    expect([Math.round(left.x + left.width), Math.round(right.x)]).toEqual([476, 476]);
    expect(await list.locator('[aria-current]').innerText()).toContain(tagOf(jar));

    await list.getByText(tagOf(items[4]!)).click();
    await page.getByRole('heading', { name: items[4]!.name }).waitFor();
    await button('Close').click();
    await page.waitForURL('**/list/low');
  });

  it('shows the tree next to a place, and its contents next to a thing in it', async () => {
    await open(`/${app.bin.code}`, OPEN_ON_ITS_SIDE);
    const tree = page.getByRole('navigation', { name: 'Places' });
    await tree.locator('[aria-current]').filter({ hasText: 'Tote' }).waitFor();
    await page.locator('main').getByText(tagOf(items[0]!)).click();
    await page.getByRole('heading', { name: items[0]!.name, exact: true }).waitFor();
    await page.getByRole('region', { name: 'Tote' }).getByText(tagOf(items[1]!)).waitFor();
    expect(await tree.count()).toBe(0);
  });
});

describe('adding something from the tabs', () => {
  const tab = (name: string) => page.locator('.tabs').getByRole('link', { name, exact: true });
  const isContinued = () => page.getByText('You filled this in before').count();

  it('starts in the place that is open, which can be changed', async () => {
    await open(`/${app.bin.code}`);
    await page.getByRole('heading', { name: app.bin.name, exact: true }).waitFor();
    await tab('Add').click();
    await page.waitForURL(`**/new?in=${app.bin.code}`);
    await page.locator('main .path').getByText(app.bin.name).waitFor();
    await button('Change').click();
    await page.getByRole('list', { name: 'Places' }).getByText(tagOf(app.shelf)).first().click();
    await field('Name').fill('Bulb');
    await button('Add').click();
    await page.getByRole('heading', { name: 'Bulb' }).waitFor();
    const [bulb] = await app.running.search('Bulb');
    expect(bulb!.parent).toBe(app.shelf.id);
  });

  it('keeps what was filled in when another tab is pressed, with the photo, until it is saved', async () => {
    await open('/new');
    await field('Name').fill('Half finished');
    const photo = await photoOf({ width: 600, height: 400, seed: 3, placed: [], conditions: CLEAR });
    await page.locator('.label-photos input[type=file]').setInputFiles(photo);
    await field('Keep this photo').check();
    await tab('Add').click();
    expect([await field('Name').inputValue(), await isContinued()]).toEqual(['Half finished', 0]);

    for (const [other, add] of [['Places', () => tab('Add').click()], ['Scan', () => page.goBack()]] as const) {
      await tab(other).click();
      await page.getByRole('heading', { name: other }).waitFor();
      await add();
      await field('Keep this photo').waitFor();
      expect([await field('Name').inputValue(), await field('Keep this photo').isChecked(), await isContinued()]).toEqual(['Half finished', true, 1]);
    }
    const preview = page.locator('.label-photos .ticks img');
    expect(await preview.evaluate((image: { naturalWidth: number }) => image.naturalWidth)).toBeGreaterThan(0);

    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('heading', { name: 'Half finished' }).waitFor();
    await tab('Add').click();
    await field('Name').waitFor();
    expect([await field('Name').inputValue(), await isContinued()]).toEqual(['', 0]);
  });

  it('goes on in another place, with a kind that fits there, and can start over', async () => {
    await open('/new?as=location');
    await field('Name').fill('Attic');
    await tab('Places').click();
    await page.locator('.tree').getByText(tagOf(app.bin)).click();
    await page.getByRole('heading', { name: app.bin.name, exact: true }).waitFor();
    await tab('Add').click();
    await field('Name').waitFor();
    expect([await field('Name').inputValue(), await page.getByRole('radio', { name: 'Asset' }).isChecked()]).toEqual(['Attic', true]);
    await page.locator('main .path').getByText(app.bin.name).waitFor();
    await button('Start over').click();
    await expect.poll(() => field('Name').inputValue()).toBe('');
    expect(await isContinued()).toBe(0);
  });

  /** Every question of the form that has buttons to choose from, with what is chosen. */
  const choices = () =>
    page.locator('.form .choice').evaluateAll((all) =>
      all.map((each) => [each.querySelector('legend')!.textContent, each.querySelector('label:has(:checked)')?.textContent]),
    );

  it('asks once whether something moves, right after what it is, and keeps the answer when that changes', async () => {
    await open('/new');
    const kind = (name: string) => page.getByRole('group', { name: 'What is it?' }).getByText(name, { exact: true }).click();
    const steps = [
      ['Bin', ['Does it move?', 'Portable']],
      ['Location', ['Does it move?', 'Stationary']],
      ['Shelf', ['Is it on wheels?', 'No']],
    ] as const;
    for (const [name, second] of steps) {
      await kind(name);
      expect((await choices()).slice(0, 2)).toEqual([['What is it?', name], second]);
    }
    await kind('Bin');
    await page.getByText('Stationary', { exact: true }).click();
    for (const other of ['Asset', 'Location', 'Bin']) await kind(other);
    expect(await choices()).toEqual([['What is it?', 'Bin'], ['Does it move?', 'Stationary']]);
    await page.getByText('Portable', { exact: true }).click();
    for (const other of ['Shelf', 'Location']) await kind(other);
    expect(await choices()).toEqual([['What is it?', 'Location'], ['Does it move?', 'Portable']]);
    await field('Name').fill('Van');
    await button('Add').click();
    await page.waitForURL(/\/loc-/);
    expect(await app.running.newest()).toMatchObject({ name: 'Van', type: 'location', portable: true });
  });

  it('opens addresses and drafts from when a stationary and a portable bin were two kinds', async () => {
    for (const [address, chosen] of [['stationary+bin', 'Stationary'], ['portable+bin', 'Portable'], ['bin', 'Portable']]) {
      await open(`/new?as=${address}`);
      await field('Name').waitFor();
      expect([address, await choices()]).toEqual([address, [['What is it?', 'Bin'], ['Does it move?', chosen]]]);
      await page.close();
    }
    await open('/places');
    const values = [['thing', { offer: 'stationary bin', name: 'Half finished' }], ['portable', false]];
    await page.evaluate(`sessionStorage.setItem('unfinished', ${JSON.stringify(JSON.stringify({ search: '', values }))})`);
    await page.goto('/new');
    await field('Name').waitFor();
    expect([await field('Name').inputValue(), await choices()]).toEqual(['Half finished', [['What is it?', 'Bin'], ['Does it move?', 'Stationary']]]);
    await button('Add').click();
    await page.waitForURL(/\/bin-/);
    expect(await app.running.newest()).toMatchObject({ name: 'Half finished', type: 'bin', portable: false });
  });

  it('has a box for a serial number that nobody can find out, which asks nothing and is no number anywhere', async () => {
    const box = () => page.getByRole('checkbox', { name: 'Unknown' });
    const serial = () => page.getByRole('textbox', { name: 'Serial number', exact: true });
    const shownSerial = async () => [await serial().inputValue(), await serial().getAttribute('placeholder'), await serial().isDisabled()];
    for (const name of ['Saw', 'Vise']) {
      await open(`/new?as=asset&in=${app.shelf.code}`);
      await field('Name').fill(name);
      await serial().fill('half a number');
      const { width, height } = await page.locator('.serial-unknown').evaluate((label) => label.getBoundingClientRect());
      expect([width >= 44, height >= 44]).toEqual([true, true]);
      await page.locator('.serial-unknown').click();
      expect(await shownSerial()).toEqual(['', 'Unknown', true]);
      await box().uncheck();
      expect(await shownSerial()).toEqual(['half a number', '', false]);
      await box().check();
      await button('Add').click();
      await page.waitForURL(/\/itm-/);
      await page.locator('.facts div', { hasText: 'Serial number' }).getByText('Unknown').waitFor();
      expect(await app.running.newest()).toMatchObject({ name, serialNumber: '', serialUnknown: true });
      if (name === 'Saw') await page.close();
    }

    const vise = await app.running.newest();
    await page.goto(`/count/${app.shelf.code}`);
    await page.locator('.ticks', { hasText: vise.code }).waitFor();
    expect([await page.locator('.ticks .number').count(), await page.locator('main').getByText('Unknown').count()]).toEqual([0, 0]);

    await page.goto(`/${vise.code}/edit`);
    expect([await box().isChecked(), ...(await shownSerial())]).toEqual([true, '', 'Unknown', true]);
    await box().uncheck();
    await serial().fill('SN-1');
    await button('Save').click();
    await page.locator('.facts').getByText('SN-1').waitFor();
    await page.goto(`/${vise.code}/edit`);
    const warning = page.getByText('Saving takes the number SN-1 out.');
    await box().check();
    await warning.waitFor();
    await box().uncheck();
    await warning.waitFor({ state: 'detached' });
    expect(await serial().inputValue()).toBe('SN-1');
    await box().check();
    await button('Save').click();
    await page.locator('.facts div', { hasText: 'Serial number' }).getByText('Unknown').waitFor();
    expect(await app.running.thing(vise.code)).toMatchObject({ serialNumber: '', serialUnknown: true });
  });

  it('keeps nothing when nothing was filled in', async () => {
    await open('/new');
    await field('Name').waitFor();
    await tab('Places').click();
    await tab('Add').click();
    await field('Name').waitFor();
    expect(await isContinued()).toBe(0);
  });
});

describe('the menu with the other pages', () => {
  const more = () => page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'More' });
  const menu = () => page.locator('.more-pages');
  const isMarked = async () => (await more().getAttribute('aria-current')) === 'true';

  it('keeps the page still when wheeling outside More until it closes', async () => {
    await open('/history');
    await page.locator('.history li').first().waitFor();
    await more().click();
    await menu().waitFor();
    await page.mouse.move(24, 32);
    await page.mouse.wheel(0, 240);
    await settled();
    expect(await page.evaluate('scrollY')).toBe(0);
    await page.keyboard.press('Escape');
    await menu().waitFor({ state: 'detached' });
    await page.mouse.wheel(0, 240);
    await expect.poll(() => page.evaluate('scrollY')).toBeGreaterThan(0);
  });

  it.each([
    ['closed', CLOSED, false],
    ['closed on its side', CLOSED_ON_ITS_SIDE, true],
    ['open', OPEN, false],
    ['open on its side', OPEN_ON_ITS_SIDE, true],
    ['on its side with even less height', { width: 844, height: 340 }, false],
  ])('shows every page without a tab, and all of them on the screen, when the phone is %s', async (_, size, hasCount) => {
    await open('/scan', size);
    await more().click();
    const pages = await menu().getByRole('link').all();
    const others = ['Orders', 'Pick lists', 'Lent out', 'Types', 'Attributes', 'Lot dates', 'Print labels', 'Label printer', 'Barcode scripts', 'History', 'Account', 'Admin'];
    expect(await page.locator('.tabs > a, .more > button').allInnerTexts()).toEqual(
      ['Find', 'Places', 'Scan', 'Add', 'Move', ...(hasCount ? ['Count'] : []), 'More'],
    );
    expect(await menu().getByRole('link').allInnerTexts()).toEqual(['Stow', ...(hasCount ? [] : ['Count']), ...others]);
    for (const each of pages) {
      const { x, y, width, height } = await box(each);
      expect([x >= 0, y >= 0, x + width <= size.width, y + height <= size.height, height >= 44]).toEqual(Array(5).fill(true));
    }
    expect(await isMarked()).toBe(false);
    await menu().getByRole('link', { name: 'Orders' }).click();
    await page.waitForURL('**/orders');
    await menu().waitFor({ state: 'detached' });
    expect(await isMarked()).toBe(true);
  });

  it('closes with a tap outside, which does nothing else, and when the page that is open is chosen', async () => {
    await open('/list/low');
    await page.locator('.row').first().waitFor();
    await more().click();
    await page.mouse.click(60, 120);
    await menu().waitFor({ state: 'detached' });
    expect(new URL(page.url()).pathname).toBe('/list/low');
    await page.goto('/history');
    await more().click();
    await menu().getByRole('link', { name: 'History' }).click();
    await menu().waitFor({ state: 'detached' });
    expect(await isMarked()).toBe(true);
  });

  it('works with the keyboard', async () => {
    await open('/scan');
    await more().focus();
    await page.keyboard.press('Enter');
    await menu().waitFor();
    await page.keyboard.press('Escape');
    await menu().waitFor({ state: 'detached' });
    expect(await page.evaluate('document.activeElement.textContent')).toBe('More');
    await page.keyboard.press('Space');
    for (const _ of ['Stow', 'Count', 'Orders']) await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.waitForURL('**/orders');
  });

  it.each([['closed', CLOSED], ['closed on its side', CLOSED_ON_ITS_SIDE]])(
    'moves with the arrow keys and the first letter when the phone is %s', async (_, size) => {
      await open('/history', size);
      const press = async (...keys: string[]) => {
        for (const key of keys) await page.keyboard.press(key);
        return page.evaluate('document.activeElement.textContent.trim()');
      };
      const top = await page.evaluate('scrollY');
      await more().focus();
      await press('Enter');
      await menu().waitFor();
      expect(await press('ArrowDown')).toBe('Stow');
      const first = await box(page.locator(':focus'));
      expect(await press('ArrowRight')).not.toBe('Stow');
      const right = await box(page.locator(':focus'));
      expect([right.y, right.x > first.x]).toEqual([first.y, true]);
      expect(await press('ArrowLeft')).toBe('Stow');
      expect(await press('ArrowDown')).toBe('Orders');
      const below = await box(page.locator(':focus'));
      expect([below.x, below.y > first.y]).toEqual([first.x, true]);
      expect(await press('ArrowUp', 'ArrowUp')).toBe('Admin');
      expect(await press('l', 'l', 'l')).toBe('Label printer');
      expect(await page.evaluate('scrollY')).toBe(top);
      await press('Escape');
      await menu().waitFor({ state: 'detached' });
      expect(await press()).toBe('More');
    });

  it('stays open and on the screen when the phone is folded, and so does the page behind it', async () => {
    await open('/new');
    await field('Name').fill('Half finished');
    await more().click();
    await fold(async () => {
      const { x, y, width, height } = await box(menu());
      const { width: right, height: bottom } = page.viewportSize()!;
      expect([x >= 0, y >= 0, x + width <= right, y + height <= bottom]).toEqual([true, true, true, true]);
      expect(await field('Name').inputValue()).toBe('Half finished');
    });
  });
});

it('keeps the live camera, count buttons and stow form beside the installed tabs', async () => {
  page = await browser.newPage({ baseURL: app.address, viewport: { width: 466, height: 678 } });
  await page.addInitScript('Object.defineProperty(navigator, "standalone", { value: true })');
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { right: 84, bottom: 34 } });
  await page.goto('/scan');
  await button('Open camera').click();
  await page.locator('video').waitFor();
  const video = await box(page.locator('video'));
  expect(video.x + video.width).toBeLessThan(382);
  expect(video.y + video.height).toBeLessThan(644);
  await page.goto(`/count/${app.bin.code}`);
  const compare = await box(button(/^Compare/));
  expect(compare.y + compare.height).toBeGreaterThan(580);
  expect(compare.y + compare.height).toBeLessThanOrEqual(644);
  const camera = await box(page.locator('.count-camera'));
  expect(camera.x + camera.width).toBeLessThan(382);
  await page.setViewportSize({ width: 678, height: 466 });
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { left: 84, bottom: 34 } });
  await page.goto(`/stow/${app.bin.code}`);
  expect((await box(field('What are you putting in?'))).x).toBeGreaterThan(84);
  await button('New item').click();
  const dialog = page.getByRole('dialog', { name: 'New item' });
  expect((await box(dialog)).x).toBeGreaterThan(84);
});

it.each([
  ['closed', CLOSED],
  ['closed on its side', CLOSED_ON_ITS_SIDE],
  ['open', OPEN],
  ['open on its side', OPEN_ON_ITS_SIDE],
  ['closed, without the bars of the browser', { width: 466, height: 678 }],
])('shows the camera and the code field as soon as the camera is opened, when the phone is %s', async (_, size) => {
  await open(`/count/${app.bin.code}`, size);
  await button('Open camera').click();
  await page.locator('video').waitFor();
  const below = [page.getByRole('navigation', { name: 'Main' }), button(/^Compare/)];
  await expect
    .poll(async () => {
      const panel = await box(page.locator('.scan-panel'));
      const ends = [size.height];
      for (const part of below) {
        const { x, y, width } = await box(part);
        const isBeside = x >= panel.x + panel.width || x + width <= panel.x;
        if (!isBeside) ends.push(y);
      }
      return panel.y >= 0 && panel.y + panel.height <= Math.min(...ends);
    }, { timeout: 6000 })
    .toBe(true);
});

it.each([
  ['closed', CLOSED],
  ['open on its side', OPEN_ON_ITS_SIDE],
])('opens what was moved with a tap on its name, when the phone is %s', async (_, size) => {
  const [jar] = items as [Thing];
  const garage = await app.running.add({ type: 'location', name: 'Garage' });
  for (const thing of [app.bin, jar]) {
    await open(`/move?from=${thing.code}`, size);
    await field('Code or name of the new place').fill(garage.code);
    await page.keyboard.press('Enter');
    const name = page.locator('.notice').filter({ hasText: 'is now here:' }).getByRole('link', { name: shown(thing) });
    await name.waitFor();
    const { tall, lines } = await page.evaluate<{ tall: number; lines: string[] }>(`(() => {
      const link = document.querySelector('.notice .name-link');
      const { left, top, bottom } = link.getBoundingClientRect();
      let tall = 0;
      for (let y = top - 9; y < bottom + 9; y++) if (link.contains(document.elementFromPoint(left + 9, y))) tall++;
      const lines = ['.words', '.name-tag'].map((part) => getComputedStyle(link.querySelector(part)).textDecorationLine);
      return { tall, lines };
    })()`);
    expect([thing.name, tall >= 44, lines]).toEqual([thing.name, true, ['underline', 'none']]);
    await name.click();
    await page.waitForURL(`**/${thing.code}`);
    await page.close();
  }
});

it('shows where a thing went without scrolling, also with larger letters and after a long list', async () => {
  for (let number = 1; number <= 12; number++) await app.running.add({ type: 'location', name: `Room ${number}`, parent: app.shelf.id });
  await open(`/move?from=${app.bin.code}`);
  await page.evaluate("document.documentElement.style.fontSize = '26px'");
  await field('Code or name of the new place').fill('room');
  await button(/^Show/).click();
  await page.locator('.matches .row').last().click();
  const result = page.locator('.notice').filter({ hasText: 'is now here:' });
  await result.waitFor();
  const tabs = await box(page.getByRole('navigation', { name: 'Main' }));
  await expect.poll(async () => {
    const { y, height } = await box(result);
    return y >= 0 && y + height <= tabs.y;
  }).toBe(true);
});

describe('opening, closing and turning the phone', () => {
  it('keeps a half-filled form and its photo', async () => {
    await open('/new');
    const name = field('Name');
    await name.fill('Half finished');
    await field('Serial number').fill('SN-1');
    const photo = await photoOf({ width: 600, height: 400, seed: 3, placed: [], conditions: CLEAR });
    await page.locator('.label-photos input[type=file]').setInputFiles(photo);
    await field('Keep this photo').waitFor();
    await name.focus();
    await fold(async () => {
      expect(await name.inputValue()).toBe('Half finished');
      expect(await field('Serial number').inputValue()).toBe('SN-1');
      expect(await field('Keep this photo').isChecked()).toBe(true);
      expect(await page.evaluate('document.activeElement.value')).toBe('Half finished');
    });
  });

  it('keeps the choice to print a label, and shows all of the label', async () => {
    await open('/new?as=portable+bin');
    await field('Name').fill('Half finished');
    await field('Print its label').check();
    const label = page.getByRole('img', { name: /^Label for/ });
    await label.waitFor();
    await fold(async () => {
      expect(await field('Print its label').isChecked()).toBe(true);
      await label.evaluate((picture) => picture.scrollIntoView({ block: 'center' }));
      const [picture, add] = [await box(label), await box(button('Add'))];
      expect(picture.y).toBeGreaterThanOrEqual(0);
      expect(picture.y + picture.height).toBeLessThanOrEqual(add.y);
      expect(picture.width / picture.height).toBeCloseTo(2, 1);
    });
  });

  it('keeps the dialog for printing a label, and shows all of it without scrolling', async () => {
    await open(`/${items[0]!.code}`);
    await button('Print').click();
    const dialog = page.getByRole('dialog', { name: 'Print the label' });
    await dialog.getByRole('img').waitFor();
    await dialog.getByText('No computer online.').waitFor();
    await field('Small 30 mm').check();
    await fold(async () => {
      expect(await field('Small 30 mm').isChecked()).toBe(true);
      expect(await dialog.evaluate((node) => node.scrollHeight - node.clientHeight)).toBe(0);
      const { y, height } = await box(dialog);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y + height).toBeLessThanOrEqual(page.viewportSize()!.height);
    });
  });

  it('keeps what is being added on the page for stowing', async () => {
    await open(`/stow/${app.bin.code}`);
    await button('New item').click();
    const dialog = page.getByRole('dialog', { name: 'New item' });
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Half finished');
    await fold(async () => {
      expect(await dialog.getByRole('textbox', { name: 'Name', exact: true }).inputValue()).toBe('Half finished');
      const [frame, add] = [await box(dialog), await box(dialog.getByRole('button', { name: 'Add', exact: true }))];
      const { width, height } = page.viewportSize()!;
      expect([frame.x >= 0, frame.x + frame.width <= width, frame.y >= 0]).toEqual([true, true, true]);
      expect(add.y + add.height).toBeLessThanOrEqual(height);
    });
  });

  it('keeps a count, what is typed in it, and the step it is at', async () => {
    await open(`/count/${app.bin.code}`);
    await page.getByRole('checkbox').nth(0).check();
    await page.getByRole('checkbox').nth(5).check();
    await field('Code or name of what is here').fill('Jar 2');
    await fold(async () => {
      expect(await page.getByRole('checkbox', { checked: true }).count()).toBe(2);
      expect(await field('Code or name of what is here').inputValue()).toBe('Jar 2');
      expect(await button('Compare (2 ticked)').isVisible()).toBe(true);
    });
    await button('Compare (2 ticked)').click();
    await fold(async () => {
      expect(await page.getByRole('heading', { name: 'Check the difference' }).isVisible()).toBe(true);
    });
    await button('Save count').click();
    await page.getByText('2 confirmed').waitFor();
  });

  it('tells things with the same name apart by their whole serial number and asset tag, while counting and after it', async () => {
    const shelf = await app.running.add({ type: 'bin', name: 'Radio shelf' });
    const serials = ['EX51000004711', `EXAMPLE-${'0'.repeat(60)}-4712`];
    const add = (more: object) => app.running.add({ name: 'Access point', parent: shelf.id, ...more });
    const [first, second, bare] = [await add({ serialNumber: serials[0], assetTag: 'HOME-0021' }), await add({ serialNumber: serials[1] }), await add({})];
    const numbersOf = async (list: string) =>
      Object.fromEntries(await Promise.all([first, second, bare].map(async ({ code }) =>
        [code, await page.locator(`${list} > li`, { hasText: code }).locator('.number').allInnerTexts()] as const)));
    const expected = { [first.code]: [`Serial ${serials[0]}`, 'Asset tag HOME-0021'], [second.code]: [`Serial ${serials[1]}`], [bare.code]: [] };
    await open(`/count/${shelf.code}`);
    await page.locator('.ticks').waitFor();
    await fold(async () => {
      expect(await numbersOf('.ticks')).toEqual(expected);
      const row = await box(page.locator('.ticks'));
      for (const number of await page.locator('.ticks .number').all()) {
        const { x, width } = await box(number);
        expect(x + width).toBeLessThanOrEqual(row.x + row.width);
      }
    });
    await button('Compare (0 ticked)').click();
    await page.getByRole('heading', { name: 'Not seen (3)' }).waitFor();
    await fold(async () => expect(await numbersOf('.changes')).toEqual(expected));
    await button('Save count').click();
    await page.getByRole('heading', { name: `${shown(shelf)} is counted` }).waitFor();
    expect(await numbersOf('.changes')).toEqual(expected);
  });

  it('scrolls the code field clear of the button below it when the part that shows is tapped', async () => {
    for (const size of [CLOSED, CLOSED_ON_ITS_SIDE, OPEN, OPEN_ON_ITS_SIDE]) {
      await open(`/count/${app.bin.code}`, size);
      const code = field('Code or name of what is here');
      const compare = page.locator('main .sticky');
      await code.waitFor();
      const by = (await box(code)).y + 20 - (await box(compare)).y;
      await page.evaluate(`scrollBy(0, ${by})`);
      const { x, y } = await box(code);
      expect(Math.abs(y + 20 - (await box(compare)).y)).toBeLessThan(1);
      await page.mouse.click(x + 20, y + 8);
      await expect.poll(async () => { const { y, height } = await box(code); return y + height - (await box(compare)).y; }).toBeLessThanOrEqual(0);
      expect(await code.evaluate((each) => each === each.ownerDocument.activeElement)).toBe(true);
      await page.close();
    }
  });

  it('keeps the queue of counts and the search in it', async () => {
    await open('/count');
    await field('Code or name of another bin').fill('To');
    await fold(async () => {
      expect(await field('Code or name of another bin').inputValue()).toBe('To');
    });
  });

  it('keeps what was received so far, and the number that is being typed', async () => {
    const order = await app.running
      .send('POST', '/api/orders', {
        seller: 'example-surplus',
        orderNumber: null,
        purchaseDate: null,
        paymentDate: null,
        billingAddress: null,
        shippingAddress: null,
        currency: 'EUR',
        taxMinor: null,
        shippingMinor: null,
        totalMinor: null,
        fees: [],
        lines: [{ description: 'Example card', quantity: 3, unitMinor: 100, lineMinor: null, productId: null }],
      } satisfies OrderInput)
      .then((response) => response.json() as Promise<Order>);
    await open(`/orders/${order.id}/receive/${order.lines[0]!.id}?in=${app.bin.code}`);
    await field('Serial number').fill('SN-1');
    await button('Receive').click();
    await page.getByText('Received just now (1)').waitFor();
    await field('Serial number').fill('SN-2 half');
    await field('Vendor').fill('Example');
    await fold(async () => {
      expect(await page.getByText('Received just now (1)').isVisible()).toBe(true);
      expect(await page.getByText('Number 2 of 3').isVisible()).toBe(true);
      expect(await field('Serial number').inputValue()).toBe('SN-2 half');
      expect(await field('Vendor').inputValue()).toBe('Example');
    });
  });

  it('keeps the camera running and on the screen', async () => {
    page = (await openScanner(browser, app.address, '/move')).page;
    await page.setViewportSize(CLOSED);
    await button('Open camera').click();
    const video = page.locator('video');
    await expect.poll(() => video.evaluate((each: { videoWidth: number }) => each.videoWidth)).toBeGreaterThan(0);
    await video.evaluate((each) => Object.assign(each, { isTheSame: true }));
    await fold(async () => {
      expect(await video.evaluate((each) => 'isTheSame' in each)).toBe(true);
      expect(await video.evaluate((each: { paused: boolean }) => each.paused)).toBe(false);
      const { width, height: screen } = page.viewportSize()!;
      const tabs = await box(page.getByRole('navigation', { name: 'Main' }));
      const { y, height } = await box(page.locator('.scan-panel'));
      expect([width, y >= 0, y + height <= (tabs.y > 0 ? tabs.y : screen)]).toEqual([width, true, true]);
      expect((await box(video)).height).toBeGreaterThan(200);
    });
    expect(await page.evaluate('camera.asked')).toBe(1);
    expect(await page.evaluate('camera.live()')).toBe(1);
  });

  it('keeps the same row at the top of a list', async () => {
    await open('/list/low');
    const row = page.locator('.row', { hasText: tagOf(items[17]!) });
    await row.waitFor();
    const { y: start } = await box(row);
    await page.evaluate(`scrollBy(0, ${start - 20})`);
    await settled();
    await fold(async () => {
      const { y } = await box(row);
      expect(y).toBeGreaterThan(10);
      expect(y).toBeLessThan(30);
    });
  });
});
