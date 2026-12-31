import type { BrowserContext, Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let context: BrowserContext;
let page: Page;
let food: Thing;
const on = (label: string) => page.getByRole('button', { name: label, exact: true });
const inDialog = (label: string) => page.getByRole('dialog').getByRole('button', { name: label, exact: true });

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  context = await (await openChromium()).newContext({
    baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true, timezoneId: 'America/Los_Angeles',
  });
  page = await context.newPage();
  await page.clock.setFixedTime(new Date('2028-03-01T06:30:00Z'));
  const pantry = await app.running.add({ type: 'location', name: 'Pantry' });
  const shelves = await (await app.running.send('POST', '/api/shelves', { parent: pantry.id, name: 'Dry goods', tiers: 3 })).json() as Thing[];
  const box = await app.running.add({ type: 'bin', name: 'Snacks', parent: shelves[1]!.id });
  food = await app.running.add({
    type: 'consumable', name: 'Oat bites', parent: box.id, food: true,
    lots: [
      { number: 'Fresh', date: '2028-09', kind: 'best_by', quantity: 2 },
      { number: 'Older', date: '2028-02-19', kind: 'best_by', quantity: 3 },
    ],
  });
  await app.running.add({
    type: 'consumable', name: 'Supplies', parent: box.id,
    lots: [
      { number: 'Yellow', date: '2028-02-27', kind: 'use_by', quantity: 4 },
      { number: 'Blue', date: '2028-02', kind: 'expires', quantity: 1 },
    ],
  });
});
afterEach(async () => {
  await context.close();
  await app.close();
});

it.each(['', '2028-02-24'])('rolls an untouched sale date over at local midnight but keeps a chosen date (%s)', async (chosen) => {
  const lamp = await app.running.add({ name: 'Lamp' });
  await page.goto(`/${lamp.code}`);
  const summary = page.getByText('Sell or get rid of it', { exact: true });
  const date = page.locator('.liquidate input[type=date]');
  await summary.waitFor();
  if (chosen) {
    await summary.click();
    await expect.poll(() => date.inputValue()).toBe('2028-02-29');
    await date.fill(chosen);
    await summary.click();
  }
  await page.clock.setFixedTime(new Date('2028-03-01T08:00:30Z'));
  await summary.click();
  await expect.poll(() => date.inputValue()).toBe(chosen || '2028-03-01');
  await on('Sold').click();
  await on('Sell?').click();
  await page.locator('.notice-warn').getByText('Sold.', { exact: true }).waitFor();
  expect((await app.running.thing(lamp.id)).disposedOn).toBe(chosen || '2028-03-01');
});

it.for([382, 1104])('keeps Home reminders together and leaves no empty card at %i px', async (width) => {
  await page.setViewportSize({ width, height: 800 });
  await page.goto('/');
  const reminders = page.getByRole('group', { name: 'Reminders' });
  await reminders.getByRole('link', { name: /Lot dates/ }).waitFor();
  expect(await reminders.getByRole('link').count()).toBe(1);
  await page.clock.setFixedTime(new Date('2027-03-01T06:30:00Z'));
  await page.reload();
  await page.getByText(/Count .*next/i).first().waitFor();
  expect(await page.locator('.home-reminders').isVisible()).toBe(false);
});

it('warns about a partial quantity and about losing Undo, not about the saved lot', async () => {
  await page.addInitScript('Object.defineProperty(navigator, "standalone", { value: true })');
  await page.goto('/list/dates');
  const reload = async () => {
    await on('More').click();
    await on('Reload').click();
  };
  const first = page.locator('.date-row', { hasText: 'Lot Older' });
  await first.getByText('Some', { exact: true }).click();
  await reload();
  await page.getByText('The quantity you chose to throw out would be lost.').waitFor();
  await on('Keep working').click();
  await first.getByText('Throw out 1', { exact: true }).click();
  await on('Throw out 1?').click();
  await first.getByText('Throw out 2', { exact: true }).waitFor();
  await reload();
  await page.getByText('The option to undo the disposal would be lost.').waitFor();
  await Promise.all([page.waitForEvent('load'), on('Reload anyway').click()]);
  await first.getByText('Throw out 2', { exact: true }).waitFor();
  expect(await on('Undo').count()).toBe(0);
});

