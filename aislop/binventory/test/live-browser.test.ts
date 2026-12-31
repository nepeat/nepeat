import type { Browser, BrowserContext, Page, Route } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import type { Database } from '../src/server/storage.js';
import type { Thing } from '../src/shared/types.js';
import { openChromium } from './browser-app.js';
import { startApp, type TestApp } from './helpers.js';
import { startPod, type Pod } from './printing.js';

const PHONE = { width: 382, height: 580 };
const OPEN_PHONE = { width: 951, height: 585 };
const DESKTOP = { width: 1440, height: 900 };

const site = inject('site');
let browser: Browser;
let running: TestApp;
let opened: { context: BrowserContext; pod: Pod; db: Database; cookie: string }[];
let shelf: Thing;
let bin: Thing;
let flour: Thing;

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeAll(async () => {
  browser = await openChromium();
});
beforeEach(async () => {
  opened = [];
  running = await startApp();
  shelf = await running.add({ type: 'location', name: 'Shelf' });
  bin = await running.add({ type: 'bin', name: 'Tote', parent: shelf.id });
  flour = await running.add({ type: 'consumable', name: 'Flour', parent: bin.id, level: 'plenty' });
});
afterEach(async () => {
  for (const { context, pod, db } of opened) {
    await context.close();
    await pod.stop();
    if (db !== running.db) await db.close();
  }
  await running.close();
});

/** A browser with its own session. It also has its own server, because on PostgreSQL there can be several. */
async function openBrowser(viewport: typeof PHONE, path: string, prepare = async (_: BrowserContext) => {}): Promise<Page> {
  const db = running.db.kind === 'postgres' ? running.connect() : running.db;
  const cookie = sessionCookie(await createSession(running.db, running.loginId));
  const pod = await startPod(running, { site, db }, cookie);
  const context = await browser.newContext({ baseURL: pod.address, viewport });
  opened.push({ context, pod, db, cookie });
  await prepare(context);
  const page = await context.newPage();
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  return page;
}
const withoutChanges = async (context: BrowserContext) => {
  await context.routeWebSocket(/api\/changes/, (socket) => void socket.close());
};

it.for([PHONE, OPEN_PHONE, DESKTOP])('keeps what is typed and warns while offline at $width px', async (viewport) => {
  const page = await openBrowser(viewport, '/new?as=bin');
  const field = page.getByRole('textbox', { name: 'Name', exact: true });
  await field.fill('Patch leads');
  await page.context().setOffline(true);
  const note = page.getByText(/^Offline ·/);
  await note.waitFor();
  const { y, height } = (await note.boundingBox())!;
  expect(y + height).toBe(viewport.height);
  const save = page.getByRole('button', { name: 'Add', exact: true });
  await save.click({ trial: true });
  const button = (await save.boundingBox())!;
  expect(button.y + button.height).toBeLessThanOrEqual(y);
  await page.context().setOffline(false);
  await note.waitFor({ state: 'detached' });
  expect(await field.inputValue()).toBe('Patch leads');
  expect(await running.search('Patch leads')).toEqual([]);
  await save.click();
  await expect.poll(async () => (await running.search('Patch leads')).length).toBe(1);
});

it('says that ticks on a pick list are kept while offline', async () => {
  const radio = await running.add({ name: 'Radio' });
  await running.send('POST', '/api/picks', { target: { name: 'Weekend' }, items: [{ id: radio.id, quantity: 1 }] });
  const page = await openBrowser(PHONE, '/picks/1');
  await page.getByRole('button', { name: 'Gather Radio' }).waitFor();
  await page.context().setOffline(true);
  const note = page.locator('.connection-note');
  await note.waitFor();
  expect(await note.innerText()).toBe('Offline · Ticks save on this device.');
  await page.locator('.tabs').getByRole('link', { name: 'Add' }).click();
  await note.getByText('Save when back online.').waitFor();
});

it('distinguishes interrupted live updates from being offline', async () => {
  let connected = false;
  const page = await openBrowser(PHONE, '/places', async (context) => {
    await context.routeWebSocket(/api\/changes/, (socket) => {
      if (connected) socket.connectToServer();
      else void socket.close();
    });
  });
  const paused = page.getByText(/^Live updates paused/);
  await paused.waitFor();
  expect(await page.getByText(/^Offline ·/).count()).toBe(0);
  connected = true;
  await page.evaluate('dispatchEvent(new Event("online"))');
  await paused.waitFor({ state: 'detached' });
});

it('trusts a working connection even if the browser starts with no network interface', async () => {
  const page = await openBrowser(PHONE, '/places', async (context) => {
    await context.addInitScript('Object.defineProperty(navigator, "onLine", { value: false })');
  });
  expect(await page.locator('.connection-note').count()).toBe(0);
});
/** Seen without a click, a move of the pointer or the focus. */
const shows = (page: Page, text: string, where = 'body') =>
  expect.poll(async () => (await page.locator(where).allInnerTexts()).join().includes(text), { timeout: 3000 }).toBe(true);
const rename = async (page: Page, { code }: Thing, name: string) => {
  await page.goto(`/${code}/edit`);
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('heading', { name, exact: true }).waitFor();
};

