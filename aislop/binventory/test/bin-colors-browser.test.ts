import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { BIN_COLORS, type Thing } from '../src/shared/types.js';
import { drawnLabel, openChromium, serveBrowserApp } from './browser-app.js';

const site = inject('site');
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;

beforeEach(async () => {
  app = await serveBrowserApp(site);
  const browser = await openChromium();
  page = await browser.newPage({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
});

afterEach(async () => {
  await page.context().close();
  await app.close();
});

const colors = () => page.getByRole('group', { name: 'Bin color' });
const choose = (name: string) => colors().getByText(name, { exact: true }).tap();
const button = (name: string) => page.getByRole('button', { name, exact: true });

it('sets, changes and clears the color of a stationary split bin, but not of a slot', async () => {
  await page.goto('/new?as=bin');
  await page.getByText('Stationary', { exact: true }).tap();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Parts');
  expect(await colors().getByRole('radio', { name: 'None' }).isChecked()).toBe(true);
  await choose('Black');
  await button('Split bin').tap();
  await page.locator('.split-picker[data-bin-color="black"]').waitFor();
  await button('Add').tap();
  await page.locator('.bin-plan[data-bin-color="black"]').waitFor();
  const bin = await app.running.thing(new URL(page.url()).pathname.slice(1));
  expect(bin).toMatchObject({ name: 'Parts', binColor: 'black', portable: false });
  await page.goto(`/${bin.code}/edit`);
  expect(await colors().getByRole('radio', { name: 'Black' }).isChecked()).toBe(true);
  await choose('Clear');
  await button('Save').tap();
  await page.getByText('Changed bin color from black to clear', { exact: true }).waitFor();
  await page.locator('.bin-slot').first().tap();
  await page.getByText('Slot of a bin · Left · clear').waitFor();
  await page.getByRole('link', { name: 'Edit', exact: true }).tap();
  await button('Save').waitFor();
  expect(await colors().count()).toBe(0);
  await page.goto(`/${bin.code}/edit`);
  await choose('None');
  await button('Save').tap();
  await page.getByText('Cleared bin color (was clear)').waitFor();
  expect(await page.locator('[data-bin-color]').count()).toBe(0);
});

it('keeps the printed picture identical and offers no swatches when adding other kinds', async () => {
  await page.goto('/new?as=bin');
  const label = () => expect.poll(() => drawnLabel(page));
  await page.getByLabel('Print its label').press('Space');
  await page.getByRole('img', { name: 'Label for bin-example' }).waitFor();
  const before = await drawnLabel(page);
  await choose('Red');
  expect(await colors().getByRole('radio', { name: 'Red' }).isChecked()).toBe(true);
  // The color changes nothing that could be waited for, so another name shows that the label was drawn after it.
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  await name.fill('Parts');
  await label().not.toBe(before);
  await name.fill('');
  await label().toBe(before);
  for (const kind of ['Shelf', 'Location', 'Asset', 'Consumable']) {
    await page.getByRole('group', { name: 'What is it?' }).getByText(kind, { exact: true }).tap();
    expect(await colors().count()).toBe(0);
  }
  expect(await app.running.db.all('SELECT id FROM print_jobs')).toEqual([]);
});

it('shows a pointer even between two yellow bins, on the shelf and in the small drawing', async () => {
  const [shelf, level] = await (await app.running.send('POST', '/api/shelves', { name: 'Rack', tiers: 1 })).json() as [Thing, Thing];
  const parts = { type: 'bin', parent: level.id, binColor: 'yellow' } as const;
  const bin = await app.running.add({ ...parts, name: 'Hooks' });
  await app.running.add({ ...parts, name: 'Nails', portable: false });
  await page.goto(`/${shelf.code}?at=${bin.code}`);
  await page.locator('.rack-full .box-marked .box-pointer').waitFor();
  expect(await page.locator('.box[data-bin-color="yellow"]').count()).toBe(2);
  await page.locator('.box-marked').tap();
  await page.locator('.reach .box[data-bin-color="yellow"] .box-pointer').waitFor();
  await page.setViewportSize({ width: 951, height: 585 });
  await page.goto(`/${bin.code}`);
  await page.locator('.pane-tree [aria-current] .icon[data-bin-color="yellow"]').waitFor();
  await page.goto(`/${level.code}/edit`);
  await button('Save').waitFor();
  expect(await colors().count()).toBe(0);
});

it('gives every swatch a touch target and legible text at phone and desktop sizes', async () => {
  await page.goto('/new?as=bin');
  await colors().waitFor();
  for (const [width, height] of [[382, 580], [669, 867], [951, 585], [1104, 800]] as const) {
    await page.setViewportSize({ width, height });
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      const ratios = await colors().locator('label > span').evaluateAll((spans) => {
        const light = (color: string) => color.match(/\d+/g)!.slice(0, 3).reduce((sum, channel, index) => {
          const n = Number(channel) / 255;
          return sum + [0.2126, 0.7152, 0.0722][index]! * (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
        }, 0);
        return spans.map((span) => {
          const rect = span.getBoundingClientRect();
          const view = span.ownerDocument.defaultView!;
          if (rect.width < 44 || rect.height < 44 || rect.left < 0 || rect.right > view.innerWidth) return 0;
          const style = view.getComputedStyle(span);
          const ratio = (light(style.color) + 0.05) / (light(style.backgroundColor) + 0.05);
          return Math.max(ratio, 1 / ratio);
        });
      });
      expect(ratios).toHaveLength(BIN_COLORS.length + 1);
      expect(Math.min(...ratios), `${width} ${colorScheme}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});
