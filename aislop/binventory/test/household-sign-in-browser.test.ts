import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it, vi } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { createTestIdp } from '../dev/idp.js';
import { EMAIL, MAIN, SETTINGS } from './helpers.js';

const issuer = 'https://auth.example.org/application/o/inventory/';
const secret = 'invented-own-secret';
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeEach(async () => {
  const idp = await createTestIdp({
    issuer, clientId: 'inventory', clientSecret: secret, redirectUri: `${SETTINGS.publicUrl}/auth/callback/home/1`, accounts: [{ email: EMAIL, verified: false }],
  });
  app = await serveBrowserApp(inject('site'), {
    splash: inject('splash'), signIn: { ...SETTINGS, providers: [MAIN], households: { key: Buffer.alloc(32, 7), privateHosts: [] } },
    signInFetch: async (url, options) => idp.app.request(url, options as RequestInit),
  });
  page = await (await (await openChromium()).newContext({ baseURL: app.address, viewport: { width: 382, height: 580 } })).newPage();
});
afterEach(async () => {
  await page.context().close();
  await app.close();
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const answer = (name: string) => page.getByRole('dialog').getByRole('button', { name, exact: true }).click();

it('is allowed by the admin, set up by the owner, turned on after a test and removed', async () => {
  const { db } = app.running;
  await page.goto('/account/household');
  await page.getByRole('heading', { name: 'People' }).waitFor();
  expect(await page.getByRole('heading', { name: 'Sign-in' }).count()).toBe(0);
  await page.goto('/admin/households');
  await page.getByRole('switch', { name: 'Own sign-in for Home, #1' }).click();
  await answer('Allow');
  await page.locator('[role=switch][aria-checked=true]', { hasText: 'Own sign-in on' }).waitFor();

  await page.goto('/account/household');
  await button('Set up').click();
  await page.getByRole('dialog').getByText(`${SETTINGS.publicUrl}/auth/callback/home/1`).waitFor();
  for (const [label, value] of [['Name', 'Authentik'], ['Issuer', 'https://auth.example.org/other'], ['Client ID', 'inventory'], ['Client secret', secret]] as const) {
    await page.getByLabel(label, { exact: true }).fill(value);
  }
  await answer('Save');
  await page.getByText('No sign-in service answered at this issuer.').waitFor();
  expect(await page.getByLabel('Client secret').inputValue()).toBe(secret);
  await page.getByLabel('Issuer').fill(issuer);
  await answer('Save');
  await page.getByText('Off, not tested').waitFor();
  await page.getByText('Everybody it lets in joins').waitFor();
  await button('Edit').last().click();
  await page.getByLabel('Everybody it lets in joins this space').uncheck();
  await page.getByLabel('Group needed (optional)').fill('members');
  await answer('Save');
  await page.getByText('Only invited people · Group members').waitFor();
  expect(await button('Turn on').count()).toBe(0);

  await page.route(`${issuer}authorize*`, (route) => route.fulfill({ contentType: 'text/html', body: '<h1>The sign-in service</h1>' }));
  await button('Test').click();
  await page.getByRole('heading', { name: 'The sign-in service' }).waitFor();
  expect(new URL(page.url()).searchParams.get('redirect_uri')).toBe(`${SETTINGS.publicUrl}/auth/callback/home/1`);
  await db.run('UPDATE household_sign_in SET tested_revision = revision');
  await page.goto('/account/household?sign-in=tested');
  await page.getByText('The test worked.').waitFor();
  await button('Turn on').click();
  await button('Turn off').waitFor();
  await page.getByText(`${SETTINGS.publicUrl}/auth/home/`).waitFor();

  await button('Remove').click();
  await page.getByText('Everyone who came in this way is signed out.').waitFor();
  await answer('Remove');
  await button('Set up').waitFor();
  expect(await db.first('SELECT issuer, sealed_secret FROM household_sign_in')).toEqual({ issuer: null, sealed_secret: null });
});

it('asks for a fresh sign-in before the form opens', async () => {
  await app.running.db.run('INSERT INTO household_sign_in (household_id, revision) VALUES (1, 0)');
  await app.running.db.run('UPDATE sessions SET signed_in_at = 1');
  await page.route('**/auth/sign-in*', (route) => route.fulfill({ status: 302, headers: { location: '/account/household?sign-in=confirmed' } }));
  await page.goto('/account/household');
  const asked = page.waitForRequest(/\/auth\/sign-in\?/);
  await button('Set up').click();
  expect(new URL((await asked).url()).searchParams.get('to')).toBe('/account/household?sign-in=confirmed');
  await page.getByText('You signed in again.').waitFor();
});

it('lists whom an owner has removed, and lets them in again', async () => {
  const { db } = app.running;
  await page.route('**/api/household/removed', async (route) => (route.request().method() === 'GET'
    ? route.fulfill({ json: await db.all('SELECT name, removed_at AS at FROM removed_people') }) : route.continue()));
  await db.run("INSERT INTO removed_people (household_id, issuer, subject, name, removed_at) VALUES (1, 'x', 'y', 'robin', 1)");
  await page.goto('/account/household');
  await button('Let robin in again').click();
  await page.getByRole('heading', { name: 'Removed' }).waitFor({ state: 'detached' });
  expect(await db.all('SELECT 1 FROM removed_people')).toEqual([]);
});
