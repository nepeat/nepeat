import { missRailInsetOnce } from '@aislop/frontend/shots/browser';
import type { Page } from 'playwright-core';
import { expect, test } from 'vitest';
import { browserTests } from './browser.js';

const open = browserTests();

test('the home screen starts at the timeline and has a readable icon at each advertised size', async () => {
  const { page } = await open();
  const href = (rel: string) => page.locator(`link[rel="${rel}"]`).getAttribute('href');
  const manifest = '/auth/look/manifest.webmanifest';
  expect(await href('manifest')).toBe(manifest);
  const response = await page.request.get(new URL(manifest, page.url()).href);
  const app = await response.json();
  expect(app).toMatchObject({ id: '/', name: 'papers', short_name: 'papers', start_url: '/', scope: '/', display: 'standalone' });
  const svg = await href('icon');
  const png = await href('apple-touch-icon');
  expect(app.icons).toEqual(expect.arrayContaining([
    { src: svg, sizes: '192x192', type: 'image/svg+xml' },
    { src: png, sizes: '512x512', type: 'image/png' },
    { src: png, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ]));
  for (const { src, sizes } of app.icons) {
    const size = await page.evaluate(async (source: string) => {
      const icon = new Image();
      icon.src = source;
      await icon.decode();
      return `${icon.naturalWidth}x${icon.naturalHeight}`;
    }, src);
    expect(size).toBe(sizes);
  }
});

const closed = { width: 466, height: 678, right: 84 };
const left = { width: 678, height: 466, left: 84 };
const right = { width: 678, height: 466, right: 84 };
const landscape = { width: 951, height: 669, right: 84 };
const upright = { width: 669, height: 951, top: 82 };
type Pose = { width: number; height: number; left?: number; right?: number; top?: number };

async function phone(installed = true) {
  const home = await open(closed);
  const { page } = home;
  if (installed) {
    await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    await page.reload();
    await page.locator('.today').waitFor();
  }
  const session = page.context().browser()!.browserType().name() === 'chromium' ? await page.context().newCDPSession(page) : null;
  const setInsets = async ({ width, height, left = 0, right = 0, top = 0 }: Pose) => {
    await page.setViewportSize({ width, height });
    if (session) await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { left, right, top, bottom: 34 } });
    else await page.evaluate(insets => {
      for (const [key, value] of Object.entries(insets)) document.documentElement.style.setProperty(`--inset-${key}`, `${value}px`);
    }, { left, right, top, bottom: 34 });
  };
  const turn = async (pose: Pose) => {
    await setInsets(pose);
    const edge = pose.left ? 'left' : pose.right ? 'right' : 'top';
    await page.locator(`html[data-duo="${edge}"]`).waitFor({ state: 'attached' });
  };
  return { ...home, turn, setInsets };
}

const box = (page: Page, selector: string) => page.locator(selector).evaluate(el => el.getBoundingClientRect().toJSON());
const visible = (page: Page, height: number) => page.evaluate(height => {
  Object.defineProperty(visualViewport, 'height', { value: height, configurable: true });
  visualViewport!.dispatchEvent(new Event('resize'));
}, height);

test('keeps the side tabs when one resize misses the camera inset', async () => {
  const { page, turn } = await phone();
  await turn(closed);
  await page.locator('html[data-duo=right] .tabs').waitFor();
  await missRailInsetOnce(page);
  expect(await box(page, '.tabs')).toMatchObject({ x: closed.width - closed.right, width: closed.right - 14 });
});

test('the five targets stay beside the clock as the camera changes sides, even without a resize', async () => {
  const { page, turn } = await phone();
  for (const pose of [closed, left, right, landscape]) {
    await turn(pose);
    const { width, height } = pose;
    const start = pose === left ? 84 : 0;
    await expect.poll(async () => (await box(page, '.tabs')).x).toBe(start ? 14 : width - 84);
    await expect.poll(() => box(page, '.time')).toMatchObject({ x: start, width: width - 84 });
    const tabs = await page.locator('.tabs button').evaluateAll(nodes => nodes.map(node => {
      const r = node.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.top, end: r.bottom, size: Math.min(r.width, r.height),
        hit: node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) };
    }));
    expect(tabs).toHaveLength(5);
    let previous = pose === closed ? 170 : pose === landscape ? 106 : start ? 72 : 8;
    for (const tab of tabs) {
      expect(tab.x).toBe(start ? 49 : width - 49);
      expect(tab.y).toBeGreaterThanOrEqual(previous);
      expect(tab.size).toBeGreaterThanOrEqual(44);
      expect(tab.hit).toBe(true);
      previous = tab.end;
    }
    expect(previous).toBeLessThanOrEqual(height - (pose === right ? 72 : 34));
    const gap = await page.locator('.tabs [aria-current]').evaluate(el => {
      const style = getComputedStyle(el, '::before');
      return parseFloat(style.top) + parseFloat(style.bottom);
    });
    expect(gap).toBe(height === 466 ? 6 : 8);
    const before = await box(page, '.tabs');
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0);
    expect(await box(page, '.tabs')).toEqual(before);
  }
  await turn(upright);
  await expect.poll(async () => (await box(page, '.tabs')).width).toBe(669);
  expect((await box(page, '.tabs')).bottom).toBe(951);
});

