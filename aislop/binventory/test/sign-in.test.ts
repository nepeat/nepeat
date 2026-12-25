import { generateKeyPair, type JWTPayload } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestIdp } from '../dev/idp.js';
import { readSignInSettings } from '../src/server/settings.js';
import { createSession, sessionCookie } from '../src/server/sign-in.js';
import { EMAIL, SETTINGS, startApp, type TestApp } from './helpers.js';

const PAGE = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };
const PATHS = ['/', '/index.html', '/BIN-001', '/assets/app.js', '/api/session', '/api/overview', '/files/abc'];

let running: TestApp;

beforeEach(() => {
  running = startApp();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  running.close();
  vi.restoreAllMocks();
});

async function startWithIdp() {
  const idp = await createTestIdp({
    issuer: SETTINGS.issuer,
    clientId: SETTINGS.clientId,
    clientSecret: SETTINGS.clientSecret,
    redirectUri: `${SETTINGS.publicUrl}/auth/callback`,
    accounts: [
      { email: EMAIL, verified: true },
      { email: 'stranger@example.com', verified: true },
    ],
  });
  const app = running.open({
    signInFetch: async (url, options) => idp.app.request(url, options as RequestInit),
  });

  const cookies = new Map<string, string>();
  const visit = async (path: string, headers: Record<string, string> = PAGE) => {
    const response = await app.request(path, {
      headers: { ...headers, cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') },
    });
    for (const header of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(header)!;
      if (value) cookies.set(name!, value);
      else cookies.delete(name!);
    }
    return response;
  };
  const begin = async (path = '/auth/sign-in') => new URL((await visit(path)).headers.get('location')!);
  const approve = async (authorize: URL, email = EMAIL) => {
    authorize.searchParams.set('account', email);
    const response = await idp.app.request(authorize.href);
    const callback = new URL(response.headers.get('location')!);
    return callback.pathname + callback.search;
  };
  return { idp, cookies, visit, begin, approve };
}

describe('without a session', () => {
  it.each(PATHS)('does not serve %s', async (path) => {
    const app = running.open();
    const response = await app.request(path, { headers: PAGE });
    expect([302, 401]).toContain(response.status);
    expect(await response.text()).not.toContain('test page');
  });

  it('refuses a stored file without a session and serves it with one', async () => {
    const item = await running.add({ name: 'Drill' });
    const upload = await running.upload(item.code, 'application/pdf', '%PDF-1.4 fake', 'receipt');
    const { id } = (await upload.json()) as { id: string };
    const app = running.open();
    expect((await app.request(`/files/${id}`)).status).toBe(401);
    const allowed = await running.request(`/files/${id}`);
    expect(allowed.headers.get('content-type')).toBe('application/pdf');
    expect(await allowed.text()).toBe('%PDF-1.4 fake');
  });

  it('refuses made-up, expired and withdrawn sessions', async () => {
    const app = running.open();
    const status = async (token: string) =>
      (await app.request('/api/session', { headers: { cookie: sessionCookie(token) } })).status;
    expect(await status('made-up')).toBe(401);
    expect(await status(createSession(running.db, EMAIL, Date.now() - 31 * 24 * 60 * 60 * 1000))).toBe(401);
    expect(await status(createSession(running.db, 'removed@example.com'))).toBe(401);
    expect(await status(createSession(running.db, EMAIL))).toBe(200);
  });

  it('refuses changes that another website could send', async () => {
    const app = running.open();
    const response = await app.request('/api/things', {
      method: 'POST',
      headers: { cookie: sessionCookie(createSession(running.db, EMAIL)) },
      body: JSON.stringify({ name: 'Forged' }),
    });
    expect(response.status).toBe(403);
  });
});

describe('when sign-in is not configured', () => {
  const complete = {
    PUBLIC_URL: 'https://binventory.example.com',
    OIDC_ISSUER: 'https://accounts.example.com',
    OIDC_CLIENT_ID: 'id',
    OIDC_CLIENT_SECRET: 'secret',
    ALLOWED_EMAILS: 'Demo@example.com, second@example.com',
  };

  it('accepts complete settings', () => {
    const result = readSignInSettings(complete);
    expect('settings' in result && [...result.settings.allowedEmails]).toEqual([EMAIL, 'second@example.com']);
  });

  it.each([
    ...Object.keys(complete).flatMap((name) => [
      [name, undefined],
      [name, ' '],
    ]),
    ['ALLOWED_EMAILS', ' , '],
    ['PUBLIC_URL', 'http://binventory.example.com'],
    ['OIDC_ISSUER', 'http://accounts.example.com'],
    ['OIDC_ISSUER', 'http://127.0.0.1.example.com'],
    ['PUBLIC_URL', 'binventory.example.com'],
  ])('reports a problem when %s is %j', (name, value) => {
    expect(readSignInSettings({ ...complete, [name!]: value })).toHaveProperty('problems');
  });

  it.each([...PATHS, '/auth/sign-in', '/auth/callback'])('refuses %s even with a valid session', async (path) => {
    const app = running.open({ signIn: null });
    const cookie = sessionCookie(createSession(running.db, EMAIL));
    const response = await app.request(path, { headers: { cookie } });
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('test page');
  });

  it('still answers the health checks', async () => {
    const app = running.open({ signIn: null });
    expect((await app.request('/healthz')).status).toBe(200);
    expect((await app.request('/readyz')).status).toBe(200);
  });
});

describe('OpenID Connect', () => {
  it('signs an allowed account in and returns to the page that was asked for', async () => {
    const { visit, begin, approve, cookies } = await startWithIdp();
    const redirect = await visit('/BIN-014?from=label');
    expect(redirect.headers.get('location')).toBe('/auth/sign-in?to=%2FBIN-014%3Ffrom%3Dlabel');

    const authorize = await begin(redirect.headers.get('location')!);
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    const landed = await visit(await approve(authorize));
    expect(landed.headers.get('location')).toBe('/BIN-014?from=label');
    expect([...cookies.keys()]).toEqual(['__Host-binventory']);
    expect(await (await visit('/api/session')).json()).toMatchObject({ email: EMAIL });
  });

  it('keeps the session cookie away from scripts and plain http', async () => {
    const { visit, begin, approve } = await startWithIdp();
    const response = await visit(await approve(await begin()));
    const cookie = response.headers.getSetCookie().find((value) => value.startsWith('__Host-binventory='))!;
    for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) expect(cookie).toContain(attribute);
    expect(cookie).not.toContain('Domain');
  });

  it('refuses an account that is not on the list', async () => {
    const { visit, begin, approve, cookies } = await startWithIdp();
    const response = await visit(await approve(await begin(), 'stranger@example.com'));
    expect(response.status).toBe(403);
    expect(cookies.size).toBe(0);
  });

  it.each<[string, JWTPayload]>([
    ['an unverified email address', { email_verified: false }],
    ['a missing verification', { email_verified: undefined }],
    ['a missing email address', { email: undefined }],
    ['another nonce', { nonce: 'other' }],
    ['another audience', { aud: 'another-app' }],
    ['another issuer', { iss: 'https://another.example.com' }],
    ['an expired token', { exp: 1 }],
  ])('refuses %s', async (_, claims) => {
    const { idp, visit, begin, approve, cookies } = await startWithIdp();
    idp.tampering.claims = claims;
    expect((await visit(await approve(await begin()))).status).toBe(403);
    expect(cookies.size).toBe(0);
  });

  it('refuses a token signed with another key', async () => {
    const { idp, visit, begin, approve } = await startWithIdp();
    idp.tampering.key = (await generateKeyPair('RS256')).privateKey;
    expect((await visit(await approve(await begin()))).status).toBe(403);
  });

  it('refuses a changed state, a replayed callback and a callback from another browser', async () => {
    const { visit, begin, approve, cookies } = await startWithIdp();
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
    const { visit, begin, approve, cookies } = await startWithIdp();
    const authorize = await begin();
    const before = [...cookies];
    const icon = await visit('/favicon.ico', { accept: 'image/avif,image/webp,*/*;q=0.8' });
    expect(icon.status).toBe(401);
    expect([...cookies]).toEqual(before);
    expect((await visit(await approve(authorize))).status).toBe(302);
  });

  it('can be under way in two tabs at once', async () => {
    const { visit, begin, approve } = await startWithIdp();
    const first = await begin('/auth/sign-in?to=/BIN-001');
    const second = await begin('/auth/sign-in?to=/BIN-002');
    expect((await visit(await approve(first))).headers.get('location')).toBe('/BIN-001');
    expect((await visit(await approve(second))).headers.get('location')).toBe('/BIN-002');
  });

  it('forgets unfinished attempts instead of collecting cookies', async () => {
    const { visit, begin, approve, cookies } = await startWithIdp();
    for (let count = 0; count < 12; count++) await begin();
    expect(cookies.size).toBeLessThanOrEqual(5);
    expect((await visit(await approve(await begin()))).status).toBe(302);
  });

  it('opens the app when a finished callback is loaded again', async () => {
    const { visit, begin, approve } = await startWithIdp();
    const callback = await approve(await begin());
    await visit(callback);
    expect((await visit(callback)).headers.get('location')).toBe('/');
  });

  it('starts again for the same page after a refusal', async () => {
    const { idp, visit, begin, approve } = await startWithIdp();
    idp.tampering.claims = { nonce: 'other' };
    const refused = await visit(await approve(await begin('/auth/sign-in?to=/BIN-014')));
    const link = /href="([^"]+)"/.exec(await refused.text())![1]!;
    idp.tampering.claims = {};
    expect((await visit(await approve(await begin(link)))).headers.get('location')).toBe('/BIN-014');
  });

  it.each(['https://evil.example.com/', '//evil.example.com', '/\\evil.example.com', 'javascript:alert(1)'])(
    'does not redirect to %s after signing in',
    async (target) => {
      const { visit, begin, approve } = await startWithIdp();
      const authorize = await begin(`/auth/sign-in?to=${encodeURIComponent(target)}`);
      expect((await visit(await approve(authorize))).headers.get('location')).toBe('/');
    },
  );

  it('ends the session on sign-out', async () => {
    expect((await running.send('POST', '/auth/sign-out')).status).toBe(204);
    expect((await running.request('/api/session')).status).toBe(401);
  });
});
