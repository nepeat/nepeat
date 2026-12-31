import type { Page } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';

const LOW = '**/api/things?list=low';
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  await app.running.add({ type: 'consumable', name: 'Flour', level: 'low' });
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 } });
});
afterEach(async () => {
  await page.close();
  await app.close();
});

/** Answers the next request with what is right now, but only once it is released. */
async function hold(address: string) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let asked = 0;
  await page.route(address, async (route) => {
    asked++;
    const response = await route.fetch();
    await released;
    await route.fulfill({ response });
  }, { times: 1 });
  return { release, wasAsked: () => expect.poll(() => asked).toBe(1) };
}
const row = (name: string) => page.locator('main .row', { hasText: name });
const tell = (event: 'saved' | 'returned') => page.evaluate(`dispatchEvent(new Event('binventory:${event}'))`);

async function openTwice() {
  await page.goto('/');
  const list = page.locator('main a[href="/list/low"]');
  await list.click();
  await row('Flour').waitFor();
  await page.goBack();
  await list.waitFor();
  return { again: () => list.click() };
}

it('shows a list that was open before at once, and then what is new in it', async () => {
  // A connection that comes up late says that something may have changed, and then this list has to wait for its answer.
  await page.routeWebSocket(/api\/changes/, (socket) => socket.close());
  await page.clock.install();
  const { again } = await openTwice();
  await page.clock.fastForward(1100);
  await app.running.add({ type: 'consumable', name: 'Rice', level: 'low' });
  const { release, wasAsked } = await hold(LOW);
  await again();
  await row('Flour').waitFor();
  await wasAsked();
  expect(await row('Rice').count()).toBe(0);
  release();
  await row('Rice').waitFor();
});

it.each(['saved', 'returned'] as const)('shows nothing from before a change that was %s', async (event) => {
  const { again } = await openTwice();
  await tell(event);
  const { release, wasAsked } = await hold(LOW);
  await again();
  await wasAsked();
  await page.waitForTimeout(200);
  expect(await row('Flour').count()).toBe(0);
  release();
  await row('Flour').waitFor();
});

it('does not take an answer that was asked for before a change', async () => {
  const { release, wasAsked } = await hold(LOW);
  await page.goto('/list/low');
  await wasAsked();
  await app.running.add({ type: 'consumable', name: 'Rice', level: 'low' });
  await row('Rice').waitFor();
  release();
  await page.waitForTimeout(300);
  expect(await row('Rice').count()).toBe(1);
});

it('keeps what it shows while the connection is gone, without a word', async () => {
  await page.goto('/list/low');
  await row('Flour').waitFor();
  await page.route(LOW, (route) => route.abort());
  await tell('returned');
  await page.waitForTimeout(300);
  expect(await row('Flour').count()).toBe(1);
  expect(await page.getByRole('alert').count()).toBe(0);
});

it.each(['a slow answer', 'a failed one'])('shows nothing from before a change on returning during %s', async (kind) => {
  const { again } = await openTwice();
  await again();
  await row('Flour').waitFor();
  await page.waitForTimeout(1100);
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let asked = 0;
  await page.route(LOW, async (route) => {
    if (++asked === 1 && kind === 'a failed one') return route.abort();
    await released;
    await route.fulfill({ json: { rows: [], total: 0 } });
  });
  await tell('saved');
  await expect.poll(() => asked).toBe(1);
  await page.goBack();
  await page.locator('main a[href="/list/low"]').waitFor();
  await page.waitForTimeout(200);
  await again();
  await page.waitForTimeout(250);
  expect(await row('Flour').count()).toBe(0);
  release();
  await page.getByText('Nothing here right now.').waitFor();
});

describe('older history', () => {
  const OLDER = '**/api/history?before=*';
  const events = () => page.locator('main .history li');
  beforeEach(async () => {
    for (let index = 0; index < 54; index++) await app.running.add({ name: `Cable ${index}` });
    await page.goto('/history');
    await events().nth(49).waitFor();
    await page.waitForTimeout(300);
  });

  it('opens also when something changes while it is loaded', async () => {
    const { release, wasAsked } = await hold(OLDER);
    await page.getByText('Show older').click();
    await wasAsked();
    await tell('returned');
    await page.waitForTimeout(200);
    release();
    await expect.poll(() => events().count()).toBe(55);
    expect(await page.locator('main [role=alert]').count()).toBe(0);
  });

  it('is not asked for again after leaving it', async () => {
    let asked = 0;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route(OLDER, async (route) => {
      asked++;
      await released;
      await route.continue().catch(() => undefined);
    });
    await page.getByText('Show older').click();
    await expect.poll(() => asked).toBe(1);
    await page.getByLabel('Filter history').selectOption('added');
    await page.waitForURL('**/history?activity=added');
    await events().nth(49).waitFor();
    await tell('returned');
    await expect.poll(() => page.getByText('Show older').isEnabled()).toBe(true);
    expect(asked).toBe(1);
    release();
  });

  it('says that it could not be loaded only where that was asked', async () => {
    await page.route(OLDER, (route) => route.abort(), { times: 1 });
    await page.getByText('Show older').click();
    await page.getByText('No connection.', { exact: true }).waitFor();
    await page.getByLabel('Filter history').selectOption('moves');
    await page.getByText('No activity here yet.').waitFor();
    expect(await page.locator('main [role=alert]').count()).toBe(0);
  });
});

