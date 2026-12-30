import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it, vi } from 'vitest';
import type { CountedProduct } from '../src/shared/types.js';
import { DEFAULT_GRID } from '../src/shared/cases.js';
import { openChromium, serveBrowserApp } from './browser-app.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 1440, height: 900 } });
});
afterEach(async () => {
  await page.close();
  await app.close();
});

const button = (name: string | RegExp) => page.locator('main, dialog').getByRole('button', { name, exact: true }).last();
const field = (name: string | RegExp) => page.locator('main, dialog').getByLabel(name, { exact: true }).last();
let changes = 0;
/** Something is changed on another device, and this page has loaded all it shows again. */
async function elsewhere(change: () => Promise<unknown>) {
  await change();
  const name = `Low ${++changes}`;
  const count = page.locator('.side nav a[href="/list/low"] b');
  const before = Number(await count.count() && await count.innerText());
  await app.running.add({ type: 'consumable', name, level: 'low' });
  await expect.poll(async () => Number(await count.count() && await count.innerText())).toBe(before + 1);
  await page.waitForLoadState('networkidle');
}

it('keeps a note and an amount that are being filled in, and shows what changes behind them', async () => {
  const tape = await app.running.add({ type: 'consumable', name: 'Tape', quantity: 9 });
  await page.goto(`/${tape.code}`);
  await field('amount').fill('4');
  await button('Add note').click();
  await field('Note').fill('Half a');
  await elsewhere(() => app.running.act(tape.code, 'pick', { take: 2 }));
  await page.locator('main').getByText(/\b7\b/).first().waitFor();
  expect(await field('Note').inputValue()).toBe('Half a');
  await button('Cancel').click();
  await page.keyboard.press('Escape');
  expect(await page.locator('main').getByLabel('amount', { exact: true }).inputValue()).toBe('4');
});

it('keeps the name of a borrower that is being typed, also when others are lent something', async () => {
  const drill = await app.running.add({ name: 'Drill' });
  const saw = await app.running.add({ name: 'Saw' });
  await page.goto(`/${drill.code}`);
  await button('Lend to a friend').click();
  await field('Lend to').fill('Sa');
  await elsewhere(async () => {
    const { lendVersion: version } = await app.running.detail(saw.code);
    expect((await app.running.send('POST', `/api/loans/${saw.id}`, { borrower: 'Sam', version })).status).toBeLessThan(300);
  });
  expect(await field('Lend to').inputValue()).toBe('Sa');
  expect(await button('Sam').count()).toBe(0);
});

it('keeps the form for lending when the same thing is lent elsewhere, and says so on sending', async () => {
  const drill = await app.running.add({ name: 'Drill' });
  await page.goto(`/${drill.code}`);
  await button('Lend to a friend').click();
  await field('Lend to').fill('Sam');
  await elsewhere(async () => {
    const { lendVersion: version } = await app.running.detail(drill.code);
    expect((await app.running.send('POST', `/api/loans/${drill.id}`, { borrower: 'Kim', version })).status).toBeLessThan(300);
  });
  expect(await field('Lend to').inputValue()).toBe('Sam');
  await button('Lend').click();
  await page.locator('dialog').getByRole('alert').waitFor();
  expect((await app.running.thing(drill.code)).loan).toMatchObject({ borrower: 'Kim' });
});

it('keeps every field of a type that is being edited', async () => {
  const lamp = { vendor: 'Example', name: 'Lamp', model: 'L-10', partNumbers: ['B-1'] };
  const { id } = await (await app.running.send('POST', '/api/products', lamp)).json() as CountedProduct;
  await page.goto(`/types/${id}/edit`);
  await field(/^Model/).fill('L-11');
  await elsewhere(() => app.running.send('PUT', `/api/products/${id}`, { ...lamp, vendor: 'Sample', model: 'L-12' }));
  expect(await field(/^Model/).inputValue()).toBe('L-11');
  expect(await field(/^Vendor/).inputValue()).toBe('Example');
});

it('keeps what is being put into a compartment', async () => {
  const box = await app.running.add({ type: 'bin', name: 'Case', grid: DEFAULT_GRID });
  await page.goto(`/${box.code}`);
  await page.locator('.drawer-panel .cell').first().click();
  await field('Name').fill('Scr');
  await field('Quantity').fill('12');
  await elsewhere(() => app.running.add({ type: 'consumable', name: 'Nuts', parent: box.id, compartment: 'B1', quantity: 3 }));
  expect(await field('Name').inputValue()).toBe('Scr');
  expect(await field('Quantity').inputValue()).toBe('12');
});

it('keeps how many of a lot to throw out', async () => {
  const oats = await app.running.add({ type: 'consumable', name: 'Oats', food: true, lots: [{ number: 'Old', date: '2020-02-19', kind: 'best_by', quantity: 5 }] });
  await page.goto('/list/dates');
  await button('Some').click();
  await field('How many to throw out').fill('3');
  await elsewhere(() => app.running.add({ type: 'consumable', name: 'Rusks', food: true, lots: [{ number: 'Older', date: '2020-01-19', kind: 'best_by', quantity: 2 }] }));
  await page.locator('main').getByText('Rusks').first().waitFor();
  expect(await page.locator('main').getByLabel('How many to throw out', { exact: true }).inputValue()).toBe('3');
  expect((await app.running.thing(oats.code)).quantity).toBe(5);
});

it('keeps the factory login that is being edited', async () => {
  const server = await app.running.add({ name: 'Server', factoryLogin: { username: 'SampleUser', password: 'Test-Login!42', hostname: '' } });
  await page.goto(`/${server.code}/edit`);
  await button('Edit factory login').click();
  await field('User name').fill('Other');
  let asked = 0;
  page.on('request', (request) => void (request.url().endsWith('/factory-login') && asked++));
  await elsewhere(() => app.running.act(server.code, 'use', {}).catch(() => undefined));
  expect(await field('User name').inputValue()).toBe('Other');
  expect(await field('Password').inputValue()).toBe('Test-Login!42');
  expect(asked).toBe(0);
});
