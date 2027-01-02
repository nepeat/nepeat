import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  page = await (await openChromium()).newPage({ baseURL: app.address });
});
afterEach(async () => {
  await page?.close();
  await app?.close();
});

it('refreshes household changes when returning to Admin', async () => {
  await page.goto('/admin/households');
  const toggle = page.getByRole('switch', { name: 'Premium for Home' });
  expect(await toggle.getAttribute('aria-checked')).toBe('true');
  await app.running.db.run('UPDATE households SET premium = 0 WHERE id = 1');
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('false');
});

it('shows what Claude costs only where it is set up or was used', async () => {
  const shown = () => page.getByText('Claude this month', { exact: true }).count();
  await page.goto('/admin');
  await page.getByText('Across all spaces').waitFor();
  expect(await shown()).toBe(0);
  await page.goto('/admin/households');
  await page.getByText('Storage', { exact: true }).waitFor();
  expect(await shown()).toBe(0);
  await app.running.db.run(
    'INSERT INTO claude_calls (household_id, started_at, sonnet, pooled, reserved, nanodollars) VALUES (1, ?, 0, 0, 0, 5)', Date.now(),
  );
  await page.reload();
  await page.getByText('Claude this month', { exact: true }).waitFor();
});

it('only advances once while the older codes are loading', async () => {
  const hold = Promise.withResolvers<void>();
  await page.route('**/invalid-codes*', async (route) => {
    const older = route.request().url().includes('before=');
    if (older) await hold.promise;
    const codes = [{ id: 1, code: older ? 'OLDER' : 'LATEST', lastAt: 1, attempts: 1, overLimit: 0 }];
    await route.fulfill({ json: { codes, next: older ? null : 'next' } });
  });
  await page.goto('/admin/invite-codes');
  const older = page.getByRole('button', { name: 'Older', exact: true });
  try {
    await older.click();
    await older.evaluate('node => node.click()');
  } finally {
    hold.resolve();
  }
  await page.getByText('OLDER', { exact: true }).first().waitFor();
  await page.getByRole('button', { name: 'Newer', exact: true }).click();
  await expect.poll(() => page.getByRole('button', { name: 'Newer', exact: true }).count()).toBe(0);
});

it.each([
  ['closed', 382, 580, '.ux-menu'],
  ['closed on its side', 594, 368, '.ux-menu'],
  ['open', 669, 867, '.ux-menu'],
  ['open on its side', 951, 585, '.ux-menu'],
  ['on a desktop', 1280, 800, '.ux-desk'],
])('ends the main navigation with Admin for an operator only, %s', async (_, width, height, preview) => {
  await page.setViewportSize({ width, height });
  const nav = page.getByRole('navigation', { name: 'Main', exact: true });
  const links = async () => {
    await page.goto('/account');
    await page.getByRole('heading', { name: 'demo', exact: true }).waitFor();
    if (width < 1104) await nav.getByRole('button', { name: 'More' }).click();
    return nav.getByRole('link').allInnerTexts();
  };
  const shown = await links();
  expect(shown.slice(-2)).toEqual(['Account', 'Admin']);
  expect(await page.locator('main').getByText('Admin', { exact: true }).count()).toBe(0);
  await nav.getByRole('link', { name: 'Admin', exact: true }).click();
  await page.waitForURL('**/admin');
  await page.getByRole('navigation', { name: 'Admin', exact: true }).getByRole('link', { name: 'Inventory' }).click();
  await page.waitForURL(app.address + '/');
  await page.goto('/admin/ux-preview');
  await page.locator(preview).getByRole('link', { name: 'Admin', exact: true }).waitFor();

  await app.running.db.run('UPDATE users SET is_operator = 0');
  await app.running.db.run("UPDATE members SET role = 'member'");
  expect(await links()).toEqual(shown.slice(0, -1));
  expect(await page.content()).not.toMatch(/admin/i);
});

it('loads the households again with every tab, also right after the dashboard', async () => {
  await Promise.all([page.waitForResponse('**/api/admin/people'), page.goto('/admin')]);
  await page.getByRole('heading', { name: 'Across all spaces' }).waitFor();
  await app.running.db.run("UPDATE households SET name = 'Elm Street' WHERE id = 1");
  await page.getByRole('navigation', { name: 'Admin', exact: true }).getByRole('link', { name: 'Spaces' }).click();
  await page.getByRole('heading', { name: 'Elm Street' }).waitFor();
  await app.running.db.run("UPDATE households SET name = 'Maple Lodge' WHERE id = 1");
  await page.getByRole('navigation', { name: 'Admin', exact: true }).getByRole('link', { name: 'Spaces' }).click();
  await page.getByRole('heading', { name: 'Maple Lodge' }).waitFor();
});

it('says that older codes could not be loaded, and keeps the ones it has', async () => {
  await page.route('**/invalid-codes*', (route) => route.request().url().includes('before=')
    ? route.fulfill({ status: 429, json: { error: 'Try later' } })
    : route.fulfill({ json: { codes: [{ id: 1, code: 'LATEST', lastAt: 1, attempts: 1, overLimit: 0 }], next: 'next' } }));
  await page.goto('/admin/invite-codes');
  await page.getByRole('button', { name: 'Older', exact: true }).click();
  await page.getByRole('alert').getByText('Try later').waitFor();
  expect(await page.getByText('LATEST', { exact: true }).count()).toBe(1);
});