test('the tabs stay clear of the camera on the closed phone on its side at every page zoom', async () => {
  const { page, turn } = await phone();
  for (const zoom of [0.8, 0.85, 0.9, 0.95]) {
    const width = Math.round(678 / zoom);
    const height = Math.round(466 / zoom);
    const island = 147 / zoom;
    for (const side of ['left', 'right'] as const) {
      await turn({ width, height, [side]: 84 });
      await expect.poll(async () => (await box(page, '.tabs')).x).toBe(side === 'left' ? 14 : width - 84);
      const tabs = await page.locator('.tabs button').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
      expect(tabs).toHaveLength(5);
      expect(tabs[0].top).toBeGreaterThanOrEqual(side === 'left' ? island : 8);
      expect(tabs[4].bottom).toBeLessThanOrEqual(height - (side === 'left' ? 8 : island));
      for (const tab of tabs) expect(tab.height).toBeGreaterThanOrEqual(44);
      expect(await page.locator('.tabs').evaluate(bar => bar.scrollHeight - bar.clientHeight)).toBe(0);
    }
  }
});

test.each([
  [{ ...landscape, right: 0, left: 84 }, 196.5, 536.5], [landscape, 196.5, 536.5], [{ ...landscape, height: 587 }, 155.5, 495.5],
  [left, 82, 422], [right, 31, 371], [closed, 233, 573],
] as [Pose, number, number][])('the tabs are where they were in the other poses (%o)', async (pose, top, bottom) => {
  const { page, turn } = await phone();
  await turn(pose);
  expect((await box(page, '.tabs')).x).toBe(pose.left ? 14 : pose.width - 84);
  expect((await box(page, '.tabs > button:first-child')).top).toBeCloseTo(top, 1);
  expect((await box(page, '.more-menu > button')).bottom).toBeCloseTo(bottom, 1);
});

test('pages, sticky actions, viewer, camera and Unsure stay within the remaining screen', async () => {
  const { page, setInsets: insets, visit, button, open } = await phone();
  const turn = async (pose: Pose) => {
    await insets(pose);
    if (process.env['BROWSER'] === 'webkit') await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  };
  await turn(closed);
  await expect.poll(async () => (await box(page, '.tabs')).x).toBe(382);
  await open('groceries');
  expect(await box(page, '.paper')).toMatchObject({ x: 0, width: 382 });
  await button('36 more').click();
  await page.locator('.bill').evaluate(el => el.scrollIntoView());
  expect((await box(page, '.more-lines')).bottom).toBeLessThanOrEqual(644);
  await page.locator('.leaves button').first().click();
  const poses: Pose[] = [closed, left, right, { width: 798, height: 548, left: 84 },
    { width: 848, height: 583, left: 84 }, { width: 583, height: 848, right: 84 }, landscape, upright];
  for (const pose of poses) {
    await turn(pose);
    const start = pose.left ?? 0;
    const end = pose.width - (pose.right ?? 0);
    await expect.poll(async () => {
      const rect = await box(page, 'dialog');
      if (pose !== landscape && pose !== upright) {
        const header = await box(page, '.viewer header');
        const scan = await box(page, '.viewer .leaf[aria-current]');
        return [scan.left === start, scan.right === end, rect.bottom === pose.height - 34 && rect.top === 0,
          header.left === start + 16 && header.right === end - 16];
      }
      return [rect.left >= start + 12, rect.right <= end - 12, rect.bottom <= pose.height - 46, rect.top >= (pose === upright ? 94 : 12)];
    }).toEqual([true, true, true, true]);
  }
  await button('Close').click();
  await button('Back').click();
  await turn(left);
  await visit('Add');
  await button('Scan').click();
  await page.locator('input[capture]').setInputFiles({
    name: 'letter.png', mimeType: 'image/png', buffer: await page.screenshot(),
  });
  await button('Page 1').waitFor();
  expect((await box(page, 'dialog')).left).toBeGreaterThanOrEqual(96);
  await button('Close').click();
  await button('Discard 1 page').click();
  await visit('Unsure');
  await button('Other').click();
  await page.locator('.writing input').last().focus();
  for (const pose of [left, closed, landscape, upright]) {
    await turn(pose);
    const height = pose.height - (pose === left ? 218 : 343);
    await visible(page, height);
    await expect.poll(async () => {
      const rect = await box(page, '.writing');
      return [rect.left >= (pose === left ? 100 : 16), rect.right <= pose.width - (pose === left || pose === upright ? 16 : 100),
        rect.top >= 0, Math.round(rect.bottom) <= height - 12];
    }, { message: `Keyboard at ${pose.width} × ${pose.height}` }).toEqual([true, true, true, true]);
  }
});

