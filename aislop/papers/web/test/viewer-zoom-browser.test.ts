import type { Page } from 'playwright-core';
import { expect, test } from 'vitest';
import { browserTests } from './browser.js';

const open = browserTests();
const touch = test.skipIf(process.env['BROWSER'] === 'webkit');
const longPage = () => new Response('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="2400"><rect width="400" height="2400" fill="white"/></svg>',
  { headers: { 'Content-Type': 'image/svg+xml' } });

async function doubleTap(page: Page, x: number, y: number) {
  await page.touchscreen.tap(x, y);
  await page.touchscreen.tap(x, y);
}

async function fingers(page: Page) {
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setDeviceMetricsOverride', { width: 382, height: 580, mobile: true, deviceScaleFactor: 1 });
  return async (...paths: [number, number, number, number][]) => {
    for (let i = 0; i <= 8; i++) {
      const touchPoints = paths.map(([x, y, endX, endY], id) => ({ id, x: x + (endX - x) * i / 8, y: y + (endY - y) * i / 8 }));
      await session.send('Input.dispatchTouchEvent', { type: i ? 'touchMove' : 'touchStart', touchPoints });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
}

test('double tap enlarges the scan or the original but not the buttons or Text', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('groceries');
  await button('Page 1').click();
  const leaf = page.locator('.leaf[data-page="1"]');
  await leaf.locator('.page-text').waitFor();
  const preview = page.locator('.viewer .preview');
  const width = () => leaf.evaluate(node => node.clientWidth);
  expect(await width()).toBe(382);
  for (const mode of ['Scan', 'Original']) {
    if (mode === 'Original') {
      await button(mode).click();
      await leaf.locator('img[alt="Original photo 1"]').evaluate((img: HTMLImageElement) => img.decode());
    }
    const before = await width();
    const close = await button('Close').boundingBox();
    await doubleTap(page, 190, 240);
    await expect.poll(width).toBeGreaterThan(before * 2);
    expect(await button('Close').boundingBox()).toEqual(close);
    expect(await page.evaluate(() => visualViewport!.scale)).toBe(1);
    expect(await preview.evaluate(node => node.scrollLeft)).toBeGreaterThan(100);
    if (mode === 'Scan') {
      await doubleTap(page, 190, 240);
      await expect.poll(width).toBe(before);
      expect(await preview.evaluate(node => node.scrollLeft)).toBe(0);
    }
  }
  await button('Text').click();
  await leaf.locator('.read-line').first().waitFor();
  await doubleTap(page, 190, 240);
  await expect.poll(() => preview.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
});

touch('pinch follows both fingers on a distant page, then a swipe pans and find brings the hit into view', async () => {
  const home = await open();
  const { page, button } = home;
  const swipe = await fingers(page);
  await home.visit('Library');
  await page.locator('[data-id="w-manual"] .over').first().click();
  await button('Page 1').click();
  const slider = page.getByRole('slider', { name: 'Go to page' });
  await slider.evaluate((input: HTMLInputElement) => {
    input.value = '43';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const leaf = page.locator('.leaf[data-page="43"]');
  await leaf.locator('.page-text').waitFor();
  const before = (await leaf.boundingBox())!;
  const pictures = () => home.log.filter(url => /\/pages\/\d+\?size=full/.test(url));
  const loaded = pictures();
  await swipe([110, 206, 70, 240], [210, 206, 270, 240]);
  const after = (await leaf.boundingBox())!;
  expect(after.width / before.width).toBeCloseTo(2);
  expect(Math.abs(after.x + (160 - before.x) * 2 - 170)).toBeLessThan(2);
  expect(Math.abs(after.y + (206 - before.y) * 2 - 240)).toBeLessThan(2);
  expect(await page.evaluate(() => visualViewport!.scale)).toBe(1);
  expect(pictures()).toEqual(loaded);
  await swipe([300, 260, 48, 260]);
  await expect.poll(async () => (await leaf.boundingBox())!.x).toBeLessThan(-330);
  await button('Find').click();
  await page.getByRole('searchbox', { name: 'Find in this paper' }).fill('E18');
  const mark = leaf.locator('.hit.now').first();
  await mark.waitFor();
  await expect.poll(() => mark.evaluate(node => {
    const view = node.closest('.preview')!.getBoundingClientRect(), rect = node.getBoundingClientRect();
    return rect.left >= view.left && rect.right <= view.right && rect.top >= view.top && rect.bottom <= view.bottom;
  })).toBe(true);
  await button('Find').click();
  await slider.press('End');
  await page.locator('.leaf[data-page="212"] .page-text').waitFor();
  expect(await page.locator('.leaf').count()).toBeLessThanOrEqual(5);
  expect(pictures().length).toBeLessThan(12);
});

touch('a narrow original stays in view after panning the scan to the edge', async () => {
  const home = await open({ between: (_, path) => path === '/papers/groceries/pages/1?size=full&original=true' ? longPage() : undefined });
  const { page, button } = home;
  const swipe = await fingers(page);
  await home.open('groceries');
  await button('Page 1').click();
  await page.locator('.leaf[data-page="1"] .page-text').waitFor();
  await swipe([150, 260, 30, 260], [230, 260, 350, 260]);
  await swipe([300, 260, 10, 260]);
  const preview = page.locator('.viewer .preview');
  await expect.poll(() => preview.evaluate(node => node.scrollLeft)).toBeGreaterThan(820);
  await button('Original').click();
  const image = page.getByAltText('Original photo 1');
  await image.evaluate((img: HTMLImageElement) => img.decode());
  const fromCenter = async () => {
    const rect = (await image.boundingBox())!;
    return Math.abs(rect.x + rect.width / 2 - 191);
  };
  await expect.poll(fromCenter).toBeLessThan(1);
  await preview.evaluate(async node => {
    node.scrollTop = node.querySelector('.leaf')!.clientHeight - 300;
    node.scrollLeft = 0;
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  expect(await page.locator('.leaf[data-in-view]').count()).toBe(2);
  expect(await preview.evaluate(node => node.scrollLeft)).toBe(0);
  await preview.evaluate(node => { node.scrollTop = 0; });
  await expect.poll(fromCenter).toBeLessThan(1);
});

test('rotating a magnified scan keeps the same right edge in view', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('groceries');
  await button('Page 1').click();
  await page.locator('.leaf[data-page="1"] .page-text').waitFor();
  const preview = page.locator('.viewer .preview');
  await doubleTap(page, 280, 244);
  await preview.evaluate(node => new Promise<void>(done => {
    node.addEventListener('scroll', () => done(), { once: true });
    node.scrollLeft = node.scrollWidth;
  }));
  await page.setViewportSize({ width: 594, height: 368 });
  await expect.poll(() => preview.evaluate(node => [node.scrollWidth, node.scrollWidth - node.scrollLeft - node.clientWidth])).toEqual([1485, 0]);
});

touch('a browser already magnified can pinch back out over the scan', async () => {
  const home = await open();
  const { page, button } = home;
  const swipe = await fingers(page);
  await home.open('groceries');
  await button('Page 1').click();
  const leaf = page.locator('.leaf[data-page="1"]');
  await leaf.locator('.page-text').waitFor();
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1.5 });
  const action = () => page.locator('.viewer .preview').evaluate(node => getComputedStyle(node).touchAction);
  await expect.poll(action).toBe('auto');
  await swipe([50, 240, 153, 240], [330, 240, 227, 240]);
  await expect.poll(() => page.evaluate(() => visualViewport!.scale)).toBe(1);
  await expect.poll(action).toBe('pan-x pan-y');
  expect(await leaf.evaluate(node => node.clientWidth)).toBe(382);
});

touch('zooming in the middle of a long scan keeps its place and one finger can still scroll to the next page', async () => {
  const home = await open({ between: (_, path) => path === '/papers/groceries/pages/1?size=full' ? longPage() : undefined });
  const { page, button } = home;
  const swipe = await fingers(page);
  await home.open('groceries');
  await button('Page 1').click();
  const leaf = page.locator('.leaf[data-page="1"]');
  await leaf.locator('.page-text').waitFor();
  const preview = page.locator('.viewer .preview');
  await preview.evaluate(node => { node.scrollTop = 1100; });
  await swipe([140, 260, 90, 260], [240, 260, 290, 260]);
  expect(await leaf.evaluate(node => node.clientHeight)).toBe(4584);
  const top = await preview.evaluate(node => node.scrollTop);
  expect(top).toBeGreaterThan(2300);
  await swipe([90, 260, 140, 260], [290, 260, 240, 260]);
  await expect.poll(() => preview.evaluate(node => node.scrollTop)).toBe(1100);
  await preview.evaluate(node => { node.scrollTop = 1750; });
  await swipe([190, 440, 190, 125]);
  await page.locator('.leaf[data-page="2"][aria-current]').waitFor();
});

test('covers and selectable text stay on the same words at larger sizes', async () => {
  const home = await open({ between: (_, path) => path === '/redaction' ?
    Response.json({ profile: 'local', revision: 1, rules: [{ kind: 'text', text: 'Oat milk', label: '', enabled: true }] }) : undefined });
  const { page, button } = home;
  await home.redact();
  await home.visit('Timeline');
  await home.open('groceries');
  await button('Page 1').click();
  const leaf = page.locator('.leaf[data-page="1"]');
  const cover = leaf.locator('.dust').first();
  const text = leaf.locator('.page-text');
  await text.waitFor();
  const location = () => cover.evaluate(node => {
    const page = node.closest('.leaf')!.getBoundingClientRect(), rect = node.getBoundingClientRect();
    return [(rect.left - page.left) / page.width, (rect.top - page.top) / page.height, rect.width / page.width].map(n => n.toFixed(3));
  });
  const before = await location();
  await doubleTap(page, 106, 165);
  await expect.poll(() => leaf.evaluate(node => node.clientWidth)).toBeGreaterThan(760);
  expect(await location()).toEqual(before);
  const layer = (await text.boundingBox())!, image = (await leaf.boundingBox())!;
  expect(layer).toMatchObject({ x: image.x, y: image.y, width: image.width });
  expect(layer.height).toBeCloseTo(image.height, 1);
  await text.evaluate(node => getSelection()!.selectAllChildren(node));
  const selected = await page.evaluate(() => getSelection()!.toString());
  expect(selected).toContain('████');
  expect(selected).not.toMatch(/oat milk/i);
  await cover.tap();
  await leaf.locator('.dust.parting').waitFor();
});
