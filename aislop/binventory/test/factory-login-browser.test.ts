import type { BrowserContext, Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';

const login = { username: 'SampleUser', password: 'Test-Login!42', hostname: 'ILO-Example42' };
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let context: BrowserContext;
let page: Page;
let reveals: string[];

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  context = await (await openChromium()).newContext({
    baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true,
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  page = await context.newPage();
  reveals = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/factory-login')) reveals.push(request.url());
  });
});
afterEach(async () => {
  await context.close();
  await app.close();
});

const button = (name: string) => page.getByRole('button', { name, exact: true });

it('asks only on tap, copies each value, and hides again on leaving or hiding the page', async () => {
  const { code } = await app.running.add({ name: 'Server', factoryLogin: login });
  await page.goto(`/${code}`);
  const show = button('Factory login Show');
  await show.waitFor();
  expect(reveals).toHaveLength(0);
  const secret = page.getByText(login.password, { exact: true });
  expect(await secret.count()).toBe(0);
  await show.tap();
  await secret.waitFor();
  for (const [key, value] of Object.entries(login)) {
    const name = key === 'password' ? key : key.replace('name', ' name');
    await button(`Copy ${name}`).tap();
    await expect.poll(() => page.evaluate('navigator.clipboard.readText()')).toBe(value);
  }
  await page.evaluate("dispatchEvent(new PageTransitionEvent('pagehide'))");
  await show.waitFor();
  expect(await secret.count()).toBe(0);
  await show.tap();
  await secret.waitFor();
  await page.getByRole('link', { name: 'Edit', exact: true }).click();
  await button('Edit factory login').waitFor();
  await page.goBack();
  await show.waitFor();
  expect(await secret.count()).toBe(0);
  expect(reveals).toHaveLength(2);
});

it('adds and edits a login without putting it into the saved form, and clears it', async () => {
  await page.goto('/new?as=asset');
  await page.locator('input[name=name]').fill('Desk server');
  const password = page.getByLabel('Password', { exact: true });
  expect(await password.count()).toBe(0);
  await button('Factory login').tap();
  await password.fill(login.password);
  expect(await password.getAttribute('type')).toBe('password');
  await page.evaluate("dispatchEvent(new Event('binventory:reloading'))");
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain(login.password);
  await button('Add').tap();
  await button('Factory login Show').waitFor();
  const edit = page.getByRole('link', { name: 'Edit', exact: true });
  await edit.click();
  await button('Edit factory login').tap();
  await password.waitFor();
  expect(await password.inputValue()).toBe(login.password);
  await page.getByLabel('User name', { exact: true }).fill(login.username);
  await page.getByLabel('Host name (DNS name)').fill(login.hostname);
  await button('Save').tap();
  await button('Factory login Show').tap();
  for (const value of Object.values(login)) await page.getByText(value, { exact: true }).waitFor();
  await edit.click();
  await button('Edit factory login').tap();
  await password.clear();
  await page.getByLabel('User name', { exact: true }).clear();
  await page.getByLabel('Host name (DNS name)').clear();
  await button('Save').tap();
  await edit.waitFor();
  expect(await button('Factory login Show').count()).toBe(0);
  expect(reveals).toHaveLength(3);
});
