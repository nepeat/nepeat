import { expect, test } from 'vitest';
import { browserTests } from './browser.js';

const open = browserTests();

test('today and yesterday’s payments are labelled separately and open the original bills', async () => {
  const home = await open();
  const { page } = home;
  await home.elsewhere('vet', { key: 'due', value: (await home.catalog()).today });
  await home.elsewhere('knife', { key: 'due', value: '2026-12-27' });
  await page.reload();
  await page.locator('.today').waitFor();
  expect(await page.locator('.ahead').innerText()).not.toContain('Dental cleaning');
  const due = page.locator('.today + ul .coming').filter({ hasText: 'Dental cleaning' });
  expect(await due.count()).toBe(1);
  expect(await due.innerText()).toContain('286.40');
  expect(await due.innerText()).toContain('Due today');
  expect(await page.locator('.today + ul .coming').filter({ hasText: 'Knife and whetstone' }).innerText()).toContain('Past due');
  await due.click();
  await page.locator('.paper h1').getByText('Dental cleaning').waitFor();
});

test('a cleared deadline and a missing end date can be added after reload', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('vet');
  await page.locator('.facts > div').filter({ hasText: /^Due/ }).locator('.value').click();
  await button('No due').click();
  await button('Dismiss').click();
  await page.reload();
  await page.locator('.today').waitFor();
  if (!await page.locator('.paper').count()) await home.open('vet');
  for (const [key, name] of [['due', 'Add due date'], ['ends', 'Add end date']] as const) {
    await button(name).waitFor();
    expect(await button(name).count()).toBe(1);
    await button(name).click();
    await page.getByLabel('Year', { exact: true }).fill('2027');
    await button('Save').click();
    await expect.poll(async () => (await home.paper('vet'))[key]).toBe('2027');
    await button('Dismiss').click();
    await button(name).waitFor({ state: 'detached' });
    expect(await button(name).count()).toBe(0);
  }
});

test('an invoice is filed as a bill with both receipt actions', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('vet');
  await page.locator('.facts > div').filter({ hasText: /^Kind/ }).locator('.value').click();
  await button('Other').click();
  await page.getByRole('combobox', { name: 'Kind' }).fill('Invoice');
  await button('Save').click();
  await button('Dismiss').click();
  expect(await button('Add receipt number').count()).toBe(1);
  expect(await button('Upload digital').count()).toBe(1);
  expect((await home.paper('vet')).kind).toBe('Bill');
});

test('the amount editor accepts dinars but refuses excess precision', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('vet');
  await page.locator('.bill .line').filter({ hasText: 'Total' }).click();
  await button('Other').click();
  const amount = page.getByRole('textbox', { name: 'Amount' });
  await amount.fill('12.345');
  await button('Save').click();
  expect(await amount.evaluate((node: HTMLInputElement) => node.checkValidity())).toBe(false);
  await page.getByRole('textbox', { name: 'Currency' }).fill('KWD');
  await button('Save').click();
  await expect.poll(async () => (await home.paper('vet')).amount).toBe('KWD12.345');
});
