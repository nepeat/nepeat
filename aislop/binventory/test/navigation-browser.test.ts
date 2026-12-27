import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page, Route } from 'playwright-core';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { launchChromium } from './browser-app.js';

const directory = mkdtempSync(join(tmpdir(), 'binventory-navigation-'));
const shelf = {
  id: 'w4bnch'.padEnd(26, 'a'), code: 'loc-w4bnch', oldCode: null, name: 'Workbench'.repeat(12), type: 'location', portable: false, path: [], parent: null,
  contentCount: 1, countableCount: 1, sighting: 'seen', state: 'stored', holdsThings: true, lastCountedAt: null, lastSeenAt: 1,
};
const bin = { ...shelf, id: 't7ks22'.padEnd(26, 'a'), code: 'bin-t7ks22', name: 'Tools', type: 'bin', parent: shelf.id, path: [shelf] };
const overview = { places: [shelf, bin], lists: { low: 0, missing: 0, for_sale: 0, in_use: 0, unplaced: 0, gone: 0 } };
const history = [{ id: 1, at: 1, actor: 'Demo', type: 'added', thing: shelf, detail: {} }];
let browser: Browser;
let page: Page;

vi.setConfig({ testTimeout: 15_000, hookTimeout: 60_000 });
beforeAll(async () => {
  await build({ logLevel: 'error', build: { outDir: directory } });
  browser = await launchChromium(['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']);
});
afterAll(async () => {
  await browser?.close();
  rmSync(directory, { recursive: true });
});
beforeEach(async () => {
  page = await browser.newPage({ baseURL: 'http://127.0.0.1', viewport: { width: 1104, height: 768 } });
  await page.routeWebSocket(/api\/changes/, () => {});
  await page.route('**/*', (route) => {
    const { pathname } = new URL(route.request().url());
    if (route.request().isNavigationRequest()) return route.fulfill({ path: join(directory, 'index.html') });
    if (pathname.startsWith('/assets/')) return route.fulfill({ path: join(directory, pathname) });
    if (pathname === '/api/overview') return route.fulfill({ json: overview });
    if (pathname === '/api/history') return route.fulfill({ json: history });
    if (pathname === '/api/search') return route.fulfill({ json: [bin] });
    if (pathname.startsWith('/api/things/')) {
      const thing = pathname.endsWith(shelf.code) ? shelf : bin;
      return route.fulfill({ json: { thing, contents: thing === shelf ? [bin] : [], history } });
    }
    return route.abort();
  });
});
afterEach(async () => page?.close());

it.each(['/', '/places'])('does not let a late search take over a visit to %s', async (path) => {
  const scan = Promise.withResolvers<Route>();
  await page.route('**/api/scan?*', scan.resolve);
  await page.goto('/');
  const field = page.getByRole('searchbox');
  await field.fill(bin.code);
  await field.press('Enter');
  const request = await scan.promise;
  await page.locator(`.side nav a[href="${path}"]`).click();
  await request.fulfill({ json: [bin] });
  await page.waitForLoadState('networkidle');
  expect(new URL(page.url()).pathname).toBe(path);
});

it('never offers results from the last search under a new query', async () => {
  await page.goto('/?q=tools');
  await page.getByRole('status').getByText('1 found').waitFor();
  await page.route('**/api/search?q=pens', (route) => route.fulfill({ status: 503, json: { error: 'Try again' } }));
  await page.getByRole('searchbox').fill('pens');
  await page.getByRole('alert').waitFor();
  expect(await page.locator('.pane-list .row').count()).toBe(0);
});

it('links Add to the open bin and does not carry its parent’s contents into it', async () => {
  await page.goto(`/${bin.code}?in=${shelf.code}`);
  await page.locator('.pane-list .row').waitFor();
  expect(await page.locator('.bar a').getAttribute('href')).toBe(`/new?in=${bin.code}`);
  await page.route(`**/api/things/${bin.code}`, (route) => route.fulfill({ status: 503, json: { error: 'Try again' } }));
  await page.locator('.pane-list .row-inside').click();
  await page.locator('.pane-list [role=alert]').waitFor();
  expect(await page.locator('.pane-list .row').count()).toBe(0);
});

