import { expect, test } from 'vitest';
import type { Catalog, Paper } from '../src/shared/types.js';
import { browserTests } from './browser.js';

const start = browserTests();

test('the card shows net and gross; only detail has the grouped rows', async () => {
  const home = await start();
  const { page, button } = home;
  const card = (await home.catalog()).papers.find(paper => paper.id === 'pay');
  expect(card).not.toHaveProperty('paystub');
  const amounts = page.locator('[data-id="pay"] .amount');
  expect(await amounts.locator('b').innerText()).toBe('Net $1,834.30');
  expect(await amounts.locator('small').innerText()).toBe('Gross $2,332.75');
  await home.open('pay');
  const pay = page.locator('.paystub');
  expect(await pay.locator('.pay-period').innerText()).toMatch(/Dec 1\s*–\s*14, 2026/);
  expect(await pay.locator('.pay-head th:first-child').allTextContents()).toEqual([
    'Earnings', 'Statutory deductions', 'Other deductions', 'Benefits', 'Payments',
  ]);
  expect(await pay.getByRole('row', { name: /Overtime/ }).locator('td').allTextContents()).toEqual(['4', '40.6875', '162.75', '651.00']);
  expect(await pay.getByRole('row', { name: /Medicare/ }).locator('td').allTextContents()).toEqual(['-33.82', '-796.06']);
  expect(await pay.locator('button').count()).toBe(2);
  expect(await page.locator('.paper').evaluate(node => node.scrollWidth)).toBe(382);
  for (const [label, key, value] of [['Gross', 'gross', '2340.05'], ['Net', 'amount', '1841.60']] as const) {
    await pay.getByRole('button', { name: new RegExp(label) }).click();
    await button('Other').click();
    await pay.getByRole('textbox', { name: label }).fill(value);
    await button('Save').click();
    await button('Dismiss').click();
    expect((await home.paper('pay')).fields[key]).toMatchObject({ value: `USD${value}`, corrected: true });
  }
  await page.locator('.facts > div').filter({ hasText: /^Date/ }).locator('.value').click();
  await button('Other').click();
  await page.getByRole('combobox', { name: 'Day' }).selectOption('17');
  await button('Save').click();
  await button('Dismiss').click();
  expect((await home.paper('pay')).date).toBe('2026-12-17');
  await button('Back').click();
  expect(await amounts.locator('b').innerText()).toBe('Net $1,841.60');
  expect(await amounts.locator('small').innerText()).toBe('Gross $2,340.05');
});

test('incomplete readings show failed checks and leave a missing gross editable', async () => {
  const home = await start({ between: async (method, path, next) => {
    if (method !== 'GET' || path !== '/papers/pay') return;
    const paper: Paper = await (await next()).json();
    delete paper.gross;
    delete paper.fields.gross;
    paper.paystub = { end: '2026-12-14', rows: [], failed: ['hours', 'gross'], adp: true };
    return Response.json(paper);
  } });
  const { page } = home;
  await home.open('pay');
  expect(await page.locator('.pay-period').innerText()).toContain('Through Dec 14, 2026');
  expect(await page.locator('.pay-check').innerText()).toBe('Check: hours, gross');
  expect(await page.locator('.pay-head').count()).toBe(0);
  await page.getByRole('button', { name: 'Gross Add' }).click();
  expect(await page.getByRole('textbox', { name: 'Gross' }).inputValue()).toBe('');
  expect(await page.getByRole('textbox', { name: 'Currency' }).inputValue()).toBe('USD');
});

test('a card with both totals in doubt marks the gross too', async () => {
  const home = await start({ between: async (method, path, next) => {
    if (method !== 'GET' || path !== '/catalog') return;
    const catalog: Catalog = await (await next()).json();
    catalog.papers.find(paper => paper.id === 'pay')!.unsure = ['amount', 'gross'];
    return Response.json(catalog);
  } });
  const card = home.page.locator('[data-id="pay"]');
  await card.getByRole('button', { name: 'Net, not certain' }).waitFor();
  expect(await card.getByRole('button', { name: 'Net, not certain' }).count()).toBe(1);
  expect(await card.locator('.amount small').innerText()).toMatch(/Gross \$2,332\.75\s*\?/);
});
