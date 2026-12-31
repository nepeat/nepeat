import { expect, test } from 'vitest';
import type { Page } from 'playwright-core';
import { browserTests, failure, type Between, type Home } from './browser.js';

const open = browserTests();
const pictures = (home: Home) => home.log.filter(line => /\/pages\/\d+\?|\/layout(?!.*image=false)/.test(line));
const page1 = (page: Page) => page.locator('.leaf[data-page="1"]');

async function look(home: Home, id = 'groceries') {
  await home.open(id);
  await home.page.locator('.paper .leaves button').first().click();
  await home.page.locator('.viewer .leaf').first().waitFor();
}
async function text(home: Home) {
  await home.button('Text').click();
  await home.page.locator('.read-line').first().waitFor();
}
/** What is copied, because a browser may not let a test see it. */
async function clipboard(page: Page) {
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: (text: string) => { document.body.dataset['copied'] = text; return Promise.resolve(); } },
  }));
  return () => page.evaluate(() => document.body.dataset['copied']);
}
const rule = (text: string): Between => (_, path) => path === '/redaction' ?
  Response.json({ profile: 'local', revision: 1, rules: [{ kind: 'text', text, label: '', enabled: true }] }) : undefined;

test.each([[382, 680], [449, 800], [1280, 800]])('the rows of a receipt are readable without its picture, and the head fits (%i wide)', async (width, height) => {
  let isSlow = false;
  const home = await open({ width, height, between: (_, path) => isSlow && /\/pages\/\d+\?/.test(path) ? 'none' : undefined });
  const { page, button } = home;
  await home.open('groceries');
  isSlow = true;
  await page.locator('.paper .leaves button').first().click();
  await text(home);
  const loaded = pictures(home).length;
  expect(await button('Text').getAttribute('aria-pressed')).toBe('true');
  const row = page.locator('.read-row').filter({ hasText: 'Oat milk' }).first();
  expect(await row.locator('.read-line').allTextContents()).toEqual(['Oat milk, 1 l', '2 x 3.99', '7.98']);
  const tops = await row.locator('.read-line').evaluateAll(cells => cells.map(cell => cell.getBoundingClientRect().top));
  expect(new Set(tops).size).toBe(1);
  const ends = await page.locator('.read-row').filter({ hasText: /Oat milk|Rye bread/ }).evaluateAll(rows =>
    rows.slice(0, 2).map(row => row.lastElementChild!.getBoundingClientRect().right));
  expect(Math.abs(ends[0]! - ends[1]!)).toBeLessThan(2);
  expect(await page1(page).locator('.unsure').allTextContents()).toEqual(['Cumin']);
  expect(await page.locator('.viewer header').evaluate(head => {
    const items = [...head.querySelectorAll('button, a')].map(item => item.getBoundingClientRect());
    return { rows: new Set(items.map(item => item.top)).size, low: items.some(item => item.height < 44), over: head.scrollWidth - head.clientWidth };
  })).toEqual({ rows: 1, low: false, over: 0 });
  expect(await page.locator('.text-lines').first().evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
  await page.locator('.viewer .preview').evaluate(node => { node.scrollTop = 1e6; });
  await page.locator('.leaf[data-page="2"] .read-line').first().waitFor();
  expect(pictures(home).length).toBe(loaded);
});

test('changing between the picture and the text stays on the page', async () => {
  const home = await open();
  const { page, button } = home;
  await home.visit('Library');
  await page.locator('[data-id="w-manual"] .over').first().click();
  await button('Page 1').click();
  await page.locator('.leaf[data-page="1"] .page-text').waitFor();
  const title = () => page.locator('.viewer').getAttribute('aria-label');
  await page.getByRole('slider', { name: 'Go to page' }).fill('118');
  await expect.poll(title).toBe('Page 118 of 212');
  await text(home);
  await page.locator('.leaf[data-page="118"] .read-line').first().waitFor();
  expect(await title()).toBe('Page 118 of 212');
  expect(await page.locator('.leaf[data-page="118"]').innerText()).toContain('Page 118');
  await button('Next').click();
  await expect.poll(title).toBe('Page 119 of 212');
  await page.locator('.leaf[data-page="119"] .read-line').first().waitFor();
  expect(await page.locator('.leaf').count()).toBeLessThanOrEqual(8);
  await button('Page').click();
  await page.locator('.leaf[data-page="119"] .page-text').waitFor();
  expect(await title()).toBe('Page 119 of 212');
  expect(await page.locator('.read-line').count()).toBe(0);
});

test('find marks and reaches hits in the text, also on pages far away', async () => {
  const home = await open();
  const { page, button } = home;
  await home.visit('Library');
  await page.locator('[data-id="w-manual"] .over').first().click();
  await button('Page 1').click();
  await text(home);
  await button('Find').click();
  await page.getByRole('searchbox', { name: 'Find in this paper' }).fill('E18');
  const count = page.locator('.find output');
  const now = page.locator('mark.hit.now');
  await expect.poll(() => count.innerText()).toMatch(/^1 \/ [1-9]/);
  const total = Number((await count.innerText()).split(' / ')[1]);
  for (let i = 1; i <= total; i++) {
    await expect.poll(() => count.innerText()).toBe(`${i} / ${total}`);
    await expect.poll(() => now.first().evaluate(node => {
      const view = node.closest('.preview')!.getBoundingClientRect(), { top, bottom } = node.getBoundingClientRect();
      return top >= view.top && bottom <= view.bottom;
    }).catch(() => false)).toBe(true);
    expect((await now.first().innerText()).toLowerCase()).toBe('e18');
    await button('Next hit').click();
  }
  expect(pictures(home).filter(line => line.includes('size=full') && !/pages\/[1-4]\?/.test(line))).toEqual([]);
});

test('the text of a page is copied, and of a selection only that, with a tab between the cells', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page, button } = home;
  await look(home);
  await text(home);
  const copied = await clipboard(page);
  await button('Copy').first().click();
  await button('Copied').waitFor();
  expect((await copied())!.split('\n')).toEqual(expect.arrayContaining(['Oat milk, 1 l\t2 x 3.99\t7.98', 'Rye bread\t4.50']));
  await button('Copied').waitFor({ state: 'detached' });
  const selected = await page.evaluate(() => {
    const line = (words: string) => [...document.querySelectorAll('.read-line')].find(node => node.textContent!.startsWith(words))!;
    const letters = document.createTreeWalker(line('Oat milk'), NodeFilter.SHOW_TEXT).nextNode()!;
    getSelection()!.setBaseAndExtent(letters, 4, line('4.50'), line('4.50').childNodes.length);
    const data = new DataTransfer();
    document.querySelector('.viewer')!.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
    return data.getData('text/plain');
  });
  expect(selected).toBe('milk, 1 l\t2 x 3.99\t7.98\nRye bread\t4.50');
  await page.locator('.viewer .preview').evaluate(node => { node.scrollTop = 1e6; });
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => getSelection()!.isCollapsed)).toBe(false);
});

