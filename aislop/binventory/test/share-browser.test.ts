import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { SETTINGS } from './helpers.js';

const site = inject('site');
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
const share = (within: string) => page.locator(within).getByRole('button', { name: 'Share', exact: true });
const messages = () => page.locator('.share [role="status"]').allTextContents();

beforeEach(async () => {
  app = await serveBrowserApp(site);
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 } });
});
afterEach(async () => {
  await page?.close();
  await app?.close();
});

it('shares the current code and name of each pane, not the address of the window', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Tote' });
  const item = await app.running.add({ type: 'asset', name: 'Drill', parent: bin.id });
  const shared: unknown[] = [];
  await page.exposeFunction('recordShare', (data: unknown) => void shared.push(data));
  await page.setViewportSize({ width: 951, height: 585 });
  await page.goto(`/${item.code}?in=${bin.code}&filter=power#top`);
  await page.evaluate('Object.defineProperty(navigator, "share", { value: window.recordShare })');
  await share('main').click();
  await share('.pane-list').click();
  await expect.poll(() => shared).toEqual([item, bin].map(({ name, code }) => ({ title: name, url: `${SETTINGS.publicUrl}/${code}` })));
  expect(await messages()).toEqual(['', '']);
});

it('copies a clean link when there is no sheet, briefly confirms it and does not print the control', async () => {
  const place = await app.running.add({ type: 'location', name: 'Workshop'.repeat(10) });
  await page.addInitScript(`
    Object.defineProperty(navigator, 'share', { value: undefined });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
  `);
  await page.goto(`/${place.code}?q=shop`);
  const button = share('main');
  await button.click();
  expect(await page.evaluate('window.copied')).toBe(`${SETTINGS.publicUrl}/${place.code}`);
  await expect.poll(messages).toEqual(['Link copied']);
  const box = (await button.boundingBox())!;
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  expect(box.x + box.width).toBeLessThanOrEqual(382);
  await expect.poll(messages, { timeout: 5000 }).toEqual(['']);
  await page.emulateMedia({ media: 'print' });
  expect(await button.count()).toBe(0);
});

it('does not copy or show an error when the sheet is cancelled', async () => {
  const item = await app.running.add({ type: 'asset', name: 'Camera' });
  await page.addInitScript(`
    Object.defineProperty(navigator, 'share', { value: async () => {
      window.action = 'Cancelled';
      throw new DOMException('Cancelled', 'AbortError');
    } });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => { window.action = 'Copied'; } } });
  `);
  await page.goto(`/${item.code}`);
  await share('main').click();
  expect(await page.evaluate('window.action')).toBe('Cancelled');
  expect(await messages()).toEqual(['']);
});
