import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContextOptions, Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { launchChromium, serveBrowserApp } from './browser-app.js';

const SIZES = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
  { width: 382, height: 580 },
  { width: 594, height: 368 },
  { width: 669, height: 867 },
  { width: 951, height: 585 },
];

const directory = mkdtempSync(join(tmpdir(), 'binventory-splash-'));
const [site, splash] = [join(directory, 'client'), join(directory, 'splash')];
let browser: Browser;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let problems: string[];

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeAll(async () => {
  await build({ logLevel: 'error', build: { outDir: site } });
  await build({ configFile: 'vite.splash.config.ts', logLevel: 'error', build: { outDir: splash } });
  browser = await launchChromium();
});
afterAll(async () => {
  await browser?.close();
  rmSync(directory, { recursive: true });
});
beforeEach(async () => {
  app = await serveBrowserApp(site, { splash });
  problems = [];
});
afterEach(async () => {
  await page?.context().close();
  await app?.close();
  expect(problems).toEqual([]);
});

async function open(options: BrowserContextOptions = {}, prepare?: (page: Page) => Promise<unknown>, path = '/') {
  await app.running.db.run('DELETE FROM sessions');
  page = await (await browser.newContext({ baseURL: app.address, viewport: SIZES[1]!, ...options })).newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
  await prepare?.(page);
  await page.goto(path);
}
const button = () => page.getByRole('button', { name: 'Login with Main' });
const pause = (milliseconds: number) => page.evaluate(`new Promise((done) => setTimeout(done, ${milliseconds}))`);
const picture = () => page.locator('canvas').evaluate((canvas) => (canvas as unknown as { toDataURL(): string }).toDataURL());
const isMoving = async () => {
  const before = await picture();
  await pause(300);
  return (await picture()) !== before;
};

/** The square with the most drawn in it, away from the title, or how much is drawn in a given one. */
const drawnIn = (square?: { x: number; y: number }) =>
  page.locator('canvas').evaluate((element, square) => {
    const canvas = element as unknown as {
      width: number;
      height: number;
      getContext(kind: '2d'): { getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } };
    };
    const side = 120;
    const ctx = canvas.getContext('2d');
    const count = (x: number, y: number) => {
      const { data } = ctx.getImageData(x - side / 2, y - side / 2, side, side);
      let drawn = 0;
      for (let index = 3; index < data.length; index += 4) if (data[index]! > 0) drawn++;
      return { x, y, drawn };
    };
    if (square) return count(square.x, square.y);
    const all = [];
    for (let x = side; x < canvas.width - side; x += side / 2) {
      for (let y = side; y < canvas.height - side; y += side / 2) {
        if (Math.abs(y - canvas.height / 2) > canvas.height / 4) all.push(count(x, y));
      }
    }
    return all.sort((a, b) => b.drawn - a.drawn)[0]!;
  }, square);

/** Stands in for the redirect to the identity provider. */
const catchSignIn = (addresses: string[]) => (page: Page) =>
  page.route('**/auth/sign-in*', async (route) => {
    addresses.push(route.request().url().replace(app.address, ''));
    await route.fulfill({ contentType: 'text/html', body: '<title>next</title>' });
  });

describe('the button', () => {
  it('works by keyboard without JavaScript', async () => {
    const asked: string[] = [];
    await open({ javaScriptEnabled: false }, catchSignIn(asked));
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.waitForURL('**/auth/sign-in*');
    expect(asked).toEqual(['/auth/sign-in?to=%2F&with=main']);
  });

  it('works while the animation is still loading', async () => {
    const asked: string[] = [];
    await app.running.db.run('DELETE FROM sessions');
    page = await browser.newPage({ baseURL: app.address });
    await page.route('**/splash/*.js', () => undefined);
    await catchSignIn(asked)(page);
    await page.goto('/', { waitUntil: 'commit' });
    await button().click();
    await page.waitForURL('**/auth/sign-in*');
    expect(asked).toEqual(['/auth/sign-in?to=%2F&with=main']);
  });

  it('is in the center, on top and in full view at every size', async () => {
    await open();
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await pause(100);
      const box = (await button().boundingBox())!;
      expect(Math.abs(box.x + box.width / 2 - size.width / 2)).toBeLessThan(1);
      expect(box.height).toBeGreaterThanOrEqual(44);
      const title = (await page.getByRole('heading', { name: 'inventory' }).boundingBox())!;
      expect(title.x).toBeGreaterThanOrEqual(0);
      expect(title.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(size.height);
      expect(await page.locator('html').evaluate((html) => [html.scrollWidth - html.clientWidth, html.scrollHeight - html.clientHeight])).toEqual([0, 0]);
      await button().click({ trial: true });
    }
  });
});

