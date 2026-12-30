import type { Page } from 'playwright-core';
import { setInsets } from '@aislop/frontend/shots/contact';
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

it.each([[669, 951, 82], [1280, 800, 0]] as const)('keeps Apply reachable after scrolling at %i × %i', async (width, height, top) => {
  const extras: Thing[] = [];
  for (let i = 0; i < 12; i++) extras.push(await app.running.add({ name: `Kit ${i}` }));
  await app.running.db.transaction(db => propose({ db, userId: 1, now: Date.now() }, extras.map(({ id, name }) => ({
    thing: id, kind: 'name', value: `Repair ${name}`, source: 'Rack photo',
  }))));
  await page.setViewportSize({ width, height });
  if (top) await page.addInitScript('Object.defineProperty(navigator, "standalone", { value: true })');
  await setInsets(page, { top, bottom: top ? 34 : 0 });
  await page.goto('/suggestions');
  await page.getByRole('checkbox').nth(0).check();
  await page.getByRole('checkbox').nth(1).check();
  const main = page.locator('main');
  const header = page.locator('.suggestion-head');
  const resting = (await header.boundingBox())!.y;
  if (top) await page.evaluate('scrollTo(0, 400)');
  else await main.evaluate(el => { el.scrollTop = 400; });
  await expect.poll(() => top ? page.evaluate<number>('scrollY') : main.evaluate(el => el.scrollTop)).toBeGreaterThan(300);
  const edge = top || (await main.boundingBox())!.y;
  await expect.poll(async () => (await header.boundingBox())?.y).toBeCloseTo(resting, 0);
  const apply = button('Apply 2');
  expect((await apply.boundingBox())!.y).toBeGreaterThanOrEqual(edge);
  await apply.click();
  await page.getByText('Applied 2 suggestions.').waitFor();
  await button('Undo').click();
  await expect.poll(() => page.getByRole('checkbox').count()).toBe(15);
});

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
