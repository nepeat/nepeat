import type { Page } from 'playwright-core';
import { expect, test } from 'vitest';
import { browserTests } from './browser.js';

const open = browserTests();
const names = ['Redaction', 'Settings', 'Connections', 'Admin', 'Sign out'];
const more = (page: Page) => page.locator('.more-menu > button');

test.each([[382, 580], [466, 678], [594, 368], [669, 951], [844, 390], [951, 669]] as const)(
  'More holds what a desktop has in its sidebar, on the screen and one line each (%i × %i)', async (width, height) => {
    const { page, visit } = await open({ width, height });
    await visit('Library');
    expect(await page.locator('.account').count()).toBe(0);
    await more(page).click();
    expect((await page.locator('.more-pages .account > *').allInnerTexts()).map(text => text.trim())).toEqual(names);
    const menu = (await page.locator('.more-pages').boundingBox())!;
    expect([menu.x >= 8, menu.y >= 8, menu.x + menu.width <= width - 8, menu.y + menu.height <= height - 8]).toEqual([true, true, true, true]);
    expect(await page.locator('.more-pages').evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(0);
    const lines = await page.locator('.tabs > button, .more-menu > button').evaluateAll(nodes => nodes.map(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const { left, right } = node.getBoundingClientRect();
      const text = [...node.childNodes].find(child => child.nodeType === Node.TEXT_NODE)!;
      range.selectNode(text);
      const box = range.getBoundingClientRect();
      return range.getClientRects().length === 1 && box.left >= left && box.right <= right;
    }));
    expect(lines).toEqual([true, true, true, true, true]);
  });

test('one tap turns redaction on, and More says so while its menu is closed', async () => {
  const { page } = await open();
  await more(page).click();
  const redaction = page.getByRole('checkbox', { name: 'Redaction' });
  await page.locator('.more-pages .switch').click();
  expect(await redaction.isChecked()).toBe(true);
  await page.locator('.desk.redacting').waitFor();
  await page.mouse.click(60, 200);
  await page.locator('.more-pages').waitFor({ state: 'detached' });
  await page.locator('.more-icon i').waitFor();
  await page.getByRole('button', { name: 'More, redaction on' }).click();
  await page.locator('.more-pages .switch').click();
  expect(await redaction.isChecked()).toBe(false);
  expect(await page.locator('.more-icon i').count()).toBe(0);
});

test('a tap outside, Escape, Back, another tab and a choice close More, and nothing else happens', async () => {
  const { page, visit, button, open: paper } = await open();
  const menu = page.locator('.more-pages');
  const gone = () => menu.waitFor({ state: 'detached' });
  const card = page.locator('.coming').first();
  const { x, y } = (await card.boundingBox())!;
  await more(page).click();
  await page.mouse.click(x + 20, y + 10);
  await gone();
  expect(await page.locator('.paper').count()).toBe(0);
  await more(page).click();
  await visit('Library');
  await gone();
  await more(page).click();
  await page.goBack();
  await gone();
  await more(page).click();
  await button('Settings').click();
  await gone();
  await page.getByRole('dialog').getByText('Add rule').waitFor();
  await button('Close').click();
  expect(await more(page).evaluate(node => node === document.activeElement)).toBe(true);
  await more(page).click();
  await page.locator('.tabs > button').first().evaluate((node: HTMLElement) => node.click());
  await gone();
  await paper('vet');
  await more(page).click();
  await page.keyboard.press('Escape');
  await gone();
  expect(await page.locator('.paper h1').count()).toBe(1);
  expect(await more(page).evaluate(node => node === document.activeElement)).toBe(true);
});

test('a notice does not lie over the menu', async () => {
  const { page, button, open: paper } = await open();
  await paper('vet');
  await button('Paper actions').click();
  await button('Delete').click();
  await button('Undo').waitFor();
  await more(page).click();
  await button('Sign out').click({ trial: true });
});