it('shows both queues on the local date and undoes partial and whole lot disposals', async () => {
  await page.goto('/');
  await page.locator('.date-flag', { hasText: '2 past' }).filter({ hasText: '1 soon' }).click();
  await page.locator('.date-past .reach').waitFor();
  await page.getByText('Best by Feb 19, 2028 · 10 days ago').waitFor();
  await page.getByText('Expires Feb 2028 · today').waitFor();
  const first = page.locator('.date-row', { hasText: 'Lot Older' });
  await first.getByText('Some', { exact: true }).click();
  await first.getByText('Throw out 1', { exact: true }).click();
  await on('Throw out 1?').click();
  await first.getByText('Throw out 2', { exact: true }).waitFor();
  await on('Undo').click();
  await first.getByText('Throw out 3', { exact: true }).waitFor();
  await first.getByText('Throw out 3', { exact: true }).click();
  await on('Throw out 3?').click();
  await first.waitFor({ state: 'detached' });
  expect(await page.locator('.date-past h2 span').innerText()).toBe('1');
  expect(await page.locator('.date-soon h2 span').innerText()).toBe('1');
  await on('Throw out 4').waitFor();
  expect((await app.running.thing(food.id)).quantity).toBe(2);
  await on('Disposed').click();
  await page.locator('.history li', { hasText: 'Discarded 3' }).filter({ hasText: 'Lot Older' }).filter({ hasText: 'Snacks' }).waitFor();
  await on('Undo').click();
  await on('Show dates').click();
  await first.waitFor();
  expect((await app.running.thing(food.id)).quantity).toBe(5);
});

it('defaults to the oldest, warns without blocking, takes another lot and counts from a second device', async () => {
  const desktop = await context.newPage();
  await desktop.setViewportSize({ width: 1104, height: 800 });
  await desktop.goto(`/${food.code}`);
  await desktop.locator('.lot-stock').waitFor();
  await page.goto(`/?q=Oat`);
  await on('Take Oat bites, 5 left').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Past best-by date').waitFor();
  await dialog.getByText(/Lot Fresh/).click();
  expect(await dialog.getByText('Past best-by date').count()).toBe(0);
  await inDialog('Take 1').click();
  await on('Take Oat bites, 4 left').click();
  await dialog.getByText('Past best-by date').waitFor();
  await inDialog('Take 1').click();
  await on('Take Oat bites, 3 left').waitFor();
  const older = desktop.locator('.lot-stock li', { hasText: 'Lot Older' });
  await older.getByText('2 left').waitFor();
  await older.getByText('Count', { exact: true }).click();
  await desktop.getByLabel('New count', { exact: true }).fill('0');
  await desktop.getByText('Save count', { exact: true }).click();
  await on('Stow Oat bites, 1 left').click();
  await dialog.getByText(/Lot Older/).click();
  await inDialog('Stow 1').click();
  await on('Take Oat bites, 2 left').waitFor();
  expect((await app.running.detail(food.id)).history.slice(0, 4)).toMatchObject([
    { type: 'restocked', detail: { lot: { number: 'Older' } } },
    { type: 'counted', detail: { lot: { number: 'Older', quantity: 0 } } },
    { type: 'picked', detail: { lot: { number: 'Older' } } },
    { type: 'picked', detail: { lot: { number: 'Fresh' } } },
  ]);
});

