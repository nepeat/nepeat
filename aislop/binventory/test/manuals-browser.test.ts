import type { BrowserContext, Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { typeLikeScanner } from './scanner.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let context: BrowserContext;
let page: Page;

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  context = await (await openChromium()).newContext({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
  page = await context.newPage();
});
afterEach(async () => {
  await context.close();
  await app.close();
});

const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const dialog = () => page.getByRole('dialog');
const links = () => page.locator('.manual-list');
const product = { name: 'Orbit', model: 'O-22' };

it('keeps unlinked things quiet and lets a machine link and unlink a single paper from Edit', async () => {
  const press = await app.running.add({ name: 'Folding press', product });
  const bin = await app.running.add({ type: 'bin', name: 'Blue box' });
  const note = await app.running.add({ name: 'Oil chart', oneOffKind: 'Sheet', parent: bin.id });
  await page.goto(`/${press.code}`);
  await page.getByText('Sell or get rid of it').click();
  expect(await page.locator('main').innerText()).not.toMatch(/manual|belongs to/i);
  await page.getByRole('link', { name: 'Edit', exact: true }).click();
  await page.locator('input[name=name]').fill('Still editing');
  await button('Link a manual').click();
  await dialog().getByRole('textbox').fill('Oil');
  await dialog().getByRole('button', { name: /Oil chart/ }).click();
  await dialog().waitFor({ state: 'detached' });
  await links().getByText(/Blue box/).waitFor();
  expect(await page.locator('input[name=name]').inputValue()).toBe('Still editing');
  await page.goto(`/${note.code}`);
  await page.getByRole('heading', { name: 'Belongs to' }).waitFor();
  await links().getByRole('link', { name: /Folding press/ }).click();
  await page.getByRole('heading', { name: 'Manuals' }).waitFor();
  await button(/Unlink Oil chart/).click();
  await links().waitFor({ state: 'detached' });
  expect((await app.running.detail(note.code)).forThings).toBeUndefined();
});

it('scans a machine from a booklet, offers the type separately and unlinks the type on its own page', async () => {
  const machine = await app.running.add({ name: 'Office press', product });
  const other = await app.running.add({ name: 'Second press', product });
  const guide = await app.running.add({ name: 'Oil guide', oneOffKind: 'Manual' });
  await page.goto(`/${guide.code}/edit`);
  await button('Link to a thing or type').click();
  await dialog().getByRole('button', { name: 'Open camera' }).focus();
  await typeLikeScanner(page, `]Q3https://bins.example.com/${machine.code}\n`);
  await dialog().getByRole('button', { name: /Office press/ }).waitFor();
  expect((await app.running.detail(machine.code)).manuals).toBeUndefined();
  await button(/Every Orbit/).click();
  await links().getByText(/Every Orbit/).waitFor();
  await page.goto(`/${other.code}`);
  await links().getByRole('link', { name: /For every Orbit/ }).click();
  await button(/Unlink Oil guide from every Orbit/).click();
  await links().waitFor({ state: 'detached' });
  expect((await app.running.detail(other.code)).typeManuals).toBeUndefined();
  await button('Link a manual').click();
  await dialog().getByRole('textbox').fill(guide.code.slice(0, -2));
  await dialog().getByRole('button', { name: /Oil guide/ }).click();
  await links().waitFor();
  expect((await app.running.detail(guide.code)).forTypes).toMatchObject([product]);
});

it('offers a whole type even without any machines and searches a single item from the same field', async () => {
  await app.running.send('POST', '/api/products', product);
  await app.running.add({ name: 'Small gauge' });
  const slip = await app.running.add({ name: 'Wiring diagram', oneOffKind: 'Paper' });
  await page.goto(`/${slip.code}/edit`);
  await button('Link to a thing or type').click();
  await dialog().getByRole('textbox').fill('Orbit');
  await button(/Every Orbit/).click();
  await links().waitFor();
  await button('Link to a thing or type').click();
  await dialog().getByRole('textbox').fill('gauge');
  await dialog().getByRole('button', { name: /Small gauge/ }).click();
  await links().getByText(/Small gauge/).waitFor();
  await button(/Unlink Wiring diagram from Small gauge/).click();
  await expect.poll(() => links().locator('li').count()).toBe(1);
  expect(await links().innerText()).toContain('Every Orbit');
});

it('shows each remaining paper once while selling, without changing it', async () => {
  const machine = await app.running.add({ name: 'Office press', product });
  const bin = await app.running.add({ name: 'Spare files', type: 'bin' });
  const guide = await app.running.add({ name: 'Oil guide', parent: bin.id, oneOffKind: 'Manual' });
  const gone = await app.running.add({ name: 'Old guide', oneOffKind: 'Manual' });
  for (const manual of [guide.id, gone.id]) {
    await app.running.send('PUT', '/api/manuals', { manual, thing: machine.id });
  }
  await app.running.act(gone.code, 'liquidate', { state: 'sold' });
  await page.goto(`/${machine.code}`);
  await button('Link a manual').click();
  await dialog().getByText(/Every Orbit/).click();
  await dialog().getByRole('textbox').fill('Oil');
  await dialog().getByRole('button', { name: /Oil guide/ }).click();
  await links().getByText(/For every Orbit/).waitFor();
  expect(await links().locator('a.manual-paper').count()).toBe(2);
  await page.getByText('Sell or get rid of it').click();
  const sale = page.locator('.liquidate');
  expect(await sale.locator('.manual-paper').count()).toBe(1);
  expect(await sale.innerText()).toContain('Spare files');
  expect(await sale.innerText()).not.toContain('Old guide');
  await button('Gave it away').click();
  await button('Give away?').click();
  await sale.waitFor({ state: 'detached' });
  expect(await app.running.thing(guide.code)).toEqual(guide);
});
