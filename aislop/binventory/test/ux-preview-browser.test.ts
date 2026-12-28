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
