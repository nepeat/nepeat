import { expect, test } from 'vitest';
import type { Reread } from '../src/shared/types.js';
import { answered, browserTests, failure, question } from './browser.js';

const open = browserTests();
const read = 'Read again with Sonnet';
const retry = 'Try Sonnet again';
const day = '2026-10-06';

test.each([true, false])('Unsure keeps the result when the paper leaves the queue (more: %s)', async more => {
  const home = await open({ between: async (_, path, next) => {
    if (more || path !== '/catalog') return;
    const catalog = await (await next()).json();
    catalog.queue = catalog.queue.filter(({ id }: { id: string }) => id === 'vet');
    return Response.json(catalog);
  } });
  const { page, button } = home;
  await home.visit('Unsure');
  await button(read).click();
  await page.getByRole('progressbar', { name: 'Reading with Sonnet' }).waitFor();
  expect(await button(read).count()).toBe(0);
  await (more ? question(page).filter({ hasText: 'Glasses' }) : page.getByText('That’s all')).waitFor();
  const notice = page.locator('.reread-notice');
  expect(await notice.innerText()).toContain('Dental cleaning, Biscuit');
  expect(await notice.innerText()).toContain('Read by Sonnet · Dec 28, 2026');
  expect(await notice.innerText()).toContain('Sender: Mossfoot Veterinary');
  await button('Dismiss').click();
  expect(await notice.count()).toBe(0);
  expect(answered(home)).toEqual([]);
  expect(home.log.filter(line => line.endsWith('/reread'))).toEqual(['POST /papers/vet/reread']);
  await home.visit('Timeline');
  await home.open('vet');
  await page.locator('.paper .result').filter({ hasText: 'Sender: Mossfoot Veterinary' }).waitFor();
  expect(await button(read).count()).toBe(0);
  expect((await home.paper('vet')).fields.sender?.corrected).toBe(false);
});

test('a lost response does not spend another try; search and the corrected paper refresh', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page, button, log } = home;
  await page.getByRole('searchbox').fill('dental');
  await page.locator('.results [data-id="vet"] .over').first().click();
  await button(read).waitFor();
  const searches = log.filter(line => line === 'POST /search').length;
  let body: RequestInit['body'] = 'not sent';
  home.between = async (_, path, next, sent) => {
    if (!path.endsWith('/reread')) return;
    body = sent;
    await next();
    return 'lost';
  };
  await button(read).click();
  await page.getByText('Reading with Sonnet…').waitFor();
  await home.elsewhere('vet', { key: 'sender', value: 'A corrected name' });
  await page.locator('.paper .result').filter({ hasText: 'No changes' }).waitFor();
  await page.locator('.paper .facts').getByText('A corrected name').waitFor();
  expect(log.filter(line => line.endsWith('/reread'))).toHaveLength(1);
  expect(body).toBeUndefined();
  expect(log.filter(line => line === 'POST /search').length).toBeGreaterThan(searches);
  expect((await home.paper('vet')).fields.sender?.corrected).toBe(true);
});

test('reopening resumes a running read, retries a missed poll and shows a spent failure', async () => {
  let visits = 0;
  const { page, button, log, open: paper } = await open({ between: async (_, path, next) => {
    if (path !== '/papers/warranty') return;
    if (++visits === 2) return failure(502);
    const reread: Reread = visits === 1 ? { state: 'running', day, used: true } :
      { state: 'failed', day, used: true, error: 'The answer was incomplete' };
    return Response.json({ ...await (await next()).json(), reread });
  } });
  await paper('warranty');
  await page.getByText('Reading with Sonnet…').waitFor();
  await page.getByRole('alert').filter({ hasText: 'The answer was incomplete' }).waitFor();
  expect(await page.getByRole('alert').innerText()).toContain('Oct 6, 2026 · No tries left');
  expect(await button(read).count() + await button(retry).count()).toBe(0);
  expect(log.some(line => line.endsWith('/reread'))).toBe(false);
});

test('a try already spent in another tab shows the returned labels as given', async () => {
  const changes = ['Title', 'Date: 2026-11-08?', 'Amount: USD14.88', 'Bill lines', 'Search text'];
  const reread: Reread = { state: 'done', day, used: true, changes };
  let started = false;
  const { page, button, open: paper } = await open({ between: async (_, path, next) => {
    if (path.endsWith('/reread')) {
      started = true;
      return Response.json(reread, { status: 202 });
    }
    if (started && path === '/papers/warranty') return Response.json({ ...await (await next()).json(), reread });
  } });
  await paper('warranty');
  await button(read).click();
  await page.locator('.paper .result').waitFor();
  expect(await page.locator('.paper .result').innerText()).toContain(changes.join(' · '));
  expect(await button(read).count()).toBe(0);
});

test('an unused failure and a refused request both leave a retry', async () => {
  let attempts = 0;
  const { page, button, open: paper } = await open({ between: async (_, path, next) => {
    if (path.endsWith('/reread') && ++attempts === 1) return failure(429, 'Not available yet');
    if (path !== '/papers/warranty' || attempts > 1) return;
    const reread: Reread = { state: 'failed', day, used: false, error: 'Monthly limit reached' };
    return Response.json({ ...await (await next()).json(), reread });
  } });
  await paper('warranty');
  await page.getByRole('alert').filter({ hasText: 'Monthly limit reached' }).waitFor();
  await button(retry).click();
  await page.getByRole('alert').filter({ hasText: 'Not available yet' }).waitFor();
  await button(retry).click();
  await page.getByText('No changes').waitFor();
  expect(attempts).toBe(2);
  expect(await button(retry).count()).toBe(0);
});

test('unreadable and incomplete papers cannot be read again', async () => {
  const home = await open({ between: async (_, path, next) => {
    if (path === '/papers/warranty') return Response.json({ ...await (await next()).json(), pages: 0, ready: 0 });
    if (path === '/papers/vet') return Response.json({ ...await (await next()).json(), ready: 1 });
  } });
  await home.open('warranty');
  expect(await home.button(read).count()).toBe(0);
  await home.visit('Unsure');
  await question(home.page).waitFor();
  expect(await home.button(read).count()).toBe(0);
});