it('recovers the undo for a quick disposal whose reply was lost', async () => {
  await page.goto('/list/dates');
  await page.route('**/api/disposals', async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await on('Throw out 3').click();
  await on('Throw out 3?').click();
  await on('Try again').click();
  await on('Undo').click();
  await on('Throw out 3').waitFor();
  expect((await app.running.detail(food.id)).history.map((event) => event.type)).toEqual(['restored', 'discarded', 'added']);
});

it('keeps food in place until a deliberate confirmation, without moving the tap targets', async () => {
  await page.goto('/list/dates');
  const original = on('Throw out 3');
  const confirm = on('Throw out 3?');
  const cancel = on('Cancel');
  await original.waitFor();
  await page.evaluate('document.fonts.ready');
  const before = (await original.boundingBox())!;
  const row = page.locator('.date-row', { hasText: 'Lot Older' });
  const some = row.getByRole('button', { name: 'Some' });
  const layout = () => Promise.all([row.boundingBox(), row.locator('a').boundingBox(), some.boundingBox()]);
  const initial = await layout();
  expect(initial[2]).toMatchObject({ x: before.x, width: before.width });
  expect(initial[2]!.y).toBeGreaterThan(before.y + before.height);
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/api/disposals')) requests.push(request.method());
  });
  await page.mouse.dblclick(before.x + before.width / 2, before.y + before.height / 2);
  await confirm.waitFor();
  expect(await layout()).toEqual(initial);
  const action = (await confirm.boundingBox())!;
  const x = (await cancel.boundingBox())!;
  expect(action.x).toBe(before.x);
  expect(x.x).toBeGreaterThanOrEqual(action.x + action.width);
  expect(x.x + x.width).toBe(before.x + before.width);
  expect(Math.min(x.width, x.height, action.width, action.height)).toBeGreaterThanOrEqual(44);
  await cancel.click();
  await page.mouse.dblclick(before.x + before.width - 5, before.y + before.height / 2);
  await confirm.waitFor();
  expect((await cancel.boundingBox())!.x).toBe(before.x);
  expect(await layout()).toEqual(initial);
  await cancel.click();
  expect(await original.evaluate((button) => button.matches(':focus'))).toBe(true);
  await page.keyboard.down('Enter');
  await expect.poll(() => confirm.getAttribute('aria-disabled')).toBeNull();
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  expect(await confirm.isVisible()).toBe(true);
  await page.keyboard.press('Escape');
  await original.click();
  await on('Throw out 4').click();
  await on('Undo').waitFor();
  expect(await original.isVisible()).toBe(true);
  expect((await app.running.thing(food.id)).quantity).toBe(5);
  expect(requests).toEqual(['POST']);
  await original.click();
  await confirm.click();
  await original.waitFor({ state: 'detached' });
  expect((await app.running.thing(food.id)).quantity).toBe(2);
  expect(requests).toEqual(['POST', 'POST']);
});

it('disarms a second food action when leaving the list and confirms the whole thing separately', async () => {
  await app.running.add({ type: 'consumable', name: 'Tea', food: true, lots: [
    { number: 'Leaf', date: '2028-02-01', kind: 'expires', quantity: 7 },
  ] });
  await page.goto('/list/dates');
  await on('Throw out 7').click();
  await on('Throw out 3').click();
  expect(await on('Throw out 7').isVisible()).toBe(true);
  await page.locator('.date-row a', { hasText: 'Oat bites' }).click();
  await page.getByText('Sell or get rid of it', { exact: true }).click();
  await on('Threw it out').click();
  await on('Throw out 5?').waitFor();
  await on('Cancel').click();
  await page.goBack();
  await on('Throw out 3').waitFor();
  expect((await app.running.thing(food.id)).state).toBe('stored');
});

it('confirms stowing a food search result and moves it once', async () => {
  const box = await app.running.add({ type: 'bin', name: 'Lunch box' });
  await page.goto(`/stow/${box.code}`);
  await page.getByLabel('What are you putting in?').fill('Oat');
  const choice = page.getByRole('button', { name: /Oat bites/ }).first();
  await choice.click();
  await on('Cancel').click();
  expect((await app.running.thing(food.id)).parent).toBe(food.parent);
  await choice.click();
  await on('Move all 5 Oat bites here?').click();
  await page.getByText('Stowed just now (1)').waitFor();
  expect(await app.running.thing(food.id)).toMatchObject({ parent: box.id, quantity: 5, lots: food.lots });
  await page.getByLabel('What are you putting in?').fill('Oat');
  await page.getByRole('button', { name: /Oat bites.*already in.*Lunch box/ }).waitFor();
  expect(await choice.isDisabled()).toBe(true);
  expect(await on('Move all 5 Oat bites here?').count()).toBe(0);
});

