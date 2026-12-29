import { expect, test } from 'vitest';
import type { Page } from 'playwright-core';
import { browserTests } from './browser.js';

const open = browserTests();
const focused = (page: Page) => page.evaluate(() => {
  const node = document.activeElement!;
  return node.closest('[data-id]')?.getAttribute('data-id') ?? node.getAttribute('aria-label') ?? node.textContent;
});

test.each([[382, 580], [1280, 800]])('closing a paper gives the focus back to its card (%i wide)', async (width, height) => {
  const { page, button } = await open({ width, height });
  await page.locator('[data-id="vet"] .over').focus();
  await page.keyboard.press('Enter');
  await page.locator('.paper h1').waitFor();
  if (width < 1104) expect(await focused(page)).toBe('Dental cleaning, Biscuit');
  await page.locator('.leaves button').first().focus();
  await page.keyboard.press('Enter');
  await page.locator('dialog').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('dialog').waitFor({ state: 'detached' });
  expect(await focused(page)).toBe('Page 1');
  await button('Back').focus();
  await page.keyboard.press('Enter');
  await page.locator('.paper').waitFor({ state: 'detached' });
  expect(await focused(page)).toBe('vet');
});

test('Escape in a small editor closes that and not the paper beside it', async () => {
  const { page } = await open({ width: 1280, height: 800 });
  await page.locator('[data-id="vet"] .over').focus();
  await page.keyboard.press('Enter');
  await page.locator('.paper h1').waitFor();
  await page.locator('[data-id="vet"] .guess').click();
  await page.locator('.fix .answers button').first().focus();
  await page.keyboard.press('Escape');
  await page.locator('.fix').waitFor({ state: 'detached' });
  expect(await page.evaluate(() => document.activeElement!.className)).toBe('guess');
  await page.keyboard.press('Escape');
  await page.locator('.paper').waitFor({ state: 'detached' });
});
