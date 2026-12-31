import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { propose } from '../src/server/suggestions.js';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let bin: Thing;
const button = (name: string) => page.getByRole('button', { name, exact: true });

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
  const room = await app.running.add({ type: 'location', name: 'Workshop' });
  bin = await app.running.add({ type: 'bin', name: 'Adapter pouch', parent: room.id });
  await app.running.add({ name: 'Short lead', parent: bin.id });
});

afterEach(async () => {
  await page.close();
  await app.close();
});

it('shows the first item above the tabs and puts the other bin actions in More', async () => {
  await page.goto(`/${bin.id}`);
  const item = page.locator('main .rows').getByText('Short lead').first();
  await item.waitFor();
  await page.evaluate('document.fonts.ready');
  const box = (await item.boundingBox())!;
  expect(box.y + box.height).toBeLessThan((await page.locator('.tabs').boundingBox())!.y);
  expect(await page.locator('main > .buttons').first().locator('a,button').allTextContents()).toEqual(['Stow here', 'New item', 'Count', 'Move']);
  await button('More').tap();
  const menu = page.locator('.more-pages');
  for (const action of ['Photo of contents', 'Split bin', 'Make an organizer', 'Lend to a friend', 'Print', 'Edit', 'Add to pick list']) {
    expect(await menu.getByText(action, { exact: true }).isVisible(), action).toBe(true);
  }
  await button('Add to pick list').tap();
  await page.getByRole('dialog').waitFor();
  expect(await menu.isVisible()).toBe(false);
});

it('floats the new item link above the tabs briefly', async () => {
  await page.clock.install();
  await page.goto(`/${bin.code}`);
  await button('New item').tap();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Red cord');
  await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).tap();
  const notice = page.getByText(/is in here now/);
  await notice.waitFor();
  expect(await page.locator('.moved a').allTextContents()).toEqual([expect.stringContaining('Red cord')]);
  const box = (await notice.boundingBox())!;
  expect(box.y + box.height).toBeLessThan((await page.locator('.tabs').boundingBox())!.y);
  await page.clock.fastForward(6000);
  expect(await notice.isVisible()).toBe(false);
  await button('New item').tap();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Blue cord');
  await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).tap();
  await page.locator('.moved a').tap();
  await page.getByRole('heading', { name: 'Blue cord' }).waitFor();
  expect(await notice.isVisible()).toBe(false);
});

it('keeps critical notes above the actions and suggestions below the contents', async () => {
  const kit = await app.running.add({ type: 'bin', name: 'Travel kit', notes: [{ critical: true, text: 'Keep dry' }] });
  await app.running.add({ name: 'Spare lead', parent: kit.id });
  await app.running.db.transaction(db => propose({ db, userId: 1, now: Date.now() }, [
    { source: 'Rack photo', thing: kit.id, kind: 'name', value: 'Travel cables' },
  ]));
  await page.goto(`/${kit.code}`);
  const warning = (await page.getByText('Keep dry', { exact: true }).first().boundingBox())!;
  const action = (await button('New item').boundingBox())!;
  const contents = (await page.locator('main .rows').getByText('Spare lead').first().boundingBox())!;
  const suggestion = (await page.locator('.suggestion-row').boundingBox())!;
  expect(warning.y + warning.height).toBeLessThan(action.y);
  expect(contents.y + contents.height).toBeLessThan(suggestion.y);
});

it('puts stow matches ahead of the choices for new items', async () => {
  await page.goto(`/stow/${bin.code}`);
  const field = page.getByLabel('What are you putting in?');
  await field.fill('Short lead');
  const match = page.getByRole('list', { name: 'Matches' });
  await match.waitFor();
  expect((await field.boundingBox())!.y).toBeLessThan(170);
  expect((await match.boundingBox())!.y).toBeLessThan((await button('New item').boundingBox())!.y);
});

it('gives Home names the available width before showing their tags', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  const name = page.locator('.panel .history a .words', { hasText: 'Short lead' }).first();
  await name.waitFor();
  await page.evaluate('document.fonts.ready');
  expect(await name.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
});

it('keeps the short route in place pickers and the full route in the accessible name', async () => {
  let parent = bin.id;
  for (const name of ['Connectors', 'Spare parts', 'Blue tray']) {
    parent = (await app.running.add({ type: 'bin', name, parent })).id;
  }
  await page.goto('/stow');
  const row = page.getByRole('list', { name: 'Places' }).getByRole('button', { name: /Blue tray.*Workshop/ });
  await row.waitFor();
  expect((await row.boundingBox())!.height).toBeLessThan(130);
  expect(await row.locator('.search-path').textContent()).toContain('Spare parts');
});

it('wraps the history sentence to two lines on the opened phone', async () => {
  const holder = await app.running.add({ type: 'bin', name: 'Electrical components and accessories' });
  await app.running.add({ name: 'Extension cord', parent: holder.id });
  await page.setViewportSize({ width: 669, height: 867 });
  await page.goto('/history');
  const event = page.locator('.history li > span').filter({ hasText: 'Added to Electrical components' }).first();
  await event.waitFor();
  await page.evaluate('document.fonts.ready');
  expect((await event.boundingBox())!.height).toBeGreaterThan(30);
  expect(await event.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
});