it('can tab through the tree on a paired screen without desktop arrow shortcuts', async () => {
  await page.setViewportSize({ width: 951, height: 585 });
  await page.goto(`/${bin.code}`);
  await page.locator('.pane-tree .tree button.fold').waitFor();
  await page.locator('.pane-tree .pane-head .button').focus();
  await page.keyboard.press('Tab');
  expect(await page.locator('.tree .fold:focus').count()).toBe(1);
  await page.keyboard.press('Tab');
  expect(await page.locator('.tree a:focus').getAttribute('href')).toBe(`/${shelf.code}`);
});

it('removes stale actions when a remote deletion is confirmed, but not on a transient error', async () => {
  await page.setViewportSize({ width: 382, height: 580 });
  const path = `**/api/things/${bin.code}`;
  await page.goto(`/${bin.code}`);
  const edit = page.getByRole('link', { name: 'Edit' });
  await edit.waitFor();
  let status = 503;
  await page.route(path, (route) => route.fulfill({ status, json: { error: status === 404 ? 'Removed' : 'Offline' } }));
  const refresh = async () => {
    const reply = page.waitForResponse((response) => response.status() === status);
    await page.evaluate(`dispatchEvent(new Event('binventory:returned'))`);
    await reply;
  };
  await refresh();
  expect(await edit.isVisible()).toBe(true);
  status = 404;
  await refresh();
  await page.getByRole('alert').getByText('Removed').waitFor();
  await refresh();
  expect(await edit.count()).toBe(0);
});

it('wraps long place names in the count queue and recent history', async () => {
  for (const [width, height] of [[382, 580], [594, 368], [669, 867], [951, 585]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await page.getByText(shelf.name, { exact: false }).first().waitFor();
    expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(width);
  }
});

it('does not undo the camera scroll when a live update arrives during opening', async () => {
  await page.setViewportSize({ width: 951, height: 585 });
  const contents = Array.from({ length: 24 }, (_, i) => ({
    ...bin, id: `j${i + 22}rs2`.padEnd(26, 'a'), code: `itm-j${i + 22}rs2`, name: `Jar ${i + 1}`, type: 'asset', portable: true, parent: bin.id,
  }));
  await page.route(`**/api/things/${bin.code}`, (route) => route.fulfill({ json: { thing: bin, contents, now: 1 } }));
  await page.goto(`/count/${bin.code}`);
  await page.evaluate(`addEventListener('click', () => queueMicrotask(() => dispatchEvent(new Event('binventory:returned'))), { once: true })`);
  await page.getByRole('button', { name: 'Open camera' }).click();
  await page.waitForFunction('document.querySelector("video")?.readyState >= 2');
  const panel = (await page.locator('.scan-panel').boundingBox())!;
  const compare = (await page.getByRole('button', { name: /^Compare/ }).boundingBox())!;
  expect(panel.y).toBeGreaterThanOrEqual(0);
  expect(panel.y + panel.height).toBeLessThanOrEqual(compare.y);
});

it('loads without a tab channel and refreshes on reconnect, but not after hiding', async () => {
  await page.addInitScript('window.BroadcastChannel = undefined; window.WebSocket = class { close() {} }');
  await page.clock.install();
  await page.goto('/places');
  await page.locator('.pane-list .row').first().waitFor();
  const loads: string[] = [];
  page.on('request', (request) => loads.push(request.url()));
  await page.evaluate(`dispatchEvent(new Event('focus'));
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'))`);
  await page.clock.runFor(200);
  expect(loads).toEqual([]);
  await page.evaluate(`delete document.visibilityState; dispatchEvent(new Event('online'))`);
  await page.clock.runFor(200);
  await expect.poll(() => loads).toEqual(['http://127.0.0.1/api/overview']);
});
