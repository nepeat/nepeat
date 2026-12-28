import { generateKeyPair, type JWTPayload } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { readSignInSettings } from '../src/server/settings.js';
import { openBrowser, PAGE, STRANGER } from './browser.js';
import { EMAIL, SETTINGS, startApp, type TestApp } from './helpers.js';

const PATHS = ['/', '/index.html', '/BIN-001', '/assets/app.js', '/api/session', '/api/account', '/files/abc'];
const DAY = 24 * 60 * 60 * 1000;

let running: TestApp;

beforeEach(async () => {
  running = await startApp();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  await running.close();
  vi.restoreAllMocks();
});

describe('without a session', () => {
  it.each(PATHS.filter((path) => path !== '/'))('does not serve %s', async (path) => {
    const response = await running.open().request(path, { headers: PAGE });
    expect([302, 401]).toContain(response.status);
    expect(await response.text()).not.toContain('test page');
  });

  it('refuses a stored file without a session and serves it with one', async () => {
    const item = await running.add({ name: 'Drill' });
    const upload = await running.upload(item.code, 'application/pdf', '%PDF-1.4 fake', 'receipt');
    const { id } = (await upload.json()) as { id: string };
    expect((await running.open().request(`/files/${id}`)).status).toBe(401);
    const allowed = await running.request(`/files/${id}`);
    expect(allowed.headers.get('content-type')).toBe('application/pdf');
    expect(await allowed.text()).toBe('%PDF-1.4 fake');
  });

  it('refuses made-up and expired sessions', async () => {
    const status = async (token: string) =>
      (await running.open().request('/api/session', { headers: { cookie: sessionCookie(token) } })).status;
    expect(await status('made-up')).toBe(401);
    expect(await status(await createSession(running.db, running.loginId, Date.now() - 31 * DAY))).toBe(401);
    expect(await status(await createSession(running.db, running.loginId))).toBe(200);
  });

  it('refuses changes that another website could send', async () => {
    const cookie = sessionCookie(await createSession(running.db, running.loginId));
    for (const path of ['/api/things', '/auth/add-login', '/auth/sign-out']) {
      const response = await running.open().request(path, { method: 'POST', headers: { cookie }, body: '{}' });
      expect(response.status).toBe(403);
    }
  });
});

describe('settings', () => {
  const complete = {
    PUBLIC_URL: 'https://binventory.example.com',
    OIDC_ISSUER: 'https://accounts.google.com',
    OIDC_CLIENT_ID: 'id',
    OIDC_CLIENT_SECRET: 'secret',
  };

  it('describe one provider with the plain callback address', () => {
    expect(readSignInSettings(complete)).toMatchObject({
      settings: { providers: [{ id: 'main', name: 'Google', callback: '/auth/callback' }] },
    });
  });

  it('describe more providers, each with its own callback address', () => {
    const result = readSignInSettings({
      ...complete,
      OIDC_PROVIDERS: 'authentik',
      OIDC_AUTHENTIK_NAME: 'Home',
      OIDC_AUTHENTIK_ISSUER: 'https://auth.example.com/application/o/binventory/',
      OIDC_AUTHENTIK_CLIENT_ID: 'other-id',
      OIDC_AUTHENTIK_CLIENT_SECRET: 'other-secret',
    });
    expect(result).toMatchObject({
      settings: {
        providers: [
          { id: 'main', clientId: 'id' },
          { id: 'authentik', name: 'Home', clientId: 'other-id', callback: '/auth/callback/authentik' },
        ],
      },
    });
  });

  it.each([
    ...Object.keys(complete).flatMap((name) => [
      [name, undefined],
      [name, ' '],
    ]),
    ['PUBLIC_URL', 'http://binventory.example.com'],
    ['PUBLIC_URL', 'binventory.example.com'],
    ['OIDC_ISSUER', 'http://accounts.example.com'],
    ['OIDC_ISSUER', 'http://127.0.0.1.example.com'],
    ['OIDC_PROVIDERS', 'authentik'],
    ['OIDC_PROVIDERS', 'main'],
    ['OIDC_PROVIDERS', '../x'],
  ])('report a problem when %s is %j', (name, value) => {
    expect(readSignInSettings({ ...complete, [name!]: value })).toHaveProperty('problems');
  });

  it.each([...PATHS, '/auth/sign-in', '/auth/callback'])(
    'refuse %s even with a valid session when sign-in is not configured',
    async (path) => {
      const cookie = sessionCookie(await createSession(running.db, running.loginId));
      const response = await running.open({ signIn: null }).request(path, { headers: { ...PAGE, cookie } });
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain('test page');
    },
  );

  it('leave the health checks open', async () => {
    const app = running.open({ signIn: null });
    expect((await app.request('/healthz')).status).toBe(200);
    expect((await app.request('/readyz')).status).toBe(200);
  });
});

