import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it, vi } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { EMAIL, identityOf, MAIN, OTHER, SETTINGS } from './helpers.js';
import { addLogin } from '../src/server/users.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'), { splash: inject('splash'), signIn: { ...SETTINGS, providers: [MAIN, OTHER] } });
  page = await (await (await openChromium()).newContext({ baseURL: app.address, viewport: { width: 382, height: 580 } })).newPage();
});
afterEach(async () => {
  await page.context().close();
  await app.close();
});

const logins = () => app.running.db.all<{ email: string }>('SELECT email FROM logins ORDER BY id');
const row = (email: string) => page.getByRole('listitem').filter({ hasText: email });
async function remove(email: string) {
  await row(email).getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
}

it('removes a login of the second service after a fresh sign-in, for the one in use too', async () => {
  const home = 'demo@example.org';
  await addLogin(app.running.db, 1, OTHER.key, identityOf(home, false));
  await app.running.db.run('UPDATE sessions SET signed_in_at = 1');
  const asked: string[] = [];
  await page.route('**/auth/sign-in*', async (route) => {
    asked.push(new URL(route.request().url()).search);
    await route.fulfill({ status: 302, headers: { location: '/account?login=confirmed' } });
  });
  await page.goto('/account');
  for (const email of [home, EMAIL]) {
    await remove(email);
    await page.getByText('You signed in again.').waitFor();
    await page.goto('/account');
    await row(email).waitFor();
  }
  expect(asked).toEqual(Array(2).fill('?to=%2Faccount%3Flogin%3Dconfirmed&with=main&again=1'));
  expect(await logins()).toHaveLength(2);

  await app.running.db.run("INSERT INTO assistant_clients (id, name, redirects, auth_method, registered_by, created_at) VALUES ('c', 'Workbench', '[]', 'none', 'x', 1)");
  await app.running.db.run(
    `INSERT INTO assistant_tokens (login_id, token_hash, name, access, created_at, expires_at, client_id, resource, household_id)
     SELECT id, 'hash', 'Workbench', 'look', 1, ?, 'c', 'r', 1 FROM logins WHERE email = ?`, Date.now() + 1e6, home,
  );
  await app.running.db.run('UPDATE sessions SET signed_in_at = ?', Date.now());
  await page.reload();
  await row(home).getByRole('button', { name: 'Remove' }).click();
  await page.getByText('It will be signed out everywhere. This also disconnects Workbench.').waitFor();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await row(home).waitFor({ state: 'detached' });
  expect(await logins()).toEqual([{ email: EMAIL }]);
  expect(await page.getByRole('button', { name: 'Remove' }).count()).toBe(0);
  await page.getByRole('button', { name: 'Add Other login' }).waitFor();
});