test('what is covered cannot be read, found or copied in the text', async () => {
  const home = await open({ between: rule('Oat milk') });
  const { page, button } = home;
  await home.redact();
  await look(home);
  await text(home);
  const copied = await clipboard(page);
  expect(await page.locator('.read-line').filter({ hasText: '████' }).count()).toBeGreaterThan(0);
  expect(await page.locator('.viewer').evaluate(node => /oat milk/i.test(node.outerHTML))).toBe(false);
  await button('Copy').first().click();
  await expect.poll(copied).toContain('████');
  expect(await copied()).not.toMatch(/oat milk/i);
  await button('Find').click();
  const field = page.getByRole('searchbox', { name: 'Find in this paper' });
  await field.fill('oat milk');
  await expect.poll(() => page.locator('.find output').innerText()).toBe('0');
  await field.fill('rye bread');
  await expect.poll(() => page.locator('.find output').innerText()).toMatch(/^1 \//);
});

test('what Sonnet read stands apart from what the reader did, and is searched while it is shown', async () => {
  const words = 'Only Sonnet saw this\nOat milk 7.98';
  const home = await open({ between: async (_, path, next) => {
    if (path.includes('/pages/1/layout')) return Response.json({ ...await (await next()).json(), sonnet: words });
    if (!path.endsWith('/pages?text=true')) return;
    const [first, ...others] = await (await next()).json();
    return Response.json([{ ...first, sonnet: words }, ...others]);
  } });
  const { page, button } = home;
  await look(home);
  await text(home);
  expect(await button('Reader').getAttribute('aria-pressed')).toBe('true');
  expect(await page.locator('.viewer').innerText()).not.toContain('Only Sonnet');
  await button('Find').click();
  await page.getByRole('searchbox', { name: 'Find in this paper' }).fill('only sonnet');
  const count = page.locator('.find output');
  await expect.poll(() => count.innerText()).toBe('0');
  await button('Sonnet').click();
  expect(await page1(page).locator('.read-line').allTextContents()).toEqual(words.split('\n'));
  await expect.poll(() => count.innerText()).toBe('1 / 1');
  expect(await page.locator('mark.hit.now').innerText()).toBe('Only Sonnet');
  await page.locator('.viewer .preview').evaluate(node => { node.scrollTop = 1e6; });
  const second = page.locator('.leaf[data-page="2"]');
  await second.locator('.read-line').first().waitFor();
  expect(await second.innerText()).toContain('Reader');
  await button('Reader').click();
  await expect.poll(() => count.innerText()).toBe('0');
});

test('what Sonnet reads comes while the text is open, and is covered too', async () => {
  const home = await open({ between: rule('Oat milk') });
  const { page, button } = home;
  await home.redact();
  await home.open('groceries');
  await home.reparse();
  await page.locator('.paper .leaves button').first().click();
  await text(home);
  await button('Find').click();
  await page.getByRole('searchbox', { name: 'Find in this paper' }).fill('rye bread');
  await expect.poll(() => page.locator('.find output').innerText()).toMatch(/^1 \//);
  await button('Sonnet').first().click();
  const lines = page1(page).locator('.read-line');
  await expect.poll(() => lines.count()).toBe(5);
  expect((await lines.allTextContents()).join(' ')).toContain('████');
  expect(await page.locator('.viewer').evaluate(node => /oat milk/i.test(node.outerHTML))).toBe(false);
  await page.getByRole('searchbox', { name: 'Find in this paper' }).fill('Fennimore');
  await expect.poll(() => page.locator('.find output').innerText()).toBe('1 / 1');
});

test('a page without text says so, one that is not read or does not come too', async () => {
  let isBroken = true;
  const home = await open({ height: 800, between: (_, path) =>
    path.includes('/pages/1/layout') ? Response.json({ lines: [] }) :
      path.includes('/pages/2/layout') && isBroken ? failure(503) : undefined });
  const { page, button } = home;
  await look(home);
  await button('Text').click();
  await page1(page).getByText('No text', { exact: true }).waitFor();
  expect(await page1(page).getByRole('button', { name: 'Copy' }).count()).toBe(0);
  const second = page.locator('.leaf[data-page="2"]');
  await second.getByText('Page unavailable').waitFor();
  isBroken = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await second.locator('.read-line').first().waitFor();
});
