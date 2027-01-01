import { expect, test } from 'vitest';
import type { Catalog } from '../src/shared/types.js';
import { browserTests } from './browser.js';

const open = browserTests();

test('Kind suggests Payment alongside Receipt and still accepts a custom filing', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('note');
  const row = page.locator('.facts > div').filter({ hasText: /^Kind/ });
  for (const kind of ['Payment', 'Wire advice']) {
    await row.locator('.value').click();
    await button('Other').click();
    const input = page.getByRole('combobox', { name: 'Kind' });
    const choices = await input.evaluate((el: HTMLInputElement) => Array.from(el.list!.options, option => option.value));
    expect(choices).toEqual(expect.arrayContaining(['Payment', 'Receipt', 'Statement', 'Tax form', 'Report']));
    await input.fill(kind);
    await button('Save').click();
    await button('Dismiss').click();
    expect((await home.paper('note')).kind).toBe(kind);
    expect(await row.locator('.value span .icon').count()).toBe(kind === 'Payment' ? 1 : 0);
  }
});

test.each([
  ['amount', 'Amount', '$486.25'], ['sender', 'Sender', 'Cloverline Cards'], ['date', 'Date', 'Nov 14, 2026'],
] as const)('Unsure shows the payment %s and the corresponding part of the notice', async (key, label, value) => {
  const { page, visit } = await open({ between: async (_, path, next) => {
    if (path !== '/catalog') return;
    const catalog: Catalog = await (await next()).json();
    catalog.papers.find(p => p.id === 'payment')!.unsure = [key];
    catalog.queue.unshift({ id: 'payment', key });
    return Response.json(catalog);
  } });
  await visit('Unsure');
  await page.locator('.check .spot').waitFor();
  expect(await page.locator('.value-asked span').innerText()).toBe(label);
  expect(await page.locator('.value-asked b').innerText()).toContain(value);
});

test('the Payment filter and Payments shelf open a notice with editable facts and no receipt actions', async () => {
  const home = await open();
  const { page, button } = home;
  await home.visit('Library');
  await button('Filters').click();
  await page.getByRole('textbox', { name: 'Find a filter' }).fill('pay');
  await page.getByRole('checkbox', { name: 'Payment, 1', exact: true }).click();
  await page.locator('.filter-sheet > .primary').click();
  await button('Remove Payment').waitFor();
  await page.getByRole('heading', { name: /^Payments/ }).waitFor();
  expect(await page.locator('.cover[data-id]').count()).toBe(1);
  await page.locator('.cover[data-id="payment"]').click();
  await page.locator('.paper h1').waitFor();
  expect(await page.locator('.price').innerText()).toBe('$486.25');
  expect(await page.locator('.bill-details').innerText()).toMatch(/Cloverline Cards\s+Nov 14, 2026/);
  expect(await page.locator('.facts dt').allTextContents()).toEqual(['Sender', 'Date', 'Kind', 'Amount']);
  expect(await page.locator('.bill, .digital-actions').count()).toBe(0);
  expect(await button('Send to inventory').count()).toBe(0);
  await page.locator('.facts .value').filter({ hasText: '$486.25' }).click();
  await button('Other').click();
  await page.getByRole('textbox', { name: 'Amount' }).fill('487.25');
  await button('Save').click();
  await button('Dismiss').click();
  expect(await page.locator('.price').innerText()).toBe('$487.25');
  await button('Back').click();
  await button('Remove Payment').waitFor();
});
