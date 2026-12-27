import { chromium, webkit, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, expect, inject, it } from 'vitest';
import { serveBrowserApp } from './browser-app.js';

const sizes = [{ width: 382, height: 580 }, { width: 669, height: 867 }];
let browser: Browser;
let context: BrowserContext;
let page: Page;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;

beforeAll(async () => {
  browser = await (process.env['BINVENTORY_WEBKIT'] === '1' ? webkit : chromium).launch();
});
afterAll(async () => browser.close());
afterEach(async () => {
  await context?.close();
  await app?.close();
});

it.each(sizes)('keeps page zoom off in an installed app at $width x $height without blocking touch', async (viewport) => {
  app = await serveBrowserApp(inject('site'), { splash: inject('splash') });
  context = await browser.newContext({ baseURL: app.address, viewport, hasTouch: true, isMobile: true });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true });
  });
  page = await context.newPage();
  for (const path of ['/new?as=asset', '/auth/sign-in']) {
    await page.goto(path);
    expect(await page.evaluate(`({
      standalone: document.documentElement.classList.contains('standalone'),
      bodyTouch: getComputedStyle(document.body).touchAction,
      viewport: document.querySelector('meta[name=viewport]').content,
    })`)).toEqual({
      standalone: true,
      bodyTouch: 'pan-x pan-y',
      viewport: 'width=device-width, initial-scale=1, viewport-fit=cover, maximum-scale=1, user-scalable=no',
    });
    expect(await page.evaluate(`Array.from(document.querySelectorAll('input:not([type=hidden]), select, textarea'))
      .every((field) => parseFloat(getComputedStyle(field).fontSize) >= 16)`)).toBe(true);
  }
  await page.goto('/new?as=asset');
  const name = page.locator('input[name=name]');
  await name.tap();
  await name.fill('Invented drill');
  expect(await name.inputValue()).toBe('Invented drill');
  expect(await page.evaluate('visualViewport.scale')).toBe(1);
  await page.goto('/places');
  const before = await page.evaluate<number>('scrollY');
  await page.evaluate('window.scrollTo(0, document.documentElement.scrollHeight)');
  expect(await page.evaluate<number>('scrollY')).toBeGreaterThanOrEqual(before);
});

it('keeps picture zoom inside the viewer and accepts two quick button taps', async () => {
  app = await serveBrowserApp(inject('site'));
  const drill = await app.running.add({ type: 'asset', name: 'Invented drill' });
  const drawing = await browser.newPage();
  await drawing.setContent('<body style="background:#16756d;color:white;font:30px sans-serif">Invented picture</body>');
  const photo = await drawing.screenshot({ type: 'jpeg' });
  await drawing.close();
  const saved = await app.running.request(`/api/things/${drill.code}/files?kind=photo&name=example.jpg`, {
    method: 'POST',
    headers: { 'content-type': 'image/jpeg', 'content-length': String(photo.length) },
    body: photo,
  });
  expect(saved.status).toBe(201);
  context = await browser.newContext({ baseURL: app.address, viewport: sizes[0], hasTouch: true, isMobile: true });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true });
  });
  page = await context.newPage();
  await page.goto(`/${drill.code}`);
  await page.getByRole('img', { name: 'example.jpg' }).tap();
  const stage = page.locator('.viewer-stage');
  await stage.waitFor();
  expect(await page.evaluate(`getComputedStyle(document.querySelector('.viewer')).touchAction`)).toBe('none');
  await stage.tap();
  await expect.poll(() => page.evaluate(`getComputedStyle(document.querySelector('.viewer img')).transform`)).not.toBe('matrix(1, 0, 0, 1, 0, 0)');
  expect(await page.evaluate('visualViewport.scale')).toBe(1);
  await page.locator('.viewer').getByRole('button', { name: 'Zoom' }).tap();
  await page.locator('.viewer').getByRole('button', { name: 'Close' }).tap();
  await expect.poll(() => page.locator('.viewer').count()).toBe(0);
});

it('leaves ordinary browser tabs zoomable, including the sign-in page', async () => {
  app = await serveBrowserApp(inject('site'), { splash: inject('splash') });
  context = await browser.newContext({ baseURL: app.address, viewport: sizes[0], hasTouch: true, isMobile: true });
  page = await context.newPage();
  for (const path of ['/new?as=asset', '/auth/sign-in']) {
    await page.goto(path);
    expect(await page.evaluate(`({
      standalone: document.documentElement.classList.contains('standalone'),
      viewport: document.querySelector('meta[name=viewport]').content,
    })`)).toEqual({
      standalone: false,
      viewport: 'width=device-width, initial-scale=1, viewport-fit=cover',
    });
    expect(await page.evaluate(`getComputedStyle(document.body).touchAction`)).not.toBe('pan-x pan-y');
  }
});