it('keeps the numbers beside the page when they cannot be loaded for the next one', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const low = page.locator('.side nav a[href="/list/low"] b');
  await low.waitFor();
  await page.waitForTimeout(300);
  let asked = 0;
  await page.route('**/api/overview', (route) => (++asked < 3 ? route.abort() : route.continue()));
  await page.locator('.side a[href="/places"]').click();
  await expect.poll(() => asked).toBe(1);
  await page.waitForTimeout(300);
  expect(await low.allInnerTexts()).toEqual(['1']);
  await expect.poll(() => asked).toBe(3);
});

it('does not bring back what was deleted when the connection is lost after that', async () => {
  await page.routeWebSocket(/api\/changes/, () => {});
  const card = { vendor: 'Sample', name: 'Network card', model: 'NC-2', partNumbers: ['0ABCDE'] };
  const { id } = await (await app.running.send('POST', '/api/products', card)).json() as { id: number };
  await page.goto(`/types/${id}`);
  const edit = page.getByRole('link', { name: 'Edit', exact: true });
  await edit.waitFor();
  await page.waitForLoadState('networkidle');
  await app.running.send('DELETE', `/api/products/${id}`);
  await tell('returned');
  await edit.waitFor({ state: 'detached' });
  await page.route(`**/api/products/${id}`, (route) => route.abort());
  await tell('returned');
  await page.getByText('No connection.', { exact: true }).waitFor();
  expect(await edit.count()).toBe(0);
});

describe('an action on the page of a thing', () => {
  const take = () => page.getByRole('button', { name: 'Take 1', exact: true });
  const open = async () => {
    await page.routeWebSocket(/api\/changes/, () => {});
    const tape = await app.running.add({ name: 'Tape', type: 'consumable', quantity: 8 });
    await page.goto(`/${tape.code}`);
    await take().waitFor();
    await page.waitForLoadState('networkidle');
    return tape;
  };

  it('is not offered again before its result is shown, also when something else changes meanwhile', async () => {
    const { code } = await open();
    let asked = 0;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route(`**/api/things/${code}*`, async (route) => {
      asked++;
      await released;
      await route.continue().catch(() => undefined);
    });
    await take().click();
    await expect.poll(() => asked).toBe(1);
    await tell('returned');
    await expect.poll(() => asked).toBe(2);
    await page.waitForTimeout(200);
    expect(await take().isDisabled()).toBe(true);
    release();
    await expect.poll(() => take().isEnabled()).toBe(true);
    expect((await app.running.thing(code)).quantity).toBe(7);
    await page.locator('main').getByText(/\b7\b/).first().waitFor();
  });

  it('is shown as soon as it can be loaded again, and does not wait for that', async () => {
    const { code } = await open();
    await page.route(`**/api/things/${code}*`, (route) => route.abort(), { times: 2 });
    await take().click();
    await expect.poll(() => take().isEnabled(), { timeout: 400 }).toBe(true);
    await page.locator('main').getByText(/\b7\b/).first().waitFor();
  });

  it('is offered again when more of the history was opened while it was sent', async () => {
    const { code, id } = await open();
    await app.running.db.run(`WITH RECURSIVE batch(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM batch WHERE n < ?)
      INSERT INTO events (at, actor, type, thing_id) SELECT 1, 1, 'added', ? FROM batch`, 350, id);
    await page.reload();
    await page.getByText('300 of 351 shown').waitFor();
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/things/*/pick', async (route) => {
      await released;
      await route.continue();
    });
    await take().click();
    await page.getByRole('button', { name: 'Show 51 more', exact: true }).click();
    await page.getByText('351 of 351 shown').waitFor();
    release();
    await page.getByText('352 of 352 shown').waitFor();
    await expect.poll(() => take().isEnabled()).toBe(true);
    expect((await app.running.thing(code)).quantity).toBe(7);
  });

  it('is shown after two that wait for the same answer and lose it', async () => {
    await page.routeWebSocket(/api\/changes/, () => {});
    const { code } = await app.running.add({ name: 'Notes', oneOffKind: 'Manual' });
    await page.goto(`/${code}`);
    const scanned = page.getByRole('button', { name: 'Scanned', exact: true });
    const use = page.getByRole('button', { name: 'Mark in use', exact: true });
    await use.waitFor();
    await page.waitForLoadState('networkidle');
    let asked = 0;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route(`**/api/things/${code}`, async (route) => {
      const mine = ++asked;
      if (mine <= 2) await released;
      await (mine === 3 ? route.continue() : route.abort()).catch(() => undefined);
    });
    await scanned.click();
    await expect.poll(() => asked).toBe(1);
    await use.click();
    await expect.poll(() => asked).toBe(2);
    release();
    await use.waitFor({ state: 'detached' });
    expect(await scanned.getAttribute('aria-pressed')).toBe('true');
  });
});

it('takes back that it could not load once it could, also when nothing is new', async () => {
  await page.routeWebSocket(/api\/changes/, () => {});
  await page.clock.install();
  await page.goto('/pace');
  await page.locator('.pace-totals').waitFor();
  await page.waitForLoadState('networkidle');
  await page.route('**/api/pace*', (route) => route.abort());
  await page.clock.runFor(60_000);
  await page.getByText('No connection.', { exact: true }).waitFor();
  await page.unroute('**/api/pace*');
  await tell('returned');
  await page.getByText('No connection.', { exact: true }).waitFor({ state: 'detached' });
});

it('asks for the households of the person once, and not with every page', async () => {
  let asked = 0;
  page.on('request', (request) => { if (request.url().endsWith('/api/session')) asked++; });
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  const before = asked;
  await page.locator('main a[href="/list/low"]').click();
  await row('Flour').waitFor();
  await page.goBack();
  await page.locator('main a[href="/list/low"]').waitFor();
  await page.waitForLoadState('networkidle');
  expect(asked).toBe(before);
});
