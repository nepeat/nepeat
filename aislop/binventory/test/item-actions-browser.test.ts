import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import type { Page } from 'playwright-core';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { tagOf } from './helpers.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let box: Thing;
let units: Thing[];

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  box = await app.running.add({ type: 'bin', name: 'Toolkit' });
  units = [];
  for (const tag of ['Demo-1', 'Demo-2', 'Demo-3']) {
    units.push(await app.running.add({ name: 'Radio', serialNumber: tag, assetTag: `Lab-${tag}` }));
  }
  page = await (await openChromium()).newPage({ baseURL: app.address });
});
afterEach(async () => {
  await page.close();
  await app.close();
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const dialog = () => page.getByRole('dialog');

it('selects literal matches by default and keeps spelling suggestions available by choice', async () => {
  await page.setViewportSize({ width: 669, height: 867 });
  await app.running.add({ name: 'Wood screws', type: 'consumable', quantity: 12 });
  await app.running.add({ name: 'Cat food', type: 'consumable', quantity: 4 });
  await page.goto('/?q=wood');
  await button('Select items').click();
  await dialog().getByRole('button', { name: /^Select all/ }).click();
  const food = dialog().getByRole('checkbox', { name: /Cat food/ });
  expect(await food.isChecked()).toBe(false);
  expect(await dialog().getByRole('checkbox', { name: /Wood screws/ }).isChecked()).toBe(true);
  await food.check();
  await button('Move (2)').waitFor();
  await food.uncheck();
  await dialog().getByRole('button', { name: 'Add note' }).click();
  await button('Save note').waitFor();
  expect(await dialog().innerText()).toContain('Wood screws');
  expect(await dialog().innerText()).not.toContain('Cat food');
});

it('names the individual units before saving a note, even for a suggestions-only search', async () => {
  await page.goto('/?q=raido');
  await button('Select items').click();
  await button('Select all 3').click();
  await dialog().getByRole('button', { name: 'Add note' }).click();
  await button('Save note').waitFor();
  for (const unit of units) expect(await dialog().innerText()).toContain(unit.serialNumber);
});

it('adds one critical note to selected rows and undoes them together on a phone', async () => {
  await page.setViewportSize({ width: 382, height: 580 });
  await page.goto('/?q=Radio');
  await button('Select items').click();
  await button('Select all 3').click();
  await dialog().getByRole('checkbox', { name: /Lab-Demo-2/ }).uncheck();
  await dialog().getByRole('button', { name: 'Add note' }).click();
  await dialog().getByLabel('Note', { exact: true }).fill('Inspect first');
  await dialog().getByLabel('Critical').check();
  expect(await dialog().getByLabel('Model').count()).toBe(0);
  await button('Save note').click();
  await page.getByText('Added note to 2 items.').waitFor();
  const notes = () => Promise.all(units.map(async ({ id }) => (await app.running.thing(id)).notes));
  const warning = [{ text: 'Inspect first', critical: true, ai: false, id: expect.any(Number) }];
  expect(await notes()).toEqual([warning, undefined, warning]);
  await button('Undo').click();
  await page.getByText('Note undone.').waitFor();
  expect(await notes()).toEqual([undefined, undefined, undefined]);
});

it('chooses units by label in desktop search and waits for a decision after a partial code', async () => {
  await page.goto('/?q=Radio');
  await button('Select items').click();
  await dialog().getByRole('checkbox', { name: /Lab-Demo-1/ }).press('Space');
  await dialog().getByText(/Lab-Demo-3/).click();
  await button('Move (2)').click();
  const input = dialog().getByLabel('Where to move 2 items');
  await input.fill(tagOf(box).slice(0, -1));
  await input.press('Enter');
  await dialog().getByText(/Only one thing matches/).waitFor();
  expect((await app.running.detail(box.id)).contents).toHaveLength(0);
  await dialog().getByRole('button', { name: /Toolkit/ }).click();
  await button('Move 2 items').waitFor();
  expect((await app.running.detail(box.id)).contents).toHaveLength(0);
  await button('Move 2 items').click();
  await page.locator('.moved').getByText(/Moved 2 items/).waitFor();
  expect((await app.running.detail(box.id)).contents.map(({ assetTag }) => assetTag).sort()).toEqual(['Lab-Demo-1', 'Lab-Demo-3']);
  await page.locator('.moved').getByText('Open').click();
  await button('Select items').click();
  expect(await dialog().getByRole('checkbox').count()).toBe(2);
});

it('keeps a phone selection across Back and refuses it if a second person moved something', async () => {
  await page.setViewportSize({ width: 382, height: 580 });
  const other = await app.running.add({ type: 'location', name: 'Hall' });
  await page.goto('/list/unplaced');
  await button('Select items').click();
  await button('Select all 3').click();
  await button('Move (3)').click();
  await dialog().getByText('Back', { exact: true }).click();
  expect(await dialog().locator('input:checked').count()).toBe(3);
  await button('Move (3)').click();
  await dialog().getByRole('button', { name: /Toolkit/ }).click();
  await app.running.move(units[2]!.id, other.id);
  await button('Move 3 items').click();
  await dialog().getByRole('alert').getByText(/has moved/).waitFor();
  expect((await app.running.detail(box.id)).contents).toHaveLength(0);
  await page.keyboard.press('Escape');
  await dialog().waitFor({ state: 'detached' });
});

it('shows where everything is by now when going back after a refusal, and moves the rest', async () => {
  const hall = await app.running.add({ type: 'location', name: 'Hall' });
  await page.goto('/?q=Radio');
  await button('Select items').click();
  await button('Select all 3').click();
  const review = async (count: number) => {
    await button(`Move (${count})`).click();
    await dialog().getByRole('button', { name: /^Toolkit/ }).click();
  };
  await review(3);
  await app.running.move(units[2]!.id, hall.id);
  await button(`Move 3 items`).click();
  await dialog().getByRole('alert').getByText(/has moved/).waitFor();
  await button('Back').click();
  await button('Back').click();
  await dialog().locator('li').filter({ hasText: 'Demo-3' }).getByText('Hall').waitFor();
  await review(3);
  await button('Move 3 items').click();
  await page.locator('.moved').getByText(/Moved 3 items/).waitFor();
  expect((await app.running.detail(box.id)).contents).toHaveLength(3);

  await page.goto('/list/unplaced');
  for (const name of ['Lamp', 'Lens', 'Level']) await app.running.add({ name });
  await expect.poll(() => page.locator('.pane-list .row').count()).toBe(3);
  await button('Select items').click();
  await button('Select all 3').click();
  await review(3);
  await app.running.move((await app.running.newest()).id, hall.id);
  await button('Move 3 items').click();
  await dialog().getByRole('alert').getByText(/has moved/).waitFor();
  await button('Back').click();
  await button('Back').click();
  await review(2);
  await button('Move 2 items').click();
  await page.locator('.moved').getByText(/Moved 2 items/).waitFor();
});