describe('what is changed on the phone', () => {
  it.each([
    ['Places on a desktop', DESKTOP, '/places', '.pane-list'],
    ['the tree on a desktop', DESKTOP, '/places', '.pane-tree'],
    ['the tree next to an opened thing on a desktop', DESKTOP, () => `/${flour.code}`, '.pane-tree'],
    ['Places on another phone', PHONE, '/places', 'main'],
    ['the page of the bin on a desktop', DESKTOP, () => `/${bin.code}`, 'main'],
    ['the page of the bin on an open phone', OPEN_PHONE, () => `/${bin.code}`, 'main'],
    ['the history on a desktop', DESKTOP, '/history', '.pane-list'],
  ])('appears by itself on %s', async (_, size, path, where) => {
    const desktop = await openBrowser(size, typeof path === 'string' ? path : path());
    const phone = await openBrowser(PHONE, '/');
    await shows(desktop, 'Tote', where);
    await rename(phone, bin, 'Blue crate');
    await shows(desktop, 'Blue crate', where);
  });

  it('appears by itself in a list and its number', async () => {
    const desktop = await openBrowser(DESKTOP, '/list/low');
    const phone = await openBrowser(PHONE, `/${flour.code}`);
    await phone.getByText('Low', { exact: true }).click();
    await shows(desktop, 'Flour', '.pane-list');
    await shows(desktop, '1', '.side nav a[aria-current] b');
  });
});

describe('a page that was not reached', () => {
  const newCrate = () => running.add({ type: 'bin', name: 'New crate', parent: shelf.id });

  it('moves a type to another vendor in every column when someone else does', async () => {
    const lamp = { vendor: 'Example', name: 'Lamp', model: 'L-10', partNumbers: [] };
    const { id } = (await (await running.send('POST', '/api/products', lamp)).json()) as { id: number };
    await running.send('POST', '/api/products', { ...lamp, name: 'Cable' });
    const desktop = await openBrowser(DESKTOP, `/types/${id}`);
    const vendors = () => desktop.locator('.vendors a').allInnerTexts();
    expect(await vendors()).toEqual(['All\n2', 'Example\n2']);
    await running.send('PUT', `/api/products/${id}`, { ...lamp, vendor: 'Sample' });
    await expect.poll(vendors).toEqual(['All\n2', 'Example\n1', 'Sample\n1']);
    await desktop.locator('main h1', { hasText: 'Sample Lamp' }).waitFor();
    expect(await desktop.locator('.rows-types a').allInnerTexts()).toEqual([expect.stringContaining('Lamp')]);
  });

  it('makes up for what it missed without a connection', async () => {
    const desktop = await openBrowser(DESKTOP, '/places');
    const [{ pod }] = opened as [(typeof opened)[0]];
    expect(pod.sockets.clients.size).toBe(1);
    for (const socket of pod.sockets.clients) socket.terminate();
    await expect.poll(() => pod.sockets.clients.size, { interval: 5 }).toBe(0);
    await newCrate();
    await shows(desktop, 'New crate', '.pane-list');
  });

  it('goes on with the server that replaces its own', async () => {
    const desktop = await openBrowser(DESKTOP, '/places');
    const [mine] = opened as [(typeof opened)[0]];
    await mine.pod.stop();
    await newCrate();
    mine.pod = await startPod(running, { site, db: mine.db }, mine.cookie, Number(new URL(mine.pod.address).port));
    await expect.poll(async () => (await desktop.locator('.pane-list').innerText()).includes('New crate'), { timeout: 15_000 }).toBe(true);
    await running.add({ type: 'bin', name: 'Second crate', parent: shelf.id });
    await shows(desktop, 'Second crate', '.pane-list');
    expect(await desktop.getByRole('alert').count()).toBe(0);
  });

  it('notices a connection that only looks open', async () => {
    let isSilent = false;
    const desktop = await openBrowser(DESKTOP, '/places', async (context) => {
      await context.clock.install();
      await context.routeWebSocket(/api\/changes/, (socket) => {
        const isCutOff = isSilent;
        const server = socket.connectToServer();
        server.onMessage((message) => {
          if (isCutOff === isSilent) socket.send(message);
        });
      });
    });
    isSilent = true;
    await newCrate();
    await desktop.waitForTimeout(500);
    expect(await desktop.locator('.pane-list').innerText()).not.toContain('New crate');
    await desktop.clock.runFor(60_000);
    await shows(desktop, 'New crate', '.pane-list');
  });

  it('loads nothing while it is hidden, and once it is seen again', async () => {
    const desktop = await openBrowser(DESKTOP, '/places');
    const [{ pod }] = opened as [(typeof opened)[0]];
    const turn = (state: string) =>
      desktop.evaluate(`Object.defineProperty(document, 'visibilityState', { value: '${state}', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'))`);
    const requests: string[] = [];
    desktop.on('request', (request) => requests.push(request.url()));
    await turn('hidden');
    await expect.poll(() => pod.sockets.clients.size).toBe(0);
    await newCrate();
    await desktop.waitForTimeout(500);
    expect(requests).toEqual([]);
    await turn('visible');
    await shows(desktop, 'New crate', '.pane-list');
    expect(pod.sockets.clients.size).toBe(1);
  });
});

