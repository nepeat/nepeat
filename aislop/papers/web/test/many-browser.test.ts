import { expect, test } from 'vitest';
import type { Card } from '../src/shared/types.js';
import { browserTests } from './browser.js';

const open = browserTests();
const today = '2026-12-28';

function years(count: number) {
  const span = 17 * 365;
  return Array.from({ length: count }, (_, i): Card => ({
    id: `p${i}`, title: `Water bill ${i}`, kind: 'Bill', sender: 'Brightwater Power', summary: 'What it says, in one sentence.',
    date: new Date(Date.parse(today) - Math.floor(span * i / count) * 86400000).toISOString().slice(0, 10),
    unsure: [], pages: 1, ready: 1, plain: false,
  }));
}
const ofYears = (papers: Card[]) => (_: string, path: string) => {
  if (path === '/catalog') return Response.json({ today, papers, queue: [], unseen: false, through: 'x' });
  if (path.startsWith('/search')) return Response.json({ understood: 'Water', words: [], found: [{ id: 'p4000', passages: [], lines: [] }], almost: [] });
  if (path === '/papers/p4000') return Response.json({ ...papers[4000]!, revision: 'r', fields: {} });
  if (path.includes('/pages/')) return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="850" height="1100"/>', { headers: { 'Content-Type': 'image/svg+xml' } });
};

test.each([[382, 580], [1280, 800]])('5,000 papers do not all stand in the page at once (%i wide)', async (width, height) => {
  const { page, button } = await open({ width, height, between: ofYears(years(5000)) });
  await page.locator('[data-id="p0"] .over').waitFor();
  expect(await page.locator('.entry:not(.later)').count()).toBeLessThan(300);
  const lowest = page.locator('[data-month]').last();
  await lowest.scrollIntoViewIfNeeded();
  await lowest.locator('.entry:not(.later)').first().waitFor();
  expect(await page.locator('.entry:not(.later)').count()).toBeLessThan(600);

  await page.locator('input[type=search]').fill('water');
  await page.locator('.results [data-id="p4000"] .over').click();
  await page.locator('.paper h1').waitFor();
  await button('Back').click();
  await button('Clear').click();
  await page.locator('.today').waitFor();
  expect(await page.locator('.entry:not(.later)').count()).toBeLessThan(600);
});

test('typing does not draw the timeline again', async () => {
  const { page } = await open({ between: ofYears(years(5000)) });
  await page.locator('[data-id="p0"] .over').waitFor();
  await page.waitForLoadState('networkidle');
  const changed = await page.evaluate(async () => {
    let count = 0;
    const observer = new MutationObserver(list => { count += list.length; });
    observer.observe(document.querySelector('.time')!, { subtree: true, childList: true, attributes: true });
    const input = document.querySelector<HTMLInputElement>('input[type=search]')!;
    input.value = 'w';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 100));
    return count;
  });
  expect(changed).toBe(0);
});
