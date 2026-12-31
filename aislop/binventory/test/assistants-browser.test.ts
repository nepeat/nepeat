import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import type { AssistantToken } from '../src/shared/assistants.js';
import { begin, callback, exchange, metadata } from './assistant-login.js';
import { SETTINGS } from './helpers.js';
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

it('waits for Review on an automatic visit, then opens the original consent request', async () => {
  const { url, query } = await begin(app.address, metadata, callback, SETTINGS.publicUrl + '/mcp');
  await page.route(callback + '**', (route) => route.fulfill({ body: 'Done' }));
  await page.route(url, async (route) => {
    const headers = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
    await route.fulfill({ response: await page.request.get(url, { headers }) });
  }, { times: 1 });
  await page.goto(url);
  const review = page.getByRole('link', { name: 'Review assistant connection' });
  await review.waitFor();
  expect(await app.running.db.first('SELECT COUNT(*) AS total FROM assistant_authorizations')).toEqual({ total: 0 });
  await review.tap();
  await page.getByRole('heading', { name: 'Workbench wants to use your inventory' }).waitFor();
  await page.getByRole('button', { name: 'Cancel' }).tap();
  await page.waitForURL(callback + '**');
  expect(new URL(page.url()).searchParams.get('state')).toBe(query.get('state'));
});

it('asks before connecting, shows the name and address as text, then revokes from Account', async () => {
  const details = { ...metadata, client_name: 'Workbench <b>Lab</b>' };
  const { url, form, query } = await begin(app.address, details, callback, SETTINGS.publicUrl + '/mcp');
  await page.route(callback + '**', (route) => route.fulfill({ body: 'Done' }));
  const opened = await page.goto(url);
  expect(opened?.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(opened?.headers()['referrer-policy']).toBe('no-referrer');
  await page.getByRole('heading', { name: details.client_name + ' wants to use your inventory' }).waitFor();
  expect(await page.getByText(callback, { exact: true }).isVisible()).toBe(true);
  expect(await page.locator('h1 b').count()).toBe(0);
  const name = page.getByLabel('Name', { exact: true });
  const submit = page.getByRole('button', { name: 'Allow' });
  await name.fill('  ');
  expect(await submit.isDisabled()).toBe(true);
  expect(await page.getByLabel('Read only', { exact: true }).isChecked()).toBe(true);
  await name.fill(` ${entry.name} `);
  await name.press('Enter');
  await page.getByText('Read/Write', { exact: true }).tap();
  expect(await app.running.get('/api/assistants')).toEqual([]);
  for (const [width, height] of [[1280, 800], [951, 585], [669, 867], [382, 310], [382, 580]] as const) {
    await page.setViewportSize({ width, height });
    const card = (await page.locator('.consent-card').boundingBox())!;
    expect(Math.abs(card.x * 2 + card.width - width)).toBeLessThan(1);
    expect(await page.locator('html').evaluate((element) => element.scrollWidth)).toBe(width);
  }
  await submit.tap();
  await page.waitForURL(callback + '**');
  const result = new URL(page.url()).searchParams;
  expect(result.get('state')).toBe(query.get('state'));
  const response = await exchange(app.address, { ...form, code: result.get('code')! });
  expect(response.status).toBe(200);
  const token = (await response.json() as { access_token: string }).access_token;
  expect(await app.running.get('/api/assistants')).toMatchObject([{ name: entry.name, access: 'change' }]);
  await page.goto('/account');
  await page.getByText(/Never used/).waitFor();
  expect(await page.getByText('· Read/Write').isVisible()).toBe(true);
  expect(await page.getByText(`${app.address}/mcp`).isVisible()).toBe(true);
  expect(await page.evaluate((value) => JSON.stringify([localStorage, sessionStorage]).includes(value), token)).toBe(false);
  expect(page.url().includes(token)).toBe(false);
  expect(await page.locator('.assistant-token').count()).toBe(0);
  const revoke = page.getByRole('button', { name: `Revoke ${entry.name}` });
  await revoke.tap();
  await page.getByText(/^Revoked /).waitFor();
  expect(await revoke.count()).toBe(0);
});

it('identifies who supplied the assistant name and where access goes', async () => {
  const details = { ...metadata, client_name: 'Trusted Workshop' };
  const { url } = await begin(app.address, details, callback, SETTINGS.publicUrl + '/mcp');
  await page.goto(url);
  await page.getByRole('heading', { name: 'Trusted Workshop wants to use your inventory' }).waitFor();
  expect(await page.getByText('This name was supplied by the assistant, not verified by binventory.').isVisible()).toBe(true);
  expect(await page.getByText('After you allow, access goes to assistant.example.').isVisible()).toBe(true);
});

it('checks a lost reply with the same key and offers recovery instead of a second token', async () => {
  const { url } = await begin(app.address, metadata, callback, SETTINGS.publicUrl + '/mcp');
  const tickets: string[] = [];
  await page.route('**/oauth/answer', async (route) => {
    tickets.push((route.request().postDataJSON() as { ticket: string }).ticket);
    if (tickets.length > 1) return route.continue();
    await route.fetch();
    return route.abort();
  });
  await page.goto(url);
  const allow = page.getByRole('button', { name: 'Allow' });
  await allow.tap();
  await page.getByText(/No connection\./).waitFor();
  await allow.tap();
  await page.getByText(/Connect again/).waitFor();
  expect(tickets[0] && tickets[0] === tickets[1]).toBe(true);
  expect(await app.running.get('/api/assistants')).toEqual([]);
  await page.route(callback + '**', (route) => route.fulfill({ body: 'Done' }));
  await page.goto(url);
  await page.getByRole('button', { name: 'Cancel' }).tap();
  await page.waitForURL(callback + '**');
  const result = new URL(page.url()).searchParams;
  expect(result.get('error')).toBe('access_denied');
  expect(result.has('code')).toBe(false);
  expect(tickets[2] !== tickets[1]).toBe(true);
  expect(await app.running.get('/api/assistants')).toEqual([]);
});

it('fits long assistant names and shows expired tokens without a revoke button', async () => {
  const expired = { ...entry, name: 'A'.repeat(50), expiresAt: now - 1, lastUsedAt: now - 3600000 };
  await page.route('**/api/assistants', (route) => route.fulfill({ json: [entry, expired] }));
  await page.goto('/account');
  await page.getByText(/^Expired /).waitFor();
  expect(await page.getByText('· Read only').count()).toBe(2);
  expect(await page.getByText(/Last used 1 hour ago/).count()).toBe(1);
  expect(await page.getByRole('button', { name: /^Revoke / }).count()).toBe(1);
  for (const [width, height] of [[382, 580], [669, 867], [951, 585], [1104, 800]] as const) {
    await page.setViewportSize({ width, height });
    expect(await page.locator('html').evaluate((element) => element.scrollWidth)).toBe(width);
  }
});
