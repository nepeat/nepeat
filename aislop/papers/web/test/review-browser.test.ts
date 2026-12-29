import { expect, test } from 'vitest';
import type { Card, Catalog } from '../src/shared/types.js';
import { browserTests, question } from './browser.js';

const open = browserTests();

test.each([[382, 580], [678, 466]])('menu selects a paper and closes outside at %i × %i', async (width, height) => {
  const home = await open({ width, height });
  const { page, button } = home;
  const count = page.locator('.review-count');
  const papers = new Set((await home.catalog()).queue.map(q => q.id)).size;
  expect(await count.innerText()).toBe(String(papers));
  expect(await count.evaluate(el => el.classList.contains('new'))).toBe(true);
  await home.visit('Unsure');
  await button('Unsure papers').tap();
  const list = page.locator('.review-list');
  expect(await list.locator('button').count()).toBe(papers);
  expect(await list.locator('[aria-current]').innerText()).toContain('Dental');
  await page.waitForTimeout(400);
  await page.touchscreen.tap(3, 3);
  await list.waitFor({ state: 'detached' });
  await button('Unsure papers').tap();
  await list.getByText('Glasses prescription').tap();
  await question(page).filter({ hasText: 'Glasses' }).waitFor();
  expect(await list.count()).toBe(0);
  await page.waitForTimeout(400);
  await button('Yes').tap();
  await expect.poll(() => count.innerText()).toBe(String(papers - 1));
  await button('Unsure papers').tap();
  expect(await list.locator('[aria-current]').innerText()).toBe(await list.locator('button').nth(1).innerText());
});

test('skipped papers remain available even with no active questions', async () => {
  const home = await open({ width: 669, height: 867, between: async (_, path, next) => {
    if (path !== '/catalog') return;
    const catalog: Catalog = await (await next()).json();
    catalog.papers = catalog.papers.filter(p => p.id === 'vet' || !p.unsure.length);
    catalog.queue = catalog.queue.filter(q => q.id === 'vet');
    return Response.json(catalog);
  } });
  const { page, button } = home;
  await home.visit('Unsure');
  await question(page).waitFor();
  await page.waitForTimeout(400);
  await button('Skip').click();
  await page.getByText('That’s all').waitFor();
  const list = page.locator('.review-list');
  expect(await page.locator('.review-count').innerText()).toBe('0');
  expect(await list.locator('h2').innerText()).toBe('Skipped');
  await list.locator('button').click();
  await question(page).filter({ hasText: 'Dental' }).waitFor();
  await page.waitForTimeout(400);
  await button('Yes').click();
  await list.waitFor({ state: 'detached' });
  expect((await home.paper('vet')).unsure).toEqual([]);
});

test('one paper with two questions counts once and moves on to the following paper', async () => {
  const home = await open({ width: 1280, height: 800, between: async (_, path, next) => {
    if (path !== '/catalog') return;
    const catalog: Catalog = await (await next()).json();
    catalog.queue.splice(catalog.queue[0]?.id === 'vet' ? 1 : 0, 0, { id: 'vet', key: 'date' });
    catalog.papers.find(paper => paper.id === 'vet')!.unsure.push('date');
    return Response.json(catalog);
  } });
  const { page, button } = home;
  await home.visit('Unsure');
  const count = page.locator('.review-count');
  const before = await count.innerText();
  expect(await page.locator('.review-list button').count()).toBe(Number(before));
  await question(page).waitFor();
  await page.waitForTimeout(400);
  await page.locator('.decide .main').click();
  await question(page).filter({ hasText: 'Glasses' }).waitFor();
  expect(await count.innerText()).toBe(before);
  expect(await page.locator('.review-list button').first().innerText()).toContain('Date');
  await button('Undo').click();
  await question(page).filter({ hasText: 'Dental' }).waitFor();
});

test('a new question before the current one does not replace it', async () => {
  const home = await open({ width: 669, height: 867 });
  const { page } = home;
  await home.visit('Unsure');
  await question(page).waitFor();
  home.between = async (_, path, next) => {
    if (path !== '/catalog') return;
    const catalog: Catalog = await (await next()).json();
    catalog.queue.unshift({ id: 'vet', key: 'date' });
    const card = catalog.papers.find(p => p.id === 'vet')!;
    card.unsure.unshift('date');
    card.title = 'Updated title';
    return Response.json(catalog);
  };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.locator('.review-list').getByText('Updated title').waitFor();
  expect(await page.locator('.review-list [aria-current]').innerText()).toContain('Sender');
  expect(await page.locator('.value-asked').innerText()).toContain('Sender');
});

test('scrolling 5,000 papers keeps only nearby rows mounted and reveals the selection after a turn', async () => {
  const papers: Card[] = Array.from({ length: 5000 }, (_, i) => ({
    id: `bill${i}`, title: `Water bill ${i}`, kind: 'Bill', date: new Date(Date.UTC(2026, 11, 28 - i)).toISOString().slice(0, 10),
    pages: 1, ready: 1, plain: false, unsure: ['amount'],
  }));
  const home = await open({ width: 951, height: 585, between: async (_, path, next) => {
    if (path === '/catalog') return Response.json({ ...await (await next()).json(), papers, queue: papers.map(({ id }) => ({ id, key: 'amount' })) });
    if (path.startsWith('/papers/bill') && !path.includes('/pages/')) {
      return Response.json({ ...papers[Number(path.slice('/papers/bill'.length))], revision: 'r', fields: {} });
    }
    if (path.includes('/pages/')) return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="850" height="1100"/>', { headers: { 'Content-Type': 'image/svg+xml' } });
  } });
  const { page } = home;
  await home.visit('Unsure');
  const list = page.locator('.review-list');
  expect(await page.locator('.review-count').innerText()).toBe('5000');
  await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await list.getByText('Water bill 4999').click();
  await question(page).filter({ hasText: '4999' }).waitFor();
  await page.setViewportSize({ width: 669, height: 867 });
  await expect.poll(() => list.locator('[aria-current]').evaluate(el => {
    const rect = el.getBoundingClientRect();
    const panel = el.closest('aside')!.getBoundingClientRect();
    return [rect.top >= panel.top, Math.round(rect.bottom) <= Math.round(panel.bottom)];
  })).toEqual([true, true]);
  expect(await list.locator('button').count()).toBeLessThan(30);
  await page.setViewportSize({ width: 382, height: 580 });
  await home.button('Unsure papers').tap();
  await expect.poll(() => list.locator('[aria-current]').innerText()).toContain('Water bill 4999');
  expect(await list.locator('button').count()).toBeLessThan(30);
});