test('the closed phone keeps the date and Save above the keyboard', async () => {
  const { page, turn, open, button } = await phone();
  await turn(closed);
  await open('glass');
  await page.locator('.facts > div').filter({ hasText: /^Date/ }).locator('.value').click();
  await button('Other').tap();
  await page.getByLabel('Year', { exact: true }).focus();
  await visible(page, 335);
  await expect.poll(async () => {
    const rect = await box(page, '.date-input');
    return [rect.left >= 16, rect.right <= 366, rect.top >= 12, rect.bottom <= 323];
  }).toEqual([true, true, true, true]);
});

test('description and Save stay padded above the keyboard in every pose', async () => {
  const { page, turn, open, button } = await phone();
  await turn(closed);
  await open('warranty');
  await button('Add description').click();
  await page.getByRole('textbox', { name: 'Description' }).waitFor();
  const poses: Pose[] = [left, right, closed, landscape, upright];
  for (const pose of poses) {
    await turn(pose);
    const height = pose.height - (pose.height === 466 ? 218 : 343);
    await visible(page, height);
    await expect.poll(async () => {
      const rect = await box(page, '.description.writing');
      expect(await page.locator('html.keyboard').count()).toBe(1);
      return [rect.left >= (pose.left ?? 0) + 16, rect.right <= pose.width - (pose.right ?? 0) - 16,
        rect.top >= (pose.top ?? 0) + 12, rect.bottom <= height - 12];
    }, { message: `Keyboard at ${pose.width} × ${pose.height}` }).toEqual([true, true, true, true]);
  }
});

test('a broken visual viewport transfers the scroll position without moving the rail or inventing a keyboard', async () => {
  const { page, turn, visit } = await phone();
  await turn(closed);
  await expect.poll(async () => (await box(page, '.tabs')).x).toBe(382);
  const before = await box(page, '.tabs');
  await page.evaluate(() => scrollTo(0, 240));
  await visible(page, -33554432);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  expect(await page.locator('.desk').evaluate(el => el.scrollTop)).toBe(240);
  await page.locator('.desk').evaluate(el => { el.scrollTop = 480; });
  await visible(page, 120);
  expect(await box(page, '.tabs')).toEqual(before);
  await page.getByRole('searchbox').focus();
  await visible(page, 335);
  await expect.poll(async () => (await box(page, '.tabs')).height).toBe(132);
  await page.locator('.tabs').evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect.poll(async () => (await box(page, '.tabs button:last-child')).bottom).toBe(302);
  await page.getByRole('searchbox').blur();
  await expect.poll(() => box(page, '.tabs')).toEqual(before);
  await visit('Library');
  await visit('Timeline');
  await visible(page, 678);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(480);
  expect(await box(page, '.tabs')).toEqual(before);
});

test('only a turn missing the status band pulses cover, preserving the open dialog and field', async () => {
  const { page, turn, button, open } = await phone();
  await page.clock.install();
  await turn({ ...landscape, height: 587 });
  await open('vet');
  await button('Paper actions').click();
  await button('Join').click();
  const field = page.getByRole('dialog').getByRole('searchbox');
  await field.fill('Groceries');
  const original = await page.locator('meta[name=viewport]').getAttribute('content');
  await page.evaluate(`window.changes = [];
    const tag = document.querySelector('meta[name=viewport]');
    new MutationObserver(() => changes.push(tag.content)).observe(tag, { attributes: true });`);
  for (const height of [651, 669, 669]) {
    await page.evaluate(height => {
      Object.defineProperties(window, { outerHeight: { value: height, configurable: true }, outerWidth: { value: 951, configurable: true } });
      dispatchEvent(new Event('resize'));
    }, height);
    await page.clock.runFor(800);
    expect(await page.evaluate('changes')).toEqual(height === 651 ? [] : ['width=900, initial-scale=1.01', original]);
  }
  expect(await field.inputValue()).toBe('Groceries');
  expect(await field.evaluate(el => el === document.activeElement)).toBe(true);
});

test('Safari, symmetric insets, tablets and desktop retain their usual navigation', async () => {
  const safari = await phone(false);
  await safari.setInsets(closed);
  expect((await box(safari.page, '.tabs')).width).toBe(466);
  const { page, setInsets: turn } = await phone();
  await turn({ ...left, left: 59, right: 59 });
  await expect.poll(async () => (await box(page, '.tabs')).width).toBe(131);
  await turn({ width: 1024, height: 768, right: 84 });
  await expect.poll(async () => (await box(page, '.tabs')).width).toBe(72);
  await turn({ width: 1280, height: 800 });
  await page.locator('.side nav').waitFor();
  expect(await page.locator('.tabs').count()).toBe(0);
});