describe('OpenID Connect', () => {
  it('signs a user in and returns to the page that was asked for', async () => {
    const { visit, begin, approve, cookies } = await openBrowser(running);
    const redirect = await visit('/BIN-014?from=label');
    expect(redirect.headers.get('location')).toBe('/auth/sign-in?to=%2FBIN-014%3Ffrom%3Dlabel');

    const authorize = await begin(redirect.headers.get('location')!);
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorize.searchParams.get('redirect_uri')).toBe('https://binventory.example.com/auth/callback');
    const landed = await visit(await approve(authorize));
    expect(landed.headers.get('location')).toBe('/BIN-014?from=label');
    expect([...cookies.keys()]).toEqual(['__Host-binventory']);
    expect(await (await visit('/api/session')).json()).toMatchObject({ name: 'demo' });
  });

  it('returns to the short address of the smallest label', async () => {
    const { visit, signIn } = await openBrowser(running);
    const asked = await visit('/I1');
    expect((await signIn(EMAIL, asked.headers.get('location')!)).headers.get('location')).toBe('/I1');
  });

  it('keeps the session cookie away from scripts and plain http', async () => {
    const { signIn } = await openBrowser(running);
    const cookie = (await signIn()).headers.getSetCookie().find((value) => /^__Host-binventory=[^;]/.test(value))!;
    for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) expect(cookie).toContain(attribute);
    expect(cookie).not.toContain('Domain');
  });

  it.each<[string, JWTPayload]>([
    ['another nonce', { nonce: 'other' }],
    ['another audience', { aud: 'another-app' }],
    ['another issuer', { iss: 'https://another.example.com' }],
    ['an expired token', { exp: 1 }],
  ])('refuses %s', async (_, claims) => {
    const { tampering, signIn, cookies } = await openBrowser(running);
    tampering.claims = claims;
    expect((await signIn()).status).toBe(403);
    expect(cookies.size).toBe(0);
  });

  it('refuses a token signed with another key', async () => {
    const { tampering, signIn } = await openBrowser(running);
    tampering.key = (await generateKeyPair('RS256')).privateKey;
    expect((await signIn()).status).toBe(403);
  });

  it('refuses a changed state, a replayed callback and a callback from another browser', async () => {
    const { visit, begin, approve, cookies } = await openBrowser(running);
    const changed = (await approve(await begin())).replace(/state=[^&]+/, 'state=other');
    expect((await visit(changed)).status).toBe(400);

    const callback = await approve(await begin());
    expect((await visit(callback)).status).toBe(302);
    cookies.delete('__Host-binventory');
    expect((await visit(callback)).status).toBe(400);

    const stolen = await approve(await begin());
    cookies.clear();
    expect((await visit(stolen)).status).toBe(400);
  });

  it('is not disturbed by requests the browser makes on its own', async () => {
    const { visit, begin, approve, cookies } = await openBrowser(running);
    const authorize = await begin();
    const before = [...cookies];
    const icon = await visit('/favicon.ico', { accept: 'image/avif,image/webp,*/*;q=0.8' });
    expect(icon.status).toBe(401);
    expect([...cookies]).toEqual(before);
    expect((await visit(await approve(authorize))).status).toBe(302);
  });

  it('can be under way in two tabs at once', async () => {
    const { visit, begin, approve } = await openBrowser(running);
    const first = await begin('/auth/sign-in?to=/BIN-001');
    const second = await begin('/auth/sign-in?to=/BIN-002');
    expect((await visit(await approve(first))).headers.get('location')).toBe('/BIN-001');
    expect((await visit(await approve(second))).headers.get('location')).toBe('/BIN-002');
  });

  it('forgets unfinished attempts instead of collecting cookies', async () => {
    const { begin, signIn, cookies } = await openBrowser(running);
    for (let count = 0; count < 12; count++) await begin();
    expect(cookies.size).toBeLessThanOrEqual(5);
    expect((await signIn()).status).toBe(302);
  });

  it('opens the app when a finished callback is loaded again', async () => {
    const { visit, begin, approve } = await openBrowser(running);
    const callback = await approve(await begin());
    await visit(callback);
    expect((await visit(callback)).headers.get('location')).toBe('/');
  });

  it('starts again for the same page after a refusal', async () => {
    const { signIn } = await openBrowser(running);
    const refused = await signIn(STRANGER, '/auth/sign-in?to=/BIN-014');
    const returnTo = /name="to" value="([^"]+)"/.exec(await refused.text())![1]!;
    const again = `/auth/sign-in?${new URLSearchParams({ to: returnTo, with: 'main' })}`;
    expect((await signIn(EMAIL, again)).headers.get('location')).toBe('/BIN-014');
  });

  it.each(['https://evil.example.com/', '//evil.example.com', '/\\evil.example.com', 'javascript:alert(1)'])(
    'does not redirect to %s after signing in',
    async (target) => {
      const { signIn } = await openBrowser(running);
      const landed = await signIn(EMAIL, `/auth/sign-in?to=${encodeURIComponent(target)}`);
      expect(landed.headers.get('location')).toBe('/');
    },
  );

  it('checks 30 answers a minute from an address and refuses more before asking anybody', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { idps, begin, approve, cookies } = await openBrowser(running);
      const callback = await approve(await begin('/auth/sign-in?to=/BIN-014'));
      const signInFetch = vi.fn(async (url: string, options: object) => idps[0]!.app.request(url, options));
      const site = running.open({ signIn: { ...SETTINGS, trustTraefik: true }, signInFetch });
      const cookie = [...cookies, ['__Host-binventory', 'made-up']].map((pair) => pair.join('=')).join('; ');
      const answer = (path: string, address = '192.0.2.1') => site.request(path, { headers: { ...PAGE, cookie, 'x-real-ip': address } });
      const madeUp = callback.replace(/code=[^&]+/, 'code=made-up');
      const unknown = '/auth/callback?state=unknown&code=made-up';
      const look = vi.spyOn(running.db, 'first');

      for (let count = 0; count < 29; count++) expect((await answer(madeUp)).status).toBe(403);
      expect(look).not.toHaveBeenCalled();
      expect((await answer(unknown)).status).toBe(400);
      expect(look).toHaveBeenCalledOnce();
      const asked = signInFetch.mock.calls.length;
      expect(asked).toBeGreaterThanOrEqual(29);

      expect((await answer(unknown)).status).toBe(429);
      const refused = await answer(callback);
      expect(refused.status).toBe(429);
      expect(refused.headers.get('retry-after')).toBe('60');
      expect(signInFetch).toHaveBeenCalledTimes(asked);
      expect(look).toHaveBeenCalledOnce();
      expect(await running.metrics()).toContain('sign_in_failures_total{reason="too_many"} 2');

      expect((await answer(madeUp, '192.0.2.2')).status).toBe(403);
      vi.advanceTimersByTime(60_000);
      const again = /class="button" href="([^"]+)"/.exec(await refused.text())![1]!.replaceAll('&amp;', '&');
      expect((await answer(again)).headers.get('location')).toBe('/BIN-014');
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends the session on sign-out', async () => {
    const { signIn, call, visit } = await openBrowser(running);
    await signIn();
    expect((await call('POST', '/auth/sign-out')).status).toBe(204);
    expect((await visit('/api/session')).status).toBe(401);
  });
});