it('asks to move a single food without suggesting an increase', async () => {
  const box = await app.running.add({ type: 'bin', name: 'Lunch box' });
  await app.running.add({ type: 'consumable', name: 'Apple', food: true, lots: [
    { number: '', date: '', kind: 'best_by', quantity: 1 },
  ] });
  await page.goto(`/stow/${box.code}`);
  await page.getByLabel('What are you putting in?').fill('App');
  await page.getByRole('button', { name: /Apple/ }).click();
  await on('Move Apple here?').waitFor();
});

it('keeps long food questions within the original row height', async () => {
  const name = 'Porridge '.repeat(10).trim();
  const item = await app.running.add({ type: 'consumable', name, food: true, lots: [
    { number: 'Bundle', date: '2020-01', kind: 'best_by', quantity: 1000000 },
  ] });
  for (const width of [382, 669, 1104]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/stow/${food.path.at(-1)!.code}`);
    await page.getByLabel('What are you putting in?').fill('Porridge');
    const row = page.getByRole('list', { name: 'Matches' }).getByRole('button', { name: /^Porridge/ });
    await row.waitFor();
    await page.evaluate('document.fonts.ready');
    const height = (await row.boundingBox())!.height;
    await row.click();
    expect((await on(`Move all 1000000 ${name} here?`).boundingBox())!.height).toBe(height);
    await page.goto(`/${item.code}`);
    await page.getByText('Sell or get rid of it', { exact: true }).click();
    const original = on('Threw it out');
    const before = (await original.boundingBox())!.height;
    await original.click();
    expect((await on('Throw out 1000000?').boundingBox())!.height).toBe(before);
  }
});

it.each([669, 1104])('passes the lot count down the visible branches and opens the affected things at %i px', async (width) => {
  await page.setViewportSize({ width, height: 867 });
  const [pantry, shelf, level, box] = food.path;
  const tea = await app.running.add({
    type: 'consumable', name: 'Iced tea', parent: pantry!.id,
    lots: [{ number: 'Mint', date: '2028-02-28', kind: 'expires', quantity: 8 }],
  });
  await page.goto('/places');
  const branch = (id: string) => page.locator(`.branch[data-place="${id}"]`);
  const hints = () => page.locator('.tree .date-hint').evaluateAll((links) => links.map((link) => link.getAttribute('aria-label')!.split(' in ')[0]));
  const fold = (id: string) => branch(id).locator('button.fold').click();
  await branch(level!.id).waitFor();
  expect(await hints()).toEqual(['1 past date', '2 past dates · 1 soon']);
  expect(await page.locator('.tree .date-badge, .tree .date-mark').count()).toBe(0);
  await fold(pantry!.id);
  expect(await hints()).toEqual(['3 past dates · 1 soon']);
  await fold(pantry!.id);
  await fold(shelf!.id);
  expect(await branch(shelf!.id).locator('.date-hint').getAttribute('aria-label')).toBe('2 past dates · 1 soon in Dry goods');
  await fold(shelf!.id);
  await fold(level!.id);
  expect(await branch(level!.id).locator('.date-hint').count()).toBe(0);
  await branch(box!.id).getByRole('link', { name: '2 past dates · 1 soon in Snacks' }).click();
  await page.locator('.date-row', { hasText: 'Oat bites' }).waitFor();
  expect(await page.locator('.date-row').count()).toBe(3);
  expect(await page.getByText('Iced tea', { exact: true }).count()).toBe(0);
  await page.getByRole('link', { name: 'All lot dates' }).click();
  await page.locator('.date-row', { hasText: 'Iced tea' }).waitFor();
  expect(await page.locator('.date-row').count()).toBe(4);
  await page.goto('/places');
  await branch(pantry!.id).getByRole('link', { name: '1 past date in Pantry' }).click();
  await page.locator('h1', { hasText: tea.name }).waitFor();
  expect(await page.locator('.title-line .date-badge').innerText()).toBe('Expired Feb 28, 2028');
});

it('points from the bin on the shelf straight to the one item, not the level or the bin', async () => {
  const [, shelf, level, box] = food.path;
  await app.running.act(food.code, 'lot', { action: 'take', lot: food.lots![0], amount: 3 });
  await page.goto(`/${shelf!.code}`);
  const mark = page.locator('.rack-full .date-mark');
  await mark.waitFor();
  expect(await mark.getAttribute('aria-label')).toBe('1 past date · 1 soon in Snacks');
  expect(await page.locator('.rack-plate .date-badge, .rack-free .date-mark').count()).toBe(0);
  expect(await page.locator(`.rack-free[href="/${level!.code}"]`).getAttribute('aria-label')).not.toContain('date');
  await mark.click();
  await page.locator('h1', { hasText: 'Supplies' }).waitFor();
  await page.goto(`/${box!.code}`);
  expect(await page.locator('.title-line .date-hint').innerText()).toBe('1 past date · 1 soon');
  expect(await page.locator('.title-line .date-badge').count()).toBe(0);
  await page.locator('.title-line .date-hint').click();
  await page.locator('h1', { hasText: 'Supplies' }).waitFor();
});

it('opens a closed branch’s lots without including a different place', async () => {
  const [, , level] = food.path;
  await app.running.add({
    type: 'consumable', name: 'Oil', parent: null,
    lots: [{ number: '', date: '2020-02', kind: 'use_by', quantity: 2 }],
  });
  await page.goto('/places');
  await page.locator(`.branch[data-place="${level!.id}"] .date-hint`).click();
  await page.locator('.date-row', { hasText: 'Oat bites' }).waitFor();
  expect(await page.locator('.date-row').count()).toBe(3);
  await page.getByRole('link', { name: 'All lot dates' }).click();
  await page.locator('.date-row', { hasText: 'Oil' }).waitFor();
  expect(await page.locator('.date-row').count()).toBe(4);
});

it('links a dated item to the shelf inside its bin, not a rack outside it', async () => {
  const [inner, top] = await (await app.running.send('POST', '/api/shelves', {
    name: 'Tea rack', tiers: 2, parent: food.parent,
  })).json() as [Thing, Thing];
  const tea = await app.running.add({ type: 'consumable', name: 'Tea', parent: top.id, lots: [
    { number: 'T5', date: '2027-02', kind: 'best_by', quantity: 1 },
  ] });
  await page.goto('/list/dates');
  const reach = page.locator('.date-place').filter({ has: page.getByText('Lot T5', { exact: true }) }).locator('.reach');
  expect(await reach.getAttribute('href')).toBe(`/${inner.code}?at=${tea.code}`);
});

it('marks only the lots in that section on each Lot dates sketch, even for mixed stock', async () => {
  await app.running.add({
    type: 'consumable', name: 'Olives', parent: food.path.at(-2)!.id,
    lots: [
      { number: 'A', date: '2028-02-24', kind: 'expires', quantity: 1 },
      { number: 'B', date: '2028-03-02', kind: 'expires', quantity: 1 },
    ],
  });
  await page.goto('/list/dates');
  await page.locator('.date-soon .box .date-mark.badge-warn').waitFor();
  expect(await page.locator('.date-soon .date-mark.badge-bad').count()).toBe(0);
  expect(await page.locator('.date-past .box .date-mark.badge-bad').count()).toBe(1);
  expect(await page.locator('.date-soon .dated-box .date-mark').getAttribute('aria-label')).toBe('1 soon in Snacks');
  expect(await page.locator('.date-past .dated-box .date-mark').getAttribute('aria-label')).toBe('2 past dates in Snacks');
});
it('keeps the dates of what stayed at home while some of it is lent, without throwing it out', async () => {
  const { lendVersion: version } = await app.running.detail(food.id);
  const lot = food.lots!.find(({ number }) => number === 'Fresh');
  expect((await app.running.send('POST', `/api/loans/${food.id}`, { version, borrower: 'Ali', quantity: 1, lot })).ok).toBe(true);
  await page.goto('/');
  await page.locator('.date-flag', { hasText: '2 past' }).click();
  const lent = page.locator('.date-row', { hasText: 'Oat bites' });
  await lent.getByText('4 left · 1 lent').waitFor();
  expect(await lent.getByRole('button').count()).toBe(0);
  await lent.getByRole('link', { name: 'It is back' }).click();
  await on('It is back').waitFor();
});
