import type { Page } from 'playwright-core';
import { expect, test } from 'vitest';
import { browserTests } from './browser.js';

const open = browserTests();
const names = ['Settings', 'Connections', 'Admin', 'Deleted', 'Sign out'];
const more = (page: Page) => page.locator('.more-menu > button');

test('wheeling outside More only scrolls Timeline after closing the menu', async () => {
  const { page } = await open();
  await more(page).click();
  await page.locator('.more-pages').waitFor();
  const top = await page.evaluate(() => scrollY);
  await page.mouse.move(24, 32);
  await page.mouse.wheel(0, 240);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await page.evaluate(() => scrollY)).toBe(top);
  await page.keyboard.press('Escape');
  await page.locator('.more-pages').waitFor({ state: 'detached' });
  await page.mouse.wheel(0, 240);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(top);
});

test.each([[382, 580], [466, 678], [594, 368], [669, 951], [844, 390], [951, 669]] as const)(
  'More holds what a desktop has in its sidebar, on the screen and one line each (%i × %i)', async (width, height) => {
    const { page, visit } = await open({ width, height });
    await visit('Library');
    expect(await page.locator('.account').count()).toBe(0);
    await more(page).click();
    expect((await page.locator('.more-pages .account > *').allInnerTexts()).map(text => text.trim())).toEqual(names);
    expect(new Set(await page.locator('.more-pages .icon').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().x))).size).toBe(1);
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

test.each([[382, 580], [1280, 720]])('redaction is switched on and off in Settings, and stays after a reload (%i × %i)', async (width, height) => {
  const home = await open({ width, height });
  const { page, button } = home;
  await home.redact();
  await page.locator('.desk.redacting').waitFor();
  await page.reload();
  await page.locator('.desk.redacting').waitFor();
  if (width < 1104) await more(page).click();
  expect(await page.locator('.account input').count()).toBe(0);
  await button('Settings').click();
  const first = page.locator('.preferences input').first();
  expect(await first.isChecked()).toBe(true);
  await first.uncheck();
  await page.locator('.desk:not(.redacting)').waitFor();
});

test('the foot of the sidebar is two rows of two', async () => {
  const { page } = await open({ width: 1280, height: 720 });
  const boxes = await page.locator('.side .account > *').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON() as DOMRect));
  expect([boxes.length, new Set(boxes.map(box => box.x)).size, new Set(boxes.map(box => box.y)).size]).toEqual([4, 2, 2]);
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

test('the arrow keys and the first letter move through More, and the page behind it stays', async () => {
  const { page } = await open();
  const focused = () => page.evaluate(() => document.activeElement!.textContent.trim());
  const press = async (...keys: string[]) => {
    for (const key of keys) await page.keyboard.press(key);
    return focused();
  };
  const top = await page.evaluate(() => scrollY);
  await more(page).focus();
  await press('Enter');
  await page.locator('.more-pages').waitFor();
  expect(await press('ArrowDown')).toBe('Settings');
  expect(await press('ArrowDown', 'ArrowDown')).toBe('Admin');
  expect(await press('ArrowUp')).toBe('Connections');
  expect(await press('s')).toBe('Sign out');
  expect(await press('s')).toBe('Settings');
  expect(await press('ArrowUp')).toBe('Sign out');
  expect(await press('ArrowDown')).toBe('Settings');
  expect(await press('x')).toBe('Settings');
  expect(await page.evaluate(() => scrollY)).toBe(top);
  await press('Escape');
  await page.locator('.more-pages').waitFor({ state: 'detached' });
  expect(await focused()).toBe('More');
  await press('Enter');
  expect(await press('ArrowUp', 'ArrowUp')).toBe('Deleted');
  expect(await press('ArrowUp', 'ArrowUp', 'Enter')).not.toBe('More');
  await page.getByRole('dialog').waitFor();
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
