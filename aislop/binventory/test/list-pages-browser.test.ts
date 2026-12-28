import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { FIRST, inHousehold } from '../src/server/households.js';
import { PAGES_HEADER, type Page as Result } from '../src/shared/pages.js';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { labelFor, queue500More, readJobs } from './printing.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
const batch = 'WITH RECURSIVE batch(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM batch WHERE n < ?)';
const id = "replace(replace(CAST(n + 20000 AS TEXT), '0', 'a'), '1', 'b') || 'xaaaaaaaaaaaaaaaaaaaa'";

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 } });
});
afterEach(async () => {
  await page.close();
  await app.close();
});

function add(count: number) {
  const { db } = app.running;
  const code = db.kind === 'postgres' ? 'code' : 'old_code';
  return db.run(
    `${batch} INSERT INTO things (id, ${code}, type, name, one_off_kind, portable, created_at, last_seen_at)
     SELECT ${id}, 'ITM-' || (10000 + n), 'asset', 'Journal ' || n, 'Notebook', 1, 1, 1 FROM batch`, count,
  );
}
const button = (name: string) => page.getByRole('button', { name, exact: true });
const rows = () => page.locator('.rows .row');
const shown = (count: number, total: number) => page.getByText(`${count} of ${total} shown`, { exact: true }).waitFor();

it('renders only the first 300 of a large list and recovers after a failed expansion', async () => {
  await add(9465);
  await page.goto('/list/to_scan');
  await shown(300, 9465);
  expect(await rows().count()).toBe(300);
  let offline = true;
  await page.route('**/api/things?list=to_scan', (route) => offline && route.request().headers()[PAGES_HEADER] === '2'
    ? route.fulfill({ status: 503, json: { error: 'Try again' } })
    : route.continue());
  const refresh = page.waitForResponse('**/api/things?list=to_scan');
  await page.evaluate(`dispatchEvent(new Event('binventory:returned'))`);
  expect((await refresh).ok()).toBe(true);
  await button('Show 300 more').click();
  await page.getByRole('alert').getByText('Try again').waitFor();
  await shown(300, 9465);
  offline = false;
  await button('Show 300 more').click();
  await shown(600, 9465);
  expect(await rows().count()).toBe(600);
});

it('selects only the visible rows and restores an expanded list on Back', async () => {
  await add(437);
  await page.goto('/list/to_scan');
  await shown(300, 437);
  expect(await rows().count()).toBe(300);
  await button('Select items').click();
  await button('Select all 300').click();
  await page.getByText('300 of 437 selected').waitFor();
  expect(await page.locator('dialog input:checked').count()).toBe(300);
  await button('Cancel').click();
  await button('Show 137 more').click();
  await shown(437, 437);
  const row = rows().nth(405);
  await row.scrollIntoViewIfNeeded();
  const top = await row.evaluate((element) => element.getBoundingClientRect().top);
  const href = await row.getAttribute('href');
  await row.click();
  await page.waitForURL(`**${href}`);
  await page.goBack();
  await shown(437, 437);
  expect(await row.getAttribute('href')).toBe(href);
  await expect.poll(() => row.evaluate((element) => element.getBoundingClientRect().top)).toBeCloseTo(top, 0);
  await button('Select items').click();
  await button('Select all 437').click();
  expect(await page.locator('dialog input:checked').count()).toBe(437);
}, 30_000);

