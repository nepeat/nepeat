import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { names, shown } from './helpers.js';
import { typeLikeScanner } from './scanner.js';

const site = inject('site');
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;

beforeEach(async () => {
  app = await serveBrowserApp(site);
  const browser = await openChromium();
  const context = await browser.newContext({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
  page = await context.newPage();
});

afterEach(async () => {
  await page.context().close();
  await app.close();
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const dialog = () => page.getByRole('dialog');
const choose = (name: string) => dialog().getByText(name, { exact: true }).click();
const slots = () => page.locator('.bin-slot');
const nameField = () => page.getByRole('textbox', { name: 'Name', exact: true });

it('offers the whole bin on Move and waits for a tap before accepting a destination', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Trail kit', split: { axis: 'across', cuts: [3] } });
  const [left] = (await app.running.detail(bin.id)).contents;
  const room = await app.running.add({ type: 'location', name: 'Garage' });
  const parent = async () => (await app.running.thing(bin.id)).parent;
  await page.goto('/move');
  const source = page.getByLabel('Code or name to move');
  await source.waitFor();
  const scan = () => typeLikeScanner(page, `HTTPS://GEAR.EXAMPLE.ORG/${left!.code.toUpperCase()}\n`);
  await scan();
  const offer = page.getByRole('button', { name: /Move Trail kit/ });
  await offer.waitFor();
  await typeLikeScanner(page, `${room.code}\n`);
  expect(await parent()).toBeNull();
  await button('Cancel').click();
  await source.waitFor();
  await scan();
  await offer.click();
  await page.getByLabel('Code or name of the new place').waitFor();
  expect(await parent()).toBeNull();
  await typeLikeScanner(page, `${room.code}\n`);
  await expect.poll(parent).toBe(room.id);
  expect((await app.running.thing(left!.id)).parent).toBe(bin.id);
});

it('adds a divided bin in one save without printing and opens each slot from the drawing', async () => {
  const room = await app.running.add({ type: 'location', name: 'Workshop' });
  await page.addInitScript(`localStorage.setItem('print-added', JSON.stringify({ bin: true }))`);
  await page.goto(`/${room.code}`);
  await button('New item').click();
  await choose('Bin');
  await nameField().fill('Fasteners');
  await button('Split bin').click();
  await choose('Left to right');
  await choose('⅓ + ⅔');
  expect(await dialog().getByLabel('Print its label').isChecked()).toBe(false);
  await dialog().getByRole('button', { name: 'Add', exact: true }).click();
  await dialog().waitFor({ state: 'detached' });
  const [bin] = (await app.running.detail(room.id)).contents;
  const [left, right] = (await app.running.detail(bin!.id)).contents;
  expect(names([left!, right!])).toEqual(['Left', 'Right']);
  await page.goto(`/${bin!.code}`);
  await slots().last().waitFor();
  const widths = await slots().evaluateAll((links) => links.map((link) => link.getBoundingClientRect().width));
  expect(Math.abs(widths[1]! - 2 * widths[0]!)).toBeLessThan(6);
  await slots().first().click();
  await page.getByRole('heading', { name: 'Left', exact: true }).waitFor();
  expect(await page.locator('main a[href^="/move"]').count()).toBe(0);
  await page.getByRole('link', { name: 'Edit', exact: true }).click();
  await nameField().fill('Brass');
  await button('Save').click();
  await page.getByRole('heading', { name: 'Brass', exact: true }).waitFor();
  expect((await app.running.thing(left!.id)).name).toBe('Brass');
  expect(await app.running.db.all('SELECT id FROM print_jobs')).toEqual([]);
});

it.each([[382, 580], [669, 867], [951, 585], [1104, 800]])('splits a full bin and shows the destination before removing it at %i × %i', async (width, height) => {
  await page.setViewportSize({ width, height });
  const bin = await app.running.add({ type: 'bin', name: 'Tools' });
  const clips = await app.running.add({ type: 'consumable', name: 'Clips', parent: bin.id, quantity: 12 });
  await page.goto(`/${bin.code}`);
  if (width === 382) await button('More').click();
  await button('Split bin').click();
  await choose('Left');
  await button('Save split').click();
  await slots().filter({ hasText: 'Clips' }).waitFor();
  expect(names((await app.running.thing(clips.id)).path)).toEqual(['Tools', 'Left']);
  await button('Take one Clips, 12 left').click();
  await button('Stow one Clips, 11 left').click();
  if (width === 382) await button('More').click();
  await button('Change split').click();
  await choose('Thirds');
  await button('Save split').click();
  await slots().nth(2).waitFor();
  if (width === 382) await button('More').click();
  await button('Change split').click();
  await choose('No split');
  await dialog().getByText(/Everything in it will be loose in the bin/).waitFor();
  expect((await app.running.thing(clips.id)).parent).not.toBe(bin.id);
  await button('Remove split').click();
  if (width === 382) await button('More').click();
  await button('Split bin').waitFor();
  expect(await app.running.thing(clips.id)).toMatchObject({ quantity: 12, parent: bin.id });
  expect(await slots().count()).toBe(0);
});

it('keeps the split open until the page shows it, so the next change starts from the new slots', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Tools', split: { axis: 'across', cuts: [3] } });
  await page.goto(`/${bin.code}`);
  await button('More').click();
  await button('Change split').click();
  await choose('Thirds');
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => { answer = resolve; });
  const detail = `**/api/things/${bin.code}`;
  await page.route(detail, async (route) => {
    await answered;
    await route.continue();
  });
  const asked = page.waitForRequest(detail);
  await button('Save split').click();
  await asked;
  await page.evaluate('new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)))');
  expect(await dialog().count()).toBe(1);
  answer();
  await dialog().waitFor({ state: 'detached' });
  await button('More').click();
  await button('Change split').click();
  await choose('No split');
  await button('Remove split').click();
  await button('More').click();
  await button('Split bin').waitFor();
  expect((await app.running.detail(bin.id)).contents).toEqual([]);
});

it('says which slots get another number before a divider is taken out, and names the bin where a slot cannot move', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Parts', split: { axis: 'deep', steps: 7, cuts: [1, 2, 3, 4] } });
  const [, , third, fourth] = (await app.running.detail(bin.id)).contents;
  const clips = await app.running.add({ type: 'consumable', name: 'Clips', parent: fourth!.id, quantity: 12 });
  await page.goto(`/${bin.code}`);
  await button('More').click();
  await button('Change split').click();
  await choose('2');
  await dialog().getByText(`${shown(third!)} goes away.`).waitFor();
  await dialog().getByText('The other slots keep their codes and contents.').waitFor();
  await dialog().getByText('The numbers count from the front, so 4 is now 3.').waitFor();
  await button('Save split').click();
  await page.locator('.slot-contents').getByRole('link', { name: /^3/ }).waitFor();
  expect(await app.running.thing(clips.id)).toMatchObject({ parent: fourth!.id, quantity: 12 });
  expect((await app.running.thing(fourth!.id)).name).toBe('3');

  await page.goto(`/count/${(await app.running.add({ type: 'location', name: 'Garage' })).code}`);
  await page.getByLabel('Code or name of what is here').waitFor();
  await typeLikeScanner(page, `${fourth!.code.toUpperCase()}\n`);
  await page.getByRole('link', { name: 'Open the bin' }).waitFor();
  await page.setViewportSize({ width: 1104, height: 800 });
  await page.goto('/places');
  const row = page.locator(`.branch[data-place="${fourth!.id}"] a`);
  const { x, y } = (await row.boundingBox())!;
  await page.mouse.move(x + 10, y + 10);
  await page.mouse.down();
  await page.mouse.move(x + 40, y + 40, { steps: 4 });
  await page.locator('.moved').getByRole('link', { name: 'Move the bin' }).waitFor();
  await page.mouse.up();
});

it('stows by the slot code and counts that slot from the bin page', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Tools', split: { axis: 'deep', cuts: [3] } });
  const [front] = (await app.running.detail(bin.id)).contents;
  const drill = await app.running.add({ name: 'Drill' });
  await page.goto('/stow');
  await page.getByLabel('Code or name of the bin').fill(front!.code);
  await page.keyboard.press('Enter');
  await page.waitForURL(`**/stow/${front!.code}`);
  await page.getByLabel('What are you putting in?').fill(drill.code);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await app.running.thing(drill.id)).parent).toBe(front!.id);
  await page.goto(`/${bin.code}`);
  await page.getByRole('link', { name: 'Count', exact: true }).click();
  await page.getByRole('link', { name: /Front/ }).click();
  await page.getByRole('checkbox', { name: /Drill/ }).check();
  await button('Compare (1 ticked)').click();
  await button('Save count').click();
  await expect.poll(async () => (await app.running.thing(front!.id)).lastCountedAt).not.toBeNull();
  expect((await app.running.thing(bin.id)).lastCountedAt).toBeNull();
});
