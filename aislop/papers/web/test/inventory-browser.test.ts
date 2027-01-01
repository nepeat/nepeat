import { expect, test } from 'vitest';
import type { Inventory } from '../src/shared/types.js';
import { browserTests, failure } from './browser.js';

const open = browserTests();
const url = 'https://inventory.example.com/orders/invoices/vet?household=1';
const SIZES = [[382, 580], [669, 867], [1400, 844]] as const;

test('a refund shows its sign and is not offered as a purchase', async () => {
  const { page, button, open: show, log } = await open({ between: async (_, path, next) => {
    if (path === '/papers/vet') return Response.json({ ...await (await next()).json(), amount: 'USD-25.00' });
  } });
  await show('vet');
  await page.locator('.paper .price').getByText('-$25.00').waitFor();
  expect(await button('Send to inventory').count()).toBe(0);
  expect(log.filter(line => line.includes('inventory'))).toEqual([]);
});

test.each(SIZES)('a bill is sent, corrected and then shows its order, at %i × %i', async (width, height) => {
  let state: Inventory = { state: 'none' };
  const sent: unknown[] = [];
  const { page, button, open: show } = await open({ width, height, between: (method, path, _, body) => {
    if (!path.endsWith('/inventory')) return;
    if (method === 'POST') {
      sent.push(JSON.parse(String(body)));
      state = { state: 'waiting', url };
    }
    return Response.json(state);
  } });
  await show('vet');
  await button('Send to inventory').click();
  await page.getByText('Sent to inventory').waitFor();
  expect(await page.getByRole('link', { name: 'Open', exact: true }).getAttribute('href')).toBe(url);
  await button('Send again').click();
  await expect.poll(() => sent).toEqual([{}, {}]);
  await button('Send again').waitFor();
  expect(await page.locator('html').evaluate(html => html.scrollWidth <= html.clientWidth)).toBe(true);

  // Somebody paired it, and comes back to this page.
  state = { state: 'paired', order: 17, url: 'https://inventory.example.com/orders/17?household=1' };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByText('Paired in inventory').waitFor();
  expect(await page.getByRole('link', { name: 'Order 17' }).getAttribute('href')).toBe(state.url);
  expect(await button('Send again').count()).toBe(0);
});

test('it says why sending failed, and can be pressed again', async () => {
  let isDown = true;
  const { page, button, open: show } = await open({ between: (_, path) => {
    if (path.endsWith('/inventory') && isDown) return failure(503, 'Inventory does not answer. Try again.');
  } });
  await show('vet');
  await button('Send to inventory').click();
  await page.getByRole('alert').filter({ hasText: 'Inventory does not answer' }).waitFor();
  isDown = false;
  await button('Send to inventory').click();
  await page.getByText('Sent to inventory').waitFor();
  expect(await page.getByRole('alert').count()).toBe(0);
});

test('somebody with several households chooses one', async () => {
  const sent: unknown[] = [];
  const { page, button, open: show } = await open({ between: (method, path, _, body) => {
    if (method !== 'POST' || !path.endsWith('/inventory')) return;
    const asked = JSON.parse(String(body));
    sent.push(asked);
    if (!asked.household) return Response.json({ error: 'Choose a household', households: [{ id: 1, name: 'Maple Lodge' }, { id: 2, name: 'Elm Street' }] }, { status: 409 });
  } });
  await show('vet');
  await button('Send to inventory').click();
  await page.getByRole('dialog', { name: 'Which household?' }).getByRole('button', { name: 'Elm Street' }).click();
  await page.getByText('Sent to inventory').waitFor();
  expect(sent).toEqual([{}, { household: 2 }]);
});

test('only bills and receipts have it, and only when there is an inventory', async () => {
  const { button, open: show, page } = await open();
  await show('rent');
  expect(await button('Send to inventory').count()).toBe(0);
  await page.context().close();
  const without = await open({ between: async (_, path, next) => {
    if (path === '/catalog') return Response.json({ ...await (await next()).json(), inventory: false });
  } });
  await without.open('vet');
  expect(await without.button('Send to inventory').count()).toBe(0);
  expect(without.log.filter(line => line.includes('inventory'))).toEqual([]);
});
