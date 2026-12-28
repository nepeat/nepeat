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
