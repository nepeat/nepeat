import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { propose } from '../src/server/suggestions.js';
import type { Thing } from '../src/shared/types.js';
import { drawnLabel, openChromium, serveBrowserApp } from './browser-app.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let bin: Thing;

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  bin = await app.running.add({ type: 'bin', name: 'Toolkit' });
  const source = 'Rack photo';
  const thing = bin.id;
  await app.running.db.transaction(db => propose({ db, userId: 1, now: Date.now() }, [
    { source, thing, kind: 'name', value: 'Adapters' },
    { source, thing, kind: 'bin', value: { binColor: 'blue' } },
    { source, thing, kind: 'label', value: 'illegible' },
  ]));
  page = await (await openChromium()).newPage({ baseURL: app.address });
});

afterEach(async () => {
  await page.close();
  await app.close();
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const row = (text: string) => page.locator('.suggestion-row').filter({ hasText: text });

it('skips and undoes on the bin, then takes two changes from Home without sending a label', async () => {
  await page.setViewportSize({ width: 382, height: 580 });
  await page.goto(`/${bin.code}`);
  await row('Adapters').getByText('Skip').click();
  await row('Adapters').waitFor({ state: 'detached' });
  await button('Undo').click();
  await row('Adapters').waitFor();
  await page.goto('/');
  await page.getByRole('link', { name: 'Suggestions 3' }).click();
  await row('Adapters').getByRole('checkbox').check();
  await row('blue').getByRole('checkbox').check();
  await button('Apply 2').click();
  await expect.poll(() => app.running.thing(bin.id)).toMatchObject({ name: 'Adapters', binColor: 'blue' });
  await row('Hard to read').getByText('Apply').click();
  await page.waitForURL(`**/labels?codes=${bin.code}`);
  await drawnLabel(page);
  expect(await app.running.db.first('SELECT id FROM print_jobs')).toBeUndefined();
});

it('shows the count beside desktop lists only while there is work', async () => {
  await page.setViewportSize({ width: 1280, height: 880 });
  await page.goto('/');
  const link = page.getByRole('navigation', { name: 'Lists' }).getByRole('link', { name: /Suggestions/ });
  await link.click();
  await row('Adapters').getByText('Apply').click();
  await expect.poll(() => link.textContent()).toContain('2');
  await row('blue').getByText('Skip').click();
  await expect.poll(() => link.textContent()).toContain('1');
  await row('Hard to read').getByText('Skip').click();
  await page.getByText('No suggestions.', { exact: false }).waitFor();
  await link.waitFor({ state: 'detached' });
  await button('Undo').click();
  await row('Hard to read').waitFor();
});
