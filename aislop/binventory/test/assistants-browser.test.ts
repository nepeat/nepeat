import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import type { AssistantToken } from '../src/shared/assistants.js';
import { openChromium, serveBrowserApp } from './browser-app.js';

const site = inject('site');
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
const now = Date.now();
const entry: AssistantToken = {
  id: 7, name: 'Kitchen helper', access: 'look', createdAt: now, expiresAt: now + 90 * 86400000,
  lastUsedAt: null, revokedAt: null,
};

beforeEach(async () => {
  app = await serveBrowserApp(site);
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
});

afterEach(async () => {
  await page?.close();
  await app?.close();
});

it('creates, copies once and revokes a personal assistant token from Account', async () => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/account');
  const submit = page.getByRole('button', { name: 'Create token' });
  await page.getByLabel('Token name').fill('   ');
  expect(await submit.isDisabled()).toBe(true);
  expect(await page.getByLabel('Look only').isChecked()).toBe(true);
  await page.getByLabel('Token name').fill(` ${entry.name} `);
  await page.getByText('Look and change', { exact: true }).tap();
  await submit.tap();
  const token = await page.locator('.assistant-token code').innerText();
  expect(token.length).toBeGreaterThan(40);
  expect(await app.running.get('/api/assistants')).toMatchObject([{ name: entry.name, access: 'change' }]);
  expect(await page.getByText(`${app.address}/mcp`).isVisible()).toBe(true);
  expect(await page.locator('html').evaluate((element) => element.scrollWidth)).toBe(382);
  await page.getByRole('button', { name: 'Copy token' }).tap();
  await page.getByText('Token copied.').waitFor();
  expect(await page.evaluate('navigator.clipboard.readText()') === token).toBe(true);
  expect(await page.evaluate((value) => JSON.stringify([localStorage, sessionStorage]).includes(value), token)).toBe(false);
  expect(page.url().includes(token)).toBe(false);
  await page.getByRole('button', { name: 'Hide token' }).tap();
  expect(await page.locator('.assistant-token').count()).toBe(0);
  await page.reload();
  await page.getByText(/Never used/).waitFor();
  expect(await page.locator('.assistant-token').count()).toBe(0);
  const revoke = page.getByRole('button', { name: `Revoke ${entry.name}` });
  await revoke.tap();
  await page.getByText(/^Revoked /).waitFor();
  expect(await revoke.count()).toBe(0);
});

it('checks a lost reply with the same key and offers recovery instead of a second token', async () => {
  const keys: (string | undefined)[] = [];
  await page.route('**/api/assistants', async (route) => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill({ json: keys.length ? [entry] : [] });
    keys.push(request.headers()['idempotency-key']);
    if (keys.length === 1) return route.abort();
    if (keys.length === 2) return route.fulfill({ status: 409, json: { error: 'Already created' } });
    await route.fulfill({ json: { token: crypto.randomUUID() } });
  });
  await page.goto('/account');
  await page.getByLabel('Token name').fill(entry.name);
  const submit = page.getByRole('button', { name: 'Create token' });
  await submit.tap();
  await page.getByText(/No connection\./).waitFor();
  await submit.tap();
  await page.getByText(/Revoke it below/).waitFor();
  await page.getByRole('button', { name: `Revoke ${entry.name}` }).waitFor();
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  await submit.tap();
  await page.getByRole('button', { name: 'Copy token' }).waitFor();
  expect(keys[2]).not.toBe(keys[1]);
  await page.evaluate('dispatchEvent(new Event("pagehide"))');
  await submit.waitFor();
  expect(await page.getByRole('button', { name: 'Copy token' }).count()).toBe(0);
});

it('fits long assistant names and shows expired tokens without a revoke button', async () => {
  const expired = { ...entry, name: 'A'.repeat(50), expiresAt: now - 1, lastUsedAt: now - 3600000 };
  await page.route('**/api/assistants', (route) => route.fulfill({ json: [entry, expired] }));
  await page.goto('/account');
  await page.getByText(/^Expired /).waitFor();
  expect(await page.getByText(/Last used 1 hour ago/).count()).toBe(1);
  expect(await page.getByRole('button', { name: /^Revoke / }).count()).toBe(1);
  for (const [width, height] of [[382, 580], [669, 867], [951, 585], [1104, 800]] as const) {
    await page.setViewportSize({ width, height });
    expect(await page.locator('html').evaluate((element) => element.scrollWidth)).toBe(width);
  }
});