it('keeps the same ordering as Home when an unseen row becomes the newest during a load', async () => {
  await add(607);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.locator('a[href="/list/to_scan"]').getByText('Show all 607').click();
  await shown(300, 607);
  const { db } = app.running;
  const ids = await db.all<{ id: string }>('SELECT id FROM things ORDER BY id DESC');
  const changed = ids.pop()!;
  await page.route('**/api/things?list=to_scan', async (route) => {
    if (route.request().headers()[PAGES_HEADER] === '2') {
      await inHousehold(FIRST, () => db.run('UPDATE things SET last_seen_at = 10 WHERE id = ?', changed.id));
    }
    await route.continue();
  });
  await button('Show 300 more').click();
  await shown(600, 607);
  await button('Show 7 more').click();
  await shown(607, 607);
  const codes = await rows().evaluateAll((links) => links.map((link) => link.getAttribute('href')?.split('?')[0]));
  expect(codes).toEqual([changed, ...ids].map(({ id }) => `/itm-${id.slice(0, 6)}`));
  await rows().last().click();
  await page.locator('.pane-list [aria-current=true]').waitFor();
  await page.goBack();
  await shown(607, 607);
}, 30_000);

it('pages regular, kind and picker searches, resetting only for a different query', async () => {
  await add(301);
  await page.goto('/?q=Journal');
  await shown(300, 301);
  await button('Show 1 more').click();
  await shown(301, 301);
  await page.getByRole('searchbox').fill('Notebook');
  await shown(300, 301);
  await page.goto('/scan');
  await page.locator('.picker input[type=text]').fill('Journal');
  await shown(300, 301);
  await button('Show 1 more').click();
  await shown(301, 301);
  await rows().last().click();
  await page.getByRole('link', { name: 'Edit' }).waitFor();
  await page.goBack();
  await shown(301, 301);
  const result = await app.running.request('/api/search?q=Journal&oneOffs', { headers: { [PAGES_HEADER]: '1' } });
  const { rows: matches, total } = await result.json() as Result<Thing>;
  expect([matches.length, total]).toEqual([300, 301]);
  const invalid = await app.running.request('/api/things?list=to_scan', { headers: { [PAGES_HEADER]: '-1' } });
  expect(invalid.status).toBe(400);
}, 30_000);

it('makes the last hint, order, individual history entry and sent label reachable', async () => {
  const { db, add, send } = app.running;
  const box = await add({ type: 'bin', name: 'Shelf box' });
  await db.run(`${batch} INSERT INTO orders (seller, created_at) SELECT 'Shop ' || n, 1 FROM batch`, 301);
  await db.run(`${batch} INSERT INTO events (at, actor, type, thing_id) SELECT 1, 1, 'added', ? FROM batch`, 300, box.id);
  await db.run(`${batch} INSERT INTO things (id, type, name, portable, created_at, last_seen_at)
    SELECT ${id}, 'bin', 'Bin ' || n, 1, 1, 1 FROM batch`, 300);
  await db.run(`INSERT INTO place_hints (thing_id, revision, note, empty, at, actor)
    SELECT id, id, 'Paperclips', 0, 1, 1 FROM things`);
  for (const [path, selector] of [['/?q=Paperclips', '.hint-path'], ['/orders', '.orders li'], [`/${box.code}`, '.history li']] as const) {
    await page.goto(path);
    await shown(300, 301);
    await button('Show 1 more').click();
    await shown(301, 301);
    expect(await page.locator(selector).count()).toBe(301);
  }
  await send('POST', '/api/print/jobs', labelFor(box.id, 42));
  await queue500More(app.running, (await readJobs(app.running))[0]!.id);
  await page.goto('/printer');
  await shown(300, 501);
  await button('Show 201 more').click();
  await shown(501, 501);
  expect(await page.locator('.jobs > li').count()).toBe(501);
}, 30_000);

it('keeps the short history preview on a bin and offers its remaining events', async () => {
  const box = await app.running.add({ type: 'bin', name: 'Radio box' });
  await app.running.db.run(`${batch} INSERT INTO events (at, actor, type, thing_id) SELECT 1, 1, 'added', ? FROM batch`, 24, box.id);
  await page.goto(`/${box.code}`);
  await shown(20, 25);
  expect(await page.locator('.history li').count()).toBe(20);
  await button('Show 5 more').click();
  await expect.poll(() => page.locator('.history li').count()).toBe(25);
});