describe('the things in the background', () => {
  it('drift, and make room for the pointer', async () => {
    await open();
    expect(await isMoving()).toBe(true);
    const crowded = await drawnIn();
    expect(crowded.drawn).toBeGreaterThan(2000);
    await page.mouse.move(crowded.x - 5, crowded.y - 5);
    await page.mouse.move(crowded.x, crowded.y);
    await expect.poll(async () => (await drawnIn(crowded)).drawn, { timeout: 5000 }).toBeLessThan(crowded.drawn / 5);
  });

  it('make room for a finger too', async () => {
    await open({ hasTouch: true, viewport: SIZES[0]! });
    const crowded = await drawnIn();
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [crowded] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: crowded.x + 30, y: crowded.y + 30 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [crowded] });
    await expect.poll(async () => (await drawnIn(crowded)).drawn, { timeout: 5000 }).toBeLessThan(crowded.drawn / 5);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  });

  it('stand still with reduced motion, also near the pointer', async () => {
    await open({ reducedMotion: 'reduce' });
    const crowded = await drawnIn();
    expect(crowded.drawn).toBeGreaterThan(2000);
    await page.mouse.move(crowded.x, crowded.y, { steps: 5 });
    expect(await isMoving()).toBe(false);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    expect(await isMoving()).toBe(true);
  });

  it('pause while the tab is hidden', async () => {
    await open();
    const hide = (hidden: boolean) =>
      page.evaluate(`Object.defineProperty(document, 'hidden', { value: ${hidden}, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'))`);
    await hide(true);
    expect(await isMoving()).toBe(false);
    await hide(false);
    expect(await isMoving()).toBe(true);
  });
});

describe('after a sign-in that did not work', () => {
  /** The browser reports the status of the page as an error. */
  const forgetStatus = () => {
    problems = problems.filter((problem) => !problem.includes('status of 400'));
  };

  it('shows the reason and the button in full at every size, in front of the things', async () => {
    await open({}, undefined, '/auth/callback');
    forgetStatus();
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await pause(100);
      const [reason, below] = [(await page.locator('section').boundingBox())!, (await button().boundingBox())!];
      expect(reason.x).toBeGreaterThanOrEqual(0);
      expect(reason.x + reason.width).toBeLessThanOrEqual(size.width);
      expect((await page.getByRole('heading', { name: 'inventory' }).boundingBox())!.y).toBeGreaterThanOrEqual(0);
      expect(below.y).toBeGreaterThan(reason.y + reason.height);
      expect(below.y + below.height).toBeLessThanOrEqual(size.height);
      await page.getByRole('heading', { name: 'That sign-in took too long' }).click({ trial: true });
      await button().click({ trial: true });
    }
    expect(await isMoving()).toBe(true);
  });

  it('works by keyboard without JavaScript', async () => {
    const asked: string[] = [];
    await open({ javaScriptEnabled: false }, catchSignIn(asked), '/auth/callback');
    forgetStatus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.waitForURL('**/auth/sign-in*');
    expect(asked).toEqual(['/auth/sign-in?to=%2F&with=main']);
  });
});

it('loads only its own few files, which may be kept', async () => {
  const loaded = new Map<string, string | undefined>();
  await open({}, async (page) =>
    page.on('response', (response) => loaded.set(response.url(), response.headers()['cache-control'])),
  );
  await page.waitForLoadState('networkidle');
  const [first, ...files] = [...loaded];
  expect(first).toEqual([`${app.address}/`, 'no-store']);
  expect(files.length).toBeGreaterThanOrEqual(2);
  for (const [address, caching] of files) {
    expect(address).toMatch(new RegExp(`^${app.address}/splash/[\\w-]+\\.(js|svg|woff2)$`));
    expect(caching).toBe('public, max-age=31536000, immutable');
  }
});

it('is where signing out of the app ends', async () => {
  page = await browser.newPage({ baseURL: app.address });
  await page.goto('/account');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await button().waitFor();
  expect(new URL(page.url()).pathname).toBe('/');
  expect(await page.title()).toBe('inventory');
});
