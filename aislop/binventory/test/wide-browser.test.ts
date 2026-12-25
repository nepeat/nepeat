import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { recognizeLogin } from '../src/server/users.js';
import type { Thing } from '../src/shared/types.js';
import { EMAIL, identityOf, MAIN, startApp, type TestApp } from './helpers.js';
import { typeLikeScanner } from './scanner.js';

const WIDE = { width: 1440, height: 900 };
const UPRIGHT_TABLET = { width: 1032, height: 1376 };

const directory = mkdtempSync(join(tmpdir(), 'binventory-wide-'));
const site = join(directory, 'site');
let running: TestApp;
let server: ServerType;
let browser: Browser;
let page: Page;
let bin: Thing;
let items: Thing[];

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeAll(async () => {
  await build({ logLevel: 'error', build: { outDir: site } });
  browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
});
afterAll(async () => {
  await browser.close();
  rmSync(directory, { recursive: true });
});

beforeEach(async () => {
  running = await startApp();
  const app = running.open({ site });
  const login = (await recognizeLogin(running.db, MAIN.key, identityOf(EMAIL)))!;
  const cookie = sessionCookie(await createSession(running.db, login));
  const fetchSignedIn = (request: Request) => {
    const headers = new Headers(request.headers);
    headers.set('cookie', cookie);
    return app.fetch(new Request(request, { headers }));
  };
  server = await new Promise<ServerType>((resolve) => {
    const started = serve({ fetch: fetchSignedIn, hostname: '127.0.0.1', port: 0 }, () => resolve(started));
  });
  const shelf = await running.add({ type: 'location', name: 'Shelf' });
  bin = await running.add({ type: 'bin', name: 'Tote', parent: shelf.code });
  items = [];
  for (const name of ['Flour', 'Rice', 'Sugar']) {
    items.push(await running.add({ type: 'consumable', name, level: 'low', parent: bin.code }));
  }
  page = await browser.newPage({
    baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    viewport: WIDE,
  });
});
afterEach(async () => {
  await page.close();
  await new Promise((resolve) => server.close(resolve));
  await running.close();
});

const open = (path: string) => page.goto(path);
const address = () => {
  const { pathname, search } = new URL(page.url());
  return pathname + search;
};
const row = (thing: Thing) => page.locator('.pane-list .row', { hasText: thing.code });
const title = () => page.locator('main h1').innerText();
const scan = (thing: Thing) => typeLikeScanner(page, `https://bins.example.com/${thing.code}\n`);

describe('the wide layout', () => {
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

  it('opens the address on a label next to the place it belongs to', async () => {
    const [flour] = items as [Thing, Thing, Thing];
    await open(`/${flour.code}`);
    await page.locator('.pane-tree [aria-current]').waitFor();
    expect([await title(), await page.locator('.pane-list .pane-title').innerText()]).toEqual(['Flour', 'Tote']);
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

  it('leaves "/" to jump to the search when it is pressed alone', async () => {
    await open('/new');
    await page.getByLabel('Name').waitFor();
    await page.keyboard.press('/');
    await page.keyboard.type('rice', { delay: 90 });
    await page.waitForURL('**/?q=rice');
    await row(items[1]!).waitFor();
  });
});
