import { expect, test } from 'vitest';
import type { Deleted, Removals } from '../src/shared/types.js';
import { browserTests, failure, type Home } from './browser.js';

const open = browserTests();
const clear: Removals = { pending: 0, failed: [], files: 0, fileError: false };
const sample = (n: number): Deleted => ({
  id: `item-${n}`, revision: `r${n}`, title: `Statement ${n}`, pages: 1, deleted: '2026-12-28', expires: '2027-01-27',
});

async function deleted({ visit, button }: Home) {
  await visit('Library');
  await button('Deleted').click();
  await button('Restore').first().waitFor();
}

test('Delete now needs confirmation and removes only the listed revision', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('vet');
  await button('Paper actions').click();
  await button('Delete').click();
  await page.getByText('Paper deleted').waitFor();
  const writes: unknown[] = [];
  let listed: Deleted[] = [];
  home.between = async (method, path, next, body) => {
    if (path === '/deleted') {
      const response = await next();
      listed = await response.clone().json();
      return response;
    }
    if (path === '/removals' && method === 'POST') writes.push(JSON.parse(String(body)));
  };
  await deleted(home);
  await page.getByText(/32 more days/).waitFor();
  await button('Delete now').click();
  await button('Cancel').click();
  expect(writes).toEqual([]);
  await button('Delete now').click();
  await button('Delete permanently?').click();
  await page.getByText('1 paper queued for deletion').waitFor();
  expect(writes).toEqual([{ papers: [{ id: 'vet', revision: listed[0]!.revision }] }]);
  expect(await button('Restore').isEnabled()).toBe(true);
  await page.getByText('No deleted papers').waitFor();
  expect(await button('Delete all').count()).toBe(0);
});

test('Delete all covers all pages, but a changed revision cancels confirmation even at the same count', async () => {
  const rows = Array.from({ length: 3001 }, (_, i) => sample(i));
  const writes: unknown[] = [];
  const home = await open({ between(method, path, _next, body) {
    if (path === '/deleted') return Response.json(writes.length ? [] : rows);
    if (path === '/removals' && method === 'POST') {
      writes.push(JSON.parse(String(body)));
      return Response.json(clear);
    }
  } });
  const { page, button } = home;
  await deleted(home);
  expect(await button('Delete now').count()).toBe(50);
  await button('Next').click();
  await page.getByText('Statement 50', { exact: true }).waitFor();
  await button('Delete all').click();
  const question = button('Permanently delete 3,001 papers?');
  await question.waitFor();
  rows[3000]!.revision = 'new';
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await button('Delete all').waitFor();
  expect(await question.count()).toBe(0);
  expect(writes).toEqual([]);
  await button('Delete all').click();
  await question.click();
  await page.getByText('No deleted papers').waitFor();
  expect(writes).toEqual([{ papers: rows.map(({ id, revision }) => ({ id, revision })) }]);
});

test('A changed row cancels Delete now and a refused request refreshes the list', async () => {
  let row = sample(1);
  const home = await open({ between(method, path) {
    if (path === '/deleted') return Response.json([row]);
    if (path === '/removals' && method === 'POST') {
      row = sample(2);
      return failure(409, 'This paper has changed');
    }
  } });
  const { page, button } = home;
  await deleted(home);
  await button('Delete now').click();
  row.revision = 'next';
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await button('Delete now').waitFor();
  expect(home.log).not.toContain('POST /removals');
  await button('Delete now').click();
  await button('Delete permanently?').click();
  await page.getByRole('alert').filter({ hasText: 'This paper has changed' }).waitFor();
  await page.getByText('Statement 2').waitFor();
});

test('Polling shows file retries and failed papers until Delete now succeeds', async () => {
  let status: Removals = { ...clear, pending: 2 };
  let remaining = [sample(1), sample(2)];
  const home = await open({ between(method, path) {
    if (path === '/deleted') return Response.json(remaining);
    if (path !== '/removals') return;
    if (method === 'POST') {
      remaining = [];
      status = clear;
    }
    return Response.json(status);
  } });
  const { page, button } = home;
  await deleted(home);
  await page.getByText('2 papers queued for deletion').waitFor();
  remaining = [sample(2)];
  status = { ...clear, failed: ['item-2'], files: 1, fileError: true };
  await page.getByText('1 file pending deletion · Retrying automatically').waitFor();
  await page.getByText('Statement 1').waitFor({ state: 'detached' });
  await page.getByRole('listitem').filter({ hasText: 'Statement 2' }).getByText('Deletion failed').waitFor();
  status = { ...clear, failed: ['item-2'] };
  await page.getByText(/Retrying automatically/).waitFor({ state: 'detached' });
  await button('Delete now').click();
  await button('Delete permanently?').click();
  await page.getByText('No deleted papers').waitFor();
  expect(await page.getByText('Could not delete 1 paper').count()).toBe(0);
});

test('When permanent removal is paused, only Restore is available', async () => {
  const home = await open({ between: async (_, path, next) => {
    if (path === '/catalog') return Response.json({ ...await (await next()).json(), purgeEnabled: false });
    if (path === '/deleted') return Response.json([sample(1)]);
  } });
  await deleted(home);
  await home.page.getByText('Permanent deletion after 30 days is paused.').waitFor();
  expect(await home.button('Delete now').count()).toBe(0);
  expect(await home.button('Delete all').count()).toBe(0);
  expect(await home.button('Restore').isEnabled()).toBe(true);
});

test('An unavailable removal status can be retried without losing Restore', async () => {
  const home = await open({ between(_, path) {
    if (path === '/removals') return failure(503, 'Status unavailable');
    if (path === '/deleted') return Response.json([sample(1)]);
  } });
  await deleted(home);
  const alert = home.page.getByRole('alert').filter({ hasText: 'Status unavailable' });
  await alert.waitFor();
  expect(await home.button('Restore').isEnabled()).toBe(true);
  home.between = (_, path) => path === '/deleted' ? Response.json([sample(1)]) : undefined;
  await home.button('Try again').click();
  await alert.waitFor({ state: 'detached' });
});
