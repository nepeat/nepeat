import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
});

afterEach(async () => {
  await page?.close();
  await app?.close();
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const link = (name: string) => page.getByRole('link', { name, exact: true });
const heading = (name: string) => page.getByRole('heading', { name, exact: true });
const tagName = () => page.getByRole('combobox', { name: 'Tag name' });

it('creates a tag on a bin, reuses it by keyboard on an item and filters the mixed list', async () => {
  const box = await app.running.add({ type: 'bin', name: 'Cable box' });
  await page.goto(`/${box.code}`);
  await button('Add tag').tap();
  await tagName().fill('  Field & bench  ');
  await button('Create tag').tap();
  await link('Field & bench').waitFor();
  await page.goto('/new?as=asset');
  await page.getByLabel('Name', { exact: true }).fill('Pocket meter');
  await button('Choose tag').tap();
  await tagName().fill('fie');
  await page.getByRole('option', { name: 'Field & bench' }).waitFor();
  await tagName().press('ArrowDown');
  await tagName().press('Enter');
  await button('Remove tag Field & bench').waitFor();
  await button('Add').tap();
  await link('Field & bench').tap();
  await heading('Field & bench').waitFor();
  const rows = page.locator('main a.row');
  await expect.poll(() => rows.count()).toBe(2);
  await page.getByLabel('Filter tagged items').fill('meter');
  await expect.poll(() => rows.allTextContents()).toEqual([expect.stringContaining('Pocket meter')]);
  await button('Clear').tap();
  await rows.filter({ hasText: 'Cable box' }).tap();
  await button('Remove tag Field & bench').tap();
  await link('Field & bench').waitFor({ state: 'hidden' });
  await button('Undo tag change').tap();
  await link('Field & bench').waitFor();
});

it('edits only the tags that changed and manages the unused tag from Find', async () => {
  const room = await app.running.add({ type: 'location', name: 'Hall', tags: ['Keep', 'Travel'] });
  await page.goto(`/${room.code}/edit`);
  await button('Remove tag Travel').tap();
  await button('Choose tag').tap();
  await tagName().fill('  kEEp ');
  await page.getByText('Already added').waitFor();
  await tagName().fill('Gear');
  await tagName().press('Enter');
  const patch = page.waitForRequest((r) => r.method() === 'PATCH');
  await button('Save').tap();
  await link('Gear').waitFor();
  const body = (await patch).postDataJSON() as Record<string, unknown>;
  expect(body).toMatchObject({ addTags: ['Gear'], removeTags: ['Travel'] });
  expect(body).not.toHaveProperty('tags');
  await page.goto('/');
  await link('Tags').tap();
  await link('Travel Unused').tap();
  await page.getByText('Unused tag').waitFor();
  await button('Delete').tap();
  await button('Cancel').tap();
  await heading('Travel').waitFor();
  await button('Delete').tap();
  await button('Delete tag').tap();
  await heading('Tags').waitFor();
  await link('Travel Unused').waitFor({ state: 'hidden' });
  await link('Gear 1').waitFor();
});

it('confirms a household rename and undoes it on every entry from one item', async () => {
  const radio = await app.running.add({ name: 'Radio', tags: ['Outdoor'] });
  const bag = await app.running.add({ type: 'bin', name: 'Dry bag', tags: ['Outdoor'] });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await link('Tags').click();
  await link('Outdoor 2').click();
  await button('Rename').click();
  await page.getByLabel('New name').fill('Camping');
  await button('Rename for household').click();
  await heading('Camping').waitFor();
  await page.goBack();
  await heading('Tags').waitFor();
  await link('Camping 2').click();
  await page.locator('main a.row', { hasText: 'Radio' }).click();
  await link('Camping').waitFor();
  await button('Undo for household').click();
  await link('Outdoor').waitFor();
  for (const thing of [radio, bag]) expect((await app.running.thing(thing.id)).tags).toEqual(['Outdoor']);
});

it('keeps tag links on a loan without offering to change the item', async () => {
  const item = await app.running.add({ name: 'Spotlight', tags: ['Stage'] });
  const { lendVersion: version } = await app.running.detail(item.code);
  const saved = await app.running.send('POST', `/api/loans/${item.id}`, { version, borrower: 'Robin' });
  expect(saved.ok).toBe(true);
  await page.goto(`/${item.code}`);
  await link('Stage').waitFor();
  expect(await button('Add tag').count()).toBe(0);
  expect(await button('Remove tag Stage').count()).toBe(0);
  await link('Stage').tap();
  await page.locator('main a.row', { hasText: 'Spotlight' }).waitFor();
});

it('picks an existing tag on a desktop shelf form without submitting the form', async () => {
  const room = await app.running.add({ type: 'location', name: 'Store room', tags: ['Storage'] });
  await page.setViewportSize({ width: 1104, height: 800 });
  await page.goto(`/new?in=${room.code}&as=shelf`);
  await page.getByLabel('Name', { exact: true }).fill('Spare shelves');
  await button('Choose tag').click();
  await page.getByRole('option', { name: 'Storage' }).click();
  await button('Remove tag Storage').waitFor();
  await button('Add').click();
  await link('Storage').waitFor();
  await link('Storage').click();
  await page.locator('main a.row', { hasText: 'Spare shelves' }).waitFor();
});
