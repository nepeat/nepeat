import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { openBrowser, PAGE, SECOND } from './browser.js';
import { EMAIL, MAIN, OTHER, SETTINGS, startApp, type TestApp } from './helpers.js';

let running: TestApp;

beforeEach(async () => {
  running = await startApp();
});
afterEach(() => running.close());

const buttons = (page: string) => [...page.matchAll(/<button name="with" value="([^"]+)">([^<]+)<\/button>/g)].map(([, id, text]) => [id, text]);
const visit = (path: string, headers: Record<string, string> = PAGE) => running.open().request(path, { headers });

describe('/ without a session', () => {
  it('shows the title and one button for the only sign-in service', async () => {
    const google = { ...MAIN, name: 'Google' };
    const app = running.open({ signIn: { ...SETTINGS, providers: [google] } });
    const response = await app.request('/', { headers: PAGE });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    const page = await response.text();
    expect(page).toContain('<title>inventory</title>');
    expect(page).toContain('<h1>inventory</h1>');
    expect(buttons(page)).toEqual([['main', 'Login with Google']]);
    expect(page).not.toContain('test page');
  });

  it('has a button for each of several sign-in services, and each leads to its own', async () => {
    const browser = await openBrowser(running, [MAIN, OTHER]);
    const page = await (await browser.visit('/')).text();
    expect(buttons(page)).toEqual([
      ['main', 'Login with Main'],
      ['other', 'Login with Other'],
    ]);
    expect((await browser.begin('/auth/sign-in?to=%2F&with=other')).host).toBe('other.example.com');
  });

  it('shows it for a session that has expired or was made up', async () => {
    const expired = await createSession(running.db, running.loginId, Date.now() - 31 * 24 * 60 * 60 * 1000);
    for (const token of ['made-up', expired]) {
      const page = await (await visit('/', { ...PAGE, cookie: sessionCookie(token) })).text();
      expect(buttons(page)).toHaveLength(1);
    }
  });

  it('says nothing about the people or the things', async () => {
    await running.add({ name: 'Secret drill' });
    const page = await (await visit('/')).text();
    for (const secret of ['Secret drill', 'ITM-', 'demo', EMAIL, SECOND]) expect(page).not.toContain(secret);
  });

  it('comes back to a search, and cannot be made to run what is in it', async () => {
    const page = await (await visit('/?q=blue+drill')).text();
    expect(page).toContain('name="to" value="/?q=blue+drill"');
    const attack = await (await visit('/?q="><script>alert(1)</script>$&')).text();
    expect(attack).not.toContain('<script>alert');
    expect(attack.match(/<button/g)).toHaveLength(1);
  });

  it('opens nothing else', async () => {
    for (const path of ['/assets/app.js', '/assets/font.woff2', '/api/session', '/api/print/font', '/icon.svg', '/splash/nothing.js']) {
      expect((await visit(path, { accept: '*/*' })).status).toBe(401);
    }
    for (const path of ['/BIN-014', '/i1', '/account', '/index.html', '/splash/index.html', '/splash/main.ts']) {
      const response = await visit(path);
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe(`/auth/sign-in?to=${encodeURIComponent(path)}`);
    }
  });
});

it('shows the app at / with a session, and neither answer may be kept', async () => {
  const [app, splash] = [await running.request('/', { headers: PAGE }), await visit('/')];
  expect(await app.text()).toContain('binventory test page');
  expect(buttons(await splash.text())).toHaveLength(1);
  for (const response of [app, splash]) expect(response.headers.get('cache-control')).toBe('no-store');
});

it('goes from the button to the app, and back to the button after signing out', async () => {
  const browser = await openBrowser(running);
  expect(buttons(await (await browser.visit('/')).text())).toHaveLength(1);
  const landed = await browser.signIn(EMAIL, '/auth/sign-in?to=%2F&with=main');
  expect(landed.headers.get('location')).toBe('/');
  expect(await (await browser.visit('/')).text()).toContain('binventory test page');
  await browser.call('POST', '/auth/sign-out');
  expect(buttons(await (await browser.visit('/')).text())).toHaveLength(1);
});
