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

test('the strip goes to the month it names, also far down', async () => {
  const { page } = await open({ between: ofYears(years(5000)) });
  await page.locator('[data-id="p0"] .over').waitFor();
  const strip = (await page.locator('.strip').boundingBox())!;
  for (const share of [.3, .6, .15]) {
    await page.mouse.move(strip.x + strip.width * share, strip.y + 10);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(500);
    const { named, top, head } = await page.evaluate(() => {
      const [name, year] = document.querySelector('.strip')!.getAttribute('aria-valuetext')!.split(' ') as [string, string];
      const month = [...document.querySelectorAll('.month')].find(node => node.querySelector('h2')!.textContent === `${name} ${year}`)!;
      return { named: name, top: month.getBoundingClientRect().top, head: document.querySelector('.head')!.getBoundingClientRect().bottom };
    });
    expect(Math.abs(top - head), named).toBeLessThan(60);
  }
});

test('a letter typed in the search does not wait for 5,000 papers', async () => {
  const { page } = await open({ between: ofYears(years(5000)) });
  await page.locator('[data-id="p0"] .over').waitFor();
  await page.waitForLoadState('networkidle');
  const took = await page.evaluate(async () => {
    const input = document.querySelector<HTMLInputElement>('input[type=search]')!;
    const start = performance.now();
    for (const text of ['w', 'wa', 'wat']) {
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve));
    }
    return performance.now() - start;
  });
  expect(took).toBeLessThan(600);
});

test('desktop shelves stay in place when the next covers are drawn', async () => {
  const papers = years(400).map((paper, i) => ({ ...paper, sender: `Sender ${i % 8}` }));
  const { page, visit } = await open({ width: 2560, height: 1440, between: ofYears(papers) });
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const row = document.querySelector<HTMLElement>('.shelf-row:nth-child(5)');
      if (!row) return;
      row.dataset.firstTop = String(row.offsetTop);
      observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await visit('Library');
  const row = page.locator('.shelf-row:nth-child(5)');
  await row.locator('.cover').first().waitFor();
  expect(await row.evaluate((node: HTMLElement) => node.offsetTop - Number(node.dataset.firstTop))).toBe(0);
});

test.each([[382, 580, 40], [1280, 800, 70]])('the shelves of 400 papers start with what is near, and each goes on to its last (%i × %i)', async (width, height, most) => {
  const papers = years(400).map((paper, i) => ({ ...paper, sender: `Sender ${String.fromCharCode(65 + i % 8)}` }));
  const { page, button, visit } = await open({ width, height, between: (method, path) =>
    path === '/papers/p399' ? Response.json({ ...papers[399]!, revision: 'r', fields: {} }) : ofYears(papers)(method, path) });
  await page.locator('[data-id="p0"] .over').waitFor();
  await page.evaluate(() => {
    const counts = globalThis as unknown as { atFirst?: number };
    new MutationObserver(() => { counts.atFirst ??= document.querySelectorAll('.cover').length || undefined; }).observe(document.body, { childList: true, subtree: true });
  });
  await visit('Library');
  await page.locator('.cover').first().waitFor();
  expect(await page.evaluate(() => (globalThis as unknown as { atFirst: number }).atFirst)).toBeLessThan(most);

  const row = page.locator('.shelf-row').last();
  await row.scrollIntoViewIfNeeded();
  await row.locator('.cover').first().waitFor();
  const last = row.locator('[data-id="p399"]');
  await expect.poll(async () => {
    await row.locator('.covers').evaluate(node => { node.scrollLeft = node.scrollWidth; });
    return last.count();
  }, { timeout: 8000 }).toBe(1);
  expect(await row.locator('.cover[data-id]').count()).toBe(50);
  await last.locator('.over').click();
  await page.locator('.paper h1').waitFor();
  await button('Back').click();
  await last.waitFor();
  await expect.poll(() => last.evaluate(node => { const { top, left } = node.getBoundingClientRect(); return top > 0 && top < innerHeight && left >= 0 && left < innerWidth; })).toBe(true);
});