describe('a change that appears by itself', () => {
  const settled = (page: Page) => page.waitForTimeout(700);

  it('leaves a half-filled form and a running count alone', async () => {
    const page = await openBrowser(DESKTOP, `/${flour.code}/edit`);
    await page.getByLabel('Name', { exact: true }).fill('Half finished');
    await running.act(flour.code, 'restock', { level: 'low' });
    await shows(page, '1', '.side nav a[href="/list/low"] b');
    expect(await page.getByLabel('Name', { exact: true }).inputValue()).toBe('Half finished');

    const rice = await running.add({ type: 'asset', name: 'Rice', parent: bin.id });
    await page.goto(`/count/${bin.code}`);
    await page.getByRole('checkbox', { name: 'Flour' }).check();
    await page.getByLabel('Code or name of what is here').fill('Su');
    await running.move(rice.code, shelf.id);
    await settled(page);
    expect(await page.getByRole('checkbox', { name: 'Flour' }).isChecked()).toBe(true);
    expect(await page.getByRole('checkbox', { name: 'Rice' }).count()).toBe(1);
    expect(await page.getByLabel('Code or name of what is here').inputValue()).toBe('Su');
  });

  it.each([['a phone', PHONE, 'main'], ['a desktop', DESKTOP, '.pane-list']] as const)('keeps the line at the top of a long list, on %s', async (_, size, where) => {
    for (let index = 0; index < 60; index++) await running.add({ type: 'consumable', name: `Jar ${index + 10}`, parent: bin.id, level: 'low' });
    const page = await openBrowser(size, '/list/low');
    const row = await page.locator(`${where} .row`, { hasText: 'Jar 50' }).elementHandle();
    await row!.evaluate((element: { scrollIntoView(): void }) => element.scrollIntoView());
    const { y } = (await row!.boundingBox())!;
    await running.add({ type: 'consumable', name: 'A first jar', parent: bin.id, level: 'low' });
    await expect.poll(() => page.locator(`${where} .row`, { hasText: 'A first jar' }).count(), { timeout: 3000 }).toBe(1);
    await settled(page);
    expect(Math.abs((await row!.boundingBox())!.y - y)).toBeLessThan(2);
  });

  it('is loaded a few times for many quick saves, and ends with the last', async () => {
    const page = await openBrowser(PHONE, '/places');
    await settled(page);
    let loads = 0;
    page.on('request', (request) => (loads += Number(request.url().endsWith('/api/overview'))));
    for (let index = 1; index <= 40; index++) await running.add({ type: 'bin', name: `Crate ${index}`, parent: shelf.id });
    await shows(page, 'Crate 40', 'main');
    await settled(page);
    expect(loads).toBeLessThan(6);
  });
});

describe('going to a page', () => {
  it('loads it again when it is pressed while it is open, or left and opened again, on a desktop', async () => {
    const desktop = await openBrowser(DESKTOP, '/places', withoutChanges);
    const side = (name: string) => desktop.locator('.side').getByRole('link', { name, exact: true });
    await running.add({ type: 'bin', name: 'First crate', parent: shelf.id });
    await side('Places').click();
    await shows(desktop, 'First crate', '.pane-list');
    await shows(desktop, 'First crate', '.pane-tree');

    await side('History').click();
    await shows(desktop, 'First crate', '.pane-list[aria-label="History"]');
    await running.add({ type: 'bin', name: 'Second crate', parent: shelf.id });
    await side('Places').click();
    await shows(desktop, 'Second crate', '.pane-list');

    const count = Promise.withResolvers<Route>();
    await desktop.route('**/api/overview', count.resolve, { times: 1 });
    await side('Count').click();
    const pending = await count.promise;
    const before = await pending.fetch();
    await running.add({ type: 'bin', name: 'Third crate', parent: shelf.id });
    await desktop.goBack();
    await shows(desktop, 'Third crate', '.pane-list[aria-label="Places"]');
    const old = desktop.waitForResponse((reply) => reply.request() === pending.request());
    await pending.fulfill({ response: before });
    await old;
    await desktop.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))');
    await shows(desktop, 'Third crate', '.pane-list[aria-label="Places"]');
  });

  it('loads it again when its tab is pressed while it is open, on a phone', async () => {
    const phone = await openBrowser(PHONE, '/places', withoutChanges);
    await running.add({ type: 'bin', name: 'First crate', parent: shelf.id });
    await phone.locator('.tabs').getByRole('link', { name: 'Places' }).click();
    await shows(phone, 'First crate', 'main');
  });

  it('loads it again when the focus comes back to the window', async () => {
    const desktop = await openBrowser(DESKTOP, '/places', withoutChanges);
    await running.add({ type: 'bin', name: 'First crate', parent: shelf.id });
    await desktop.evaluate("dispatchEvent(new Event('focus'))");
    await shows(desktop, 'First crate', '.pane-list');
  });
});
