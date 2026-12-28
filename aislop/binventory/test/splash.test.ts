import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { openBrowser, PAGE, SECOND, STRANGER } from './browser.js';
import { EMAIL, MAIN, OTHER, SETTINGS, startApp, type TestApp } from './helpers.js';

let running: TestApp;

beforeEach(async () => {
  running = await startApp();
});
afterEach(async () => {
  await running.close();
  vi.restoreAllMocks();
});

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
    for (const secret of ['Secret drill', 'itm-', 'demo', EMAIL, SECOND]) expect(page).not.toContain(secret);
  });

  it('comes back to a search, and cannot be made to run what is in it', async () => {
    const page = await (await visit('/?q=blue+drill')).text();
    expect(page).toContain('name="to" value="/?q=blue+drill"');
    const attack = await (await visit('/?q="><script>alert(1)</script>$&')).text();
    expect(attack).not.toContain('<script>alert');
    expect(attack.match(/<button/g)).toHaveLength(1);
  });

  it('opens nothing else', async () => {
    for (const path of ['/assets/app.js', '/assets/font.woff2', '/api/session', '/api/print/font', '/assets/icon.svg', '/splash/nothing.js']) {
      expect((await visit(path, { accept: '*/*' })).status).toBe(401);
    }
    for (const path of ['/BIN-014', '/i1', '/account', '/index.html', '/splash/index.html', '/splash/main.ts']) {
      const response = await visit(path);
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe(`/auth/sign-in?to=${encodeURIComponent(path)}`);
    }
  });
});

it('shows only the About title and placeholder without putting account or household details on the public page', async () => {
  await running.add({ name: 'Blue caravan' });
  const page = await (await visit('/about')).text();
  expect(page).toMatch(/<section class="about">\s*<h2>About binventory<\/h2>\s*<p>\[TODO WRITE NON SLOPPED ABOUT PAGE\]<\/p>\s*<\/section>/);
  expect(page).toBe(await (await running.request('/about', { headers: PAGE })).text());
  for (const privateText of [EMAIL, 'demo', 'Blue caravan']) expect(page).not.toContain(privateText);
});

it('allows the player only on the pages with the code field', async () => {
  const policy = (response: Response) => response.headers.get('content-security-policy')!;
  const app = policy(await running.request('/', { headers: PAGE }));
  expect(app).not.toContain('frame-src');
  const opening = "; connect-src 'self' blob:";
  expect(app.endsWith(opening)).toBe(true);
  const outside = app.slice(0, -opening.length);
  for (const path of ['/', '/auth/invite']) {
    expect(policy(await visit(path))).toBe(`${outside}; frame-src https://www.youtube-nocookie.com`);
  }
  for (const path of ['/account', '/api/session', '/healthz']) expect(policy(await visit(path))).toBe(outside);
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

describe('a sign-in that did not work', () => {
  const describePage = async (response: Response) => {
    const page = await response.text();
    expect(page).toContain('<title>inventory</title>');
    expect(page).toContain('<h1>inventory</h1>');
    expect(response.headers.get('cache-control')).toBe('no-store');
    return {
      status: response.status,
      reason: /<h2>([^<]+)<\/h2>/.exec(page)?.[1],
      detail: /<\/h2><p>([^<]+)<\/p>/.exec(page)?.[1],
      temper: /data-temper="([^"]*)"/.exec(page)?.[1],
      returnTo: /name="to" value="([^"]+)"/.exec(page)?.[1],
      buttons: buttons(page),
      links: [...page.matchAll(/<a [^>]*href="([^"]+)">([^<]+)<\/a>/g)].map(([, href, text]) => [href, text]),
    };
  };
  const failures = async () =>
    [...(await running.metrics()).matchAll(/sign_in_failures_total\{reason="(\w+)"\} [1-9]/g)].map(([, reason]) => reason);

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('asks for another account when this one is not on the list', async () => {
    const { signIn } = await openBrowser(running, [{ ...MAIN, name: 'Google' }]);
    expect(await describePage(await signIn(STRANGER, '/auth/sign-in?to=/BIN-014'))).toEqual({
      status: 403,
      reason: 'This Google account is not on the list',
      detail: 'Only people on it can use inventory. The cats checked twice.',
      temper: 'judging',
      returnTo: '/BIN-014',
      buttons: [['main', 'Pick another Google account']],
      links: [],
    });
    expect(await failures()).toEqual(['not_allowed']);
  });

  it('offers the other services too when there are several', async () => {
    const { signIn } = await openBrowser(running, [MAIN, OTHER]);
    expect((await describePage(await signIn(STRANGER, '/auth/sign-in?with=main'))).buttons).toEqual([
      ['main', 'Pick another Main account'],
      ['other', 'Login with Other'],
    ]);
  });

  it('says that it took too long', async () => {
    expect(await describePage(await visit('/auth/callback'))).toMatchObject({
      status: 400,
      reason: 'That sign-in took too long',
      temper: 'sleepy',
      returnTo: '/',
      buttons: [['main', 'Login with Main']],
    });
    expect(await failures()).toEqual(['expired']);
  });

  it('says that it could not be verified', async () => {
    const { tampering, signIn } = await openBrowser(running);
    tampering.claims = { nonce: 'other' };
    expect(await describePage(await signIn(EMAIL, '/auth/sign-in?to=/BIN-014'))).toMatchObject({
      status: 403,
      reason: 'That sign-in could not be verified',
      temper: 'judging',
      returnTo: '/BIN-014',
      buttons: [['main', 'Login with Main']],
    });
    expect(await failures()).toEqual(['invalid']);
  });

  it('says that the service did not answer', async () => {
    const app = running.open({ signInFetch: () => Promise.reject(new Error('offline')) });
    expect(await describePage(await app.request('/auth/sign-in', { headers: PAGE }))).toMatchObject({
      status: 502,
      reason: 'Main did not answer as expected',
      temper: '',
      buttons: [['main', 'Login with Main']],
    });
    expect(await failures()).toEqual(['provider']);
  });

  it('leads back to the account when a login was not added', async () => {
    const browser = await openBrowser(running);
    await browser.signIn();
    const asked = await browser.askToAdd();
    await browser.call('POST', '/auth/sign-out');
    expect(await describePage(await browser.visit(await browser.approve(asked, SECOND)))).toMatchObject({
      status: 403,
      reason: 'The login was not added',
      detail: 'You signed out or changed accounts in the meantime. Start again from your account page.',
      buttons: [],
      links: [['/account', 'Back to your account']],
    });
    expect(await failures()).toEqual(['other_session']);
  });
});
