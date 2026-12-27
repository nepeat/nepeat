import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { tagOf } from './helpers.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 } });
});

afterEach(async () => {
  await page?.close();
  await app?.close();
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const tab = (name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true });

async function resumeUnnamedAdd() {
  await page.goto('/new');
  await page.route('**/api/things', async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await button('Add').click();
  await page.getByText(/^No connection/).waitFor();
  const saved = await app.running.newest();
  await tab('Find').click();
  await tab('Add').click();
  return saved;
}

it('retries the same unnamed asset after leaving Add without an answer', async () => {
  const saved = await resumeUnnamedAdd();
  await button('Add').click();
  await page.waitForURL(/\/itm-/);
  expect(await app.running.search('Asset')).toHaveLength(1);
  expect(new URL(page.url()).pathname).toBe(`/${saved.code}`);

  await tab('Add').click();
  await button('Add').click();
  await page.waitForURL(/\/itm-/);
  expect(await app.running.search('Asset')).toHaveLength(2);
});

it('starts a new unnamed asset instead when asked to start over', async () => {
  await resumeUnnamedAdd();
  await page.getByText('Try Add again to check whether the last save went through.').waitFor();
  await button('Start over').click();
  await button('Add').click();
  await page.waitForURL(/\/itm-/);
  expect(await app.running.search('Asset')).toHaveLength(2);
});

it('keeps the name and serial number when choosing a bin in the New item dialog', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Toolbox' });
  await page.goto('/stow');
  await button('New item').click();
  const dialog = page.getByRole('dialog', { name: 'New item' });
  const name = dialog.getByLabel('Name', { exact: true });
  const serial = dialog.getByLabel('Serial number', { exact: true });
  await name.fill('Cable tester');
  await serial.fill('TEST-047');
  await button('Change').click();
  await dialog.getByRole('list', { name: 'Places' }).getByText(tagOf(bin)).click();
  expect([await name.inputValue(), await serial.inputValue()]).toEqual(['Cable tester', 'TEST-047']);
  await button('Add').click();
  await dialog.waitFor({ state: 'detached' });
  expect(await app.running.newest()).toMatchObject({ name: 'Cable tester', serialNumber: 'TEST-047', parent: bin.id });
});

it('changes only the kind if it no longer fits in the chosen place', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Toolbox' });
  await page.goto('/new?as=location');
  const name = page.getByLabel('Name', { exact: true });
  await name.fill('Dock');
  await button('Change').click();
  await page.getByRole('list', { name: 'Places' }).getByText(tagOf(bin)).click();
  expect(await page.getByRole('radio', { name: 'Asset' }).isChecked()).toBe(true);
  expect(await name.inputValue()).toBe('Dock');
});
