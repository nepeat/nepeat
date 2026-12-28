import type { Page, Route } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { openChromium } from './browser-app.js';
import { serveScanApp, visitScanner } from './scan-browser-fixture.js';
import { typeLikeScanner } from './scanner.js';

let app: Awaited<ReturnType<typeof serveScanApp>>;
let page: Page;

beforeEach(async () => {
  app = await serveScanApp(inject('site'));
  const browser = await openChromium();
  page = await browser.newPage({ baseURL: app.address, viewport: { width: 390, height: 844 } });
});
afterEach(async () => {
  await page?.close();
  await app?.close();
});

const scan = (code: string) => typeLikeScanner(page, `${code}\n`);
const tick = (name: string) => page.getByRole('checkbox', { name });
const count = () => visitScanner(page, `/count/${app.bin.code}`);

async function hold(path: string, start: () => Promise<void>) {
  const pending = Promise.withResolvers<Route>();
  await page.route(path, pending.resolve, { times: 1 });
  await start();
  return pending.promise;
}

it('clears a pending destination or partial search without moving anything or losing the source', async () => {
  const tool = await app.running.add({ name: 'Pliers', parent: app.shelf.id });
  await visitScanner(page, `/move?from=${tool.code}`);
  const field = page.getByLabel('Code or name of the new place');
  await field.waitFor();
  const pending = await hold('**/api/search*', async () => {
    await field.fill(app.bin.code);
    await field.press('Enter');
  });
  const clear = page.getByRole('button', { name: 'Clear search' });
  await clear.click();
  await pending.continue();
  await (await pending.request().response())!.finished();
  expect(await field.inputValue()).toBe('');
  expect(await field.evaluate((node) => node === node.ownerDocument.activeElement)).toBe(true);
  await field.fill('Tot');
  const row = page.locator('.matches .row').first();
  await row.waitFor();
  await row.press('Escape');
  await row.waitFor({ state: 'hidden' });
  expect(await field.inputValue()).toBe('');
  expect((await app.running.thing(tool.code)).parent).toBe(app.shelf.id);
});

it('looks up the next code at once after a slow lookup was cleared', async () => {
  const drill = await app.running.add({ name: 'Drill', parent: app.shelf.id });
  await visitScanner(page, '/scan');
  const field = page.getByLabel('Code, name or serial');
  const pending = await hold('**/api/search*', async () => {
    await field.fill(app.bin.code);
    await field.press('Enter');
  });
  await page.getByRole('button', { name: 'Clear search' }).click();
  await field.fill(drill.code);
  await field.press('Enter');
  await page.waitForURL(`**/${drill.code}`);
  await pending.abort();
});

it('draws the whole focus ring around a lookup that can be cleared', async () => {
  await visitScanner(page, '/scan');
  const field = page.getByLabel('Code, name or serial');
  await field.fill('Tot');
  await page.locator('.matches .row').first().waitFor();
  const { x, y, width, height } = (await field.boundingBox())!;
  const colorAt = (left: number) => page.screenshot({ clip: { x: Math.round(left), y: Math.round(y + height / 2), width: 1, height: 1 } });
  const offset = await field.evaluate((input) => {
    const { outlineOffset, outlineWidth } = input.ownerDocument.defaultView!.getComputedStyle(input);
    return parseFloat(outlineOffset) + parseFloat(outlineWidth) / 2;
  });
  expect((await colorAt(x + width + offset - 0.5)).equals(await colorAt(x - offset - 0.5))).toBe(true);
});

it.each(['a scan', 'Allow it'])('discards a pending destination when asked to move something else during %s', async (action) => {
  const drill = await app.running.add({ name: 'Drill', parent: app.shelf.id });
  const pliers = await app.running.add({ name: 'Pliers', parent: app.shelf.id });
  const moves: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/move')) moves.push(request.url());
  });
  await visitScanner(page, '/move');
  await scan(drill.code);
  const reset = page.getByRole('button', { name: 'Move something else' });
  await reset.waitFor();
  if (action === 'Allow it') await scan(pliers.code);
  const destination = action === 'Allow it'
    ? await hold(`**/api/things/${pliers.id}`, () => page.getByRole('button', { name: 'Allow it for Pliers' }).click())
    : await hold('**/api/search*', () => scan(app.bin.code));
  await reset.click();
  await destination.continue();
  await (await destination.request().response())!.finished();
  await scan(pliers.code);
  await page.locator('.moving').getByText('Pliers').waitFor();
  expect(moves).toEqual([]);
  expect((await app.running.thing(drill.code)).parent).toBe(app.shelf.id);
});

it('keeps manual ticks and unticks made during a count scan, even after reloading', async () => {
  const drill = await app.running.add({ name: 'Drill', parent: app.bin.id });
  await app.running.add({ name: 'Pliers', parent: app.bin.id });
  const extra = await app.running.add({ name: 'Foil', parent: app.shelf.id });
  await count();
  await scan(extra.code);
  await tick('Foil').waitFor();
  const lookup = await hold('**/api/search*', () => scan(drill.code));
  await tick('Pliers').check();
  await tick('Foil').click();
  await tick('Foil').waitFor({ state: 'detached' });
  await lookup.continue();
  await page.getByText(/^Ticked Drill/).waitFor();
  expect(await tick('Pliers').isChecked()).toBe(true);
  expect(await tick('Foil').count()).toBe(0);
  await page.reload();
  await page.getByRole('button', { name: 'Compare (2 ticked)' }).click();
  await page.getByText('2 confirmed here.').waitFor();
  await page.getByText('Everything is where it should be.').waitFor();
});

it('counts an item only once if it was ticked by hand during its scan', async () => {
  const drill = await app.running.add({ name: 'Drill', parent: app.bin.id });
  await count();
  const lookup = await hold('**/api/search*', () => scan(drill.code));
  await tick('Drill').check();
  await lookup.continue();
  await page.getByText(/^Ticked Drill/).waitFor();
  expect(await page.locator('.sticky').innerText()).toBe('Compare (1 ticked)');
});

it('keeps a manual tick and a scanned extra when Add as new finishes', async () => {
  await app.running.add({ name: 'Pliers', parent: app.bin.id });
  const extra = await app.running.add({ name: 'Foil', parent: app.shelf.id });
  await count();
  await scan(extra.code);
  await tick('Foil').waitFor();
  await page.getByRole('textbox', { name: 'Code or name of what is here' }).fill('Drill');
  const create = await hold('**/api/things', () => page.getByRole('button', { name: 'Add “Drill” as new' }).click());
  await tick('Pliers').check();
  await create.continue();
  await tick('Drill').waitFor();
  expect(await tick('Pliers').isChecked()).toBe(true);
  await page.reload();
  await page.getByRole('button', { name: 'Compare (3 ticked)' }).click();
  await page.getByText('2 confirmed here.').waitFor();
  await page.getByRole('heading', { name: 'Will be moved here (1)' }).waitFor();
  expect(await page.locator('.changes').innerText()).toContain('Foil');
});
