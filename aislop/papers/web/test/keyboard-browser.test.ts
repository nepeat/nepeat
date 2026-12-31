import { expect, test } from 'vitest';
import type { Page } from 'playwright-core';
import { browserTests, failure } from './browser.js';

const open = browserTests();

test('Escape from a missing date restores its Add button', async () => {
  const home = await open({ width: 1280, height: 800 });
  await home.open('warranty');
  const add = home.button('Add due date');
  await add.click();
  await expect.poll(() => home.page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Year');
  await home.page.keyboard.press('Escape');
  await add.and(home.page.locator(':focus')).waitFor();
  expect(await add.evaluate(node => node === document.activeElement)).toBe(true);
});

test.each(['choices', 'Other'])('Escape closes the field, not the paper, from %s', async mode => {
  const home = await open({ width: 1280, height: 800 });
  const { page, button } = home;
  await home.open('vet');
  const sender = page.locator('.facts .value').first();
  await sender.click();
  if (mode === 'Other') {
    await button('Other').click();
    await page.getByRole('textbox', { name: 'Sender' }).focus();
  } else await button('Other').focus();
  await page.keyboard.press('Escape');
  expect(await page.locator('.paper').isVisible()).toBe(true);
  expect(await page.locator('.choices').count()).toBe(0);
  expect(await sender.evaluate(node => node === document.activeElement)).toBe(true);
});

test('Escape cannot drop a correction while Save is pending', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page, button } = home;
  await home.open('warranty');
  await page.locator('.facts .value').first().click();
  await button('Other').click();
  const sender = page.getByRole('textbox', { name: 'Sender' });
  await sender.fill('Acme');
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  home.between = async (_, path) => {
    if (!path.endsWith('/changes')) return;
    await pending;
    return failure(503);
  };
  await sender.press('Enter');
  await expect.poll(() => button('Save').isDisabled()).toBe(true);
  await page.keyboard.press('Escape');
  finish();
  await page.getByRole('alert').waitFor();
  expect(await sender.inputValue()).toBe('Acme');
});

test('Escape on a changed description offers to keep typing', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page, button } = home;
  await home.open('warranty');
  await button('Add description').click();
  const editor = page.getByRole('textbox', { name: 'Description' });
  await editor.waitFor();
  await page.keyboard.type('Check refund');
  await editor.press('Escape');
  expect(await editor.isVisible()).toBe(true);
  await button('Keep editing').click();
  expect(await editor.innerText()).toBe('Check refund');
  expect(await editor.evaluate(node => node === document.activeElement)).toBe(true);
});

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
