import type { JWTPayload } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startHousehold } from '../src/server/households.js';
import { createSession } from '../src/server/sessions.js';
import { GOOGLE, readSignInSettings } from '../src/server/settings.js';
import { approveEmail } from '../src/server/users.js';
import type { AppOptions } from '../src/server/app.js';
import type { NewInvite, OwnAccount } from '../src/shared/types.js';
import { openBrowser, PAGE, SECOND, STRANGER } from './browser.js';
import { EMAIL, MAIN, OTHER, SERVER, SETTINGS, startApp, type TestApp } from './helpers.js';

const HOUR = 60 * 60 * 1000;
const BOTH = [MAIN, OTHER];
/** What Authentik says about every address. */
const UNVERIFIED = { email_verified: false };
const withMain = '/auth/sign-in?with=main';
const withOther = '/auth/sign-in?with=other';

let running: TestApp;

beforeEach(async () => {
  running = await startApp();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await running.close();
});

type Browser = Awaited<ReturnType<typeof openBrowser>>;
const open = async () => {
  const browser = await openBrowser(running, BOTH);
  return { ...browser, main: browser.idps[0]!, other: browser.idps[1]! };
};
const accountOf = async ({ visit }: Pick<Browser, 'visit'>) => (await (await visit('/api/account')).json()) as OwnAccount;
const providersOf = async (browser: Pick<Browser, 'visit'>) => (await accountOf(browser)).logins.map(({ provider }) => provider);
const reasonOf = async (response: Response) => /<h2>([^<]+)<\/h2>/.exec(await response.text())?.[1];
const landed = (response: Response) => response.headers.get('location');

async function linked() {
  const browser = await open();
  browser.other.tampering.claims = UNVERIFIED;
  await browser.signIn(EMAIL, withMain);
  expect(landed(await browser.add(SECOND, 'other'))).toBe('/account?login=added');
  return browser;
}

async function makeOld(browser: Browser) {
  await running.db.run('UPDATE sessions SET signed_in_at = ?', Date.now() - HOUR);
  return browser;
}

/** The same browser at an app whose services answer as `fetch` says. */
function elsewhere(browser: Browser, answer: (host: string, next: () => Response | Promise<Response>) => Promise<Response>) {
  const signInFetch: AppOptions['signInFetch'] = async (url, options) => {
    const { host } = new URL(url);
    const idp = browser.idps.find(({ provider }) => new URL(provider.issuer).host === host)!;
    return answer(host, () => idp.app.request(url, options as RequestInit));
  };
  const app = running.open({ signIn: { ...SETTINGS, providers: BOTH }, signInFetch });
  const headers = (response: Response) => response.headers.getSetCookie().map((value) => value.split(';')[0]!).join('; ');
  return {
    app,
    visit: (path: string, cookie = '') => app.request(path, { headers: { ...PAGE, cookie } }),
    begin: async (path: string) => {
      const response = await app.request(path, { headers: PAGE });
      return { authorize: new URL(landed(response)!), cookie: headers(response) };
    },
  };
}

describe('an answer of the extra service', () => {
  it.each<[string, JWTPayload]>([
    ['another nonce', { nonce: 'from-an-older-sign-in' }],
    ['no nonce', { nonce: undefined }],
    ['another audience', { aud: 'another-app' }],
    ['the audience of the first service', { aud: MAIN.clientId }],
    ['another issuer', { iss: 'https://another.example.com' }],
    ['the issuer of the first service', { iss: MAIN.issuer }],
    ['an expired token', { exp: 1 }],
    ['no expiry', { exp: undefined }],
  ])('is refused with %s', async (_, claims) => {
    const browser = await linked();
    await browser.call('POST', '/auth/sign-out');
    browser.other.tampering.claims = claims;
    expect((await browser.signIn(SECOND, withOther)).status).toBe(403);
    expect(browser.cookies.size).toBe(0);
  });

  it('is checked with a new key once the service has one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const browser = await linked();
    await browser.other.rotate();
    vi.advanceTimersByTime(61_000);
    expect((await browser.signIn(SECOND, withOther)).status).toBe(302);
  });

  it('does not count at the address of the first service, and the other way round', async () => {
    const browser = await linked();
    await browser.call('POST', '/auth/sign-out');
    for (const [path, from, to] of [[withOther, '/callback/other', '/callback'], [withMain, '/callback', '/callback/other']] as const) {
      const callback = await browser.approve(await browser.begin(path), path === withOther ? SECOND : EMAIL);
      expect((await browser.visit(callback.replace(from, to))).status).toBe(403);
      expect(browser.cookies.size).toBe(0);
    }
  });
});

describe('somebody the app does not know', () => {
  it.each([{}, UNVERIFIED])('gets the same answer as at the first service, also with the address of a user, %j', async (claims) => {
    const browser = await open();
    browser.other.tampering.claims = claims;
    for (const [email, path, name] of [[STRANGER, withMain, 'Main'], [STRANGER, withOther, 'Other'], [EMAIL, withOther, 'Other']] as const) {
      const response = await browser.signIn(email, path);
      expect(response.status).toBe(403);
      expect(await reasonOf(response)).toBe(`This ${name} account is not on the list`);
      expect(browser.cookies.size).toBe(0);
    }
    expect(await running.db.all('SELECT id FROM logins')).toHaveLength(1);
  });

  it('does not get in with the address of somebody who linked that service', async () => {
    const browser = await linked();
    browser.cookies.clear();
    browser.other.tampering.claims = { sub: 'somebody-else' };
    expect((await browser.signIn(SECOND, withOther)).status).toBe(403);
  });
});

describe('a linked service', () => {
  it('opens the same account with the same household', async () => {
    const browser = await linked();
    const before = await accountOf(browser);
    await browser.call('POST', '/auth/sign-out');
    expect(landed(await browser.signIn(SECOND, `${withOther}&to=/BIN-014`))).toBe('/BIN-014');
    const after = await accountOf(browser);
    expect(after).toMatchObject({ name: before.name, admin: true });
    expect(after.logins.map(({ id }) => id)).toEqual(before.logins.map(({ id }) => id));
    expect(after.currentLogin).not.toBe(before.currentLogin);
  });

  it('is refused when it belongs to somebody else', async () => {
    const browser = await linked();
    await running.db.run("INSERT INTO users (name, created_at) VALUES ('other', 0)");
    await running.db.run("INSERT INTO members (household_id, user_id, role, joined_at) SELECT 1, id, 'member', 0 FROM users WHERE name = 'other'");
    const login = await running.db.first<{ id: number }>(
      "INSERT INTO logins (user_id, issuer, subject, email, created_at, last_used_at) SELECT id, ?, 'o', 'o@example.com', 0, 0 FROM users WHERE name = 'other' RETURNING id",
      MAIN.key,
    );
    browser.cookies.set('__Host-binventory', await createSession(running.db, login!.id));
    expect((await browser.add(SECOND, 'other')).status).toBe(409);
    expect(await providersOf(browser)).toEqual(['Main']);
  });

  it('is linked once from two tabs', async () => {
    const browser = await open();
    await browser.signIn(EMAIL, withMain);
    const [first, second] = [await browser.askToAdd('other'), await browser.askToAdd('other')];
    const answers = [await browser.approve(first, SECOND), await browser.approve(second, SECOND)];
    expect((await Promise.all(answers.map((path) => browser.visit(path)))).map(landed).sort())
      .toEqual(['/account?login=added', '/account?login=known']);
    expect(await providersOf(browser)).toEqual(['Main', 'Other']);
  });

  it('is not linked when the last sign-in is too old by the time of the answer', async () => {
    const browser = await open();
    await browser.signIn(EMAIL, withMain);
    const callback = await browser.approve(await browser.askToAdd('other'), SECOND);
    await makeOld(browser);
    expect((await browser.visit(callback)).status).toBe(403);
    expect(await providersOf(browser)).toEqual(['Main']);
  });

  it('is not linked by an answer that another service gave', async () => {
    const browser = await open();
    await browser.signIn(EMAIL, withMain);
    const callback = await browser.approve(await browser.askToAdd('other'), SECOND);
    expect((await browser.visit(callback.replace('/callback/other', '/callback'))).status).toBe(403);
    expect(await providersOf(browser)).toEqual(['Main']);
  });
});

describe('removing a login', () => {
  const remove = (browser: Browser, id: number) => browser.call('DELETE', `/api/logins/${id}`);

  it('asks for a fresh sign-in with the login in use, and changes nothing before', async () => {
    const browser = await makeOld(await linked());
    const { logins, currentLogin } = await accountOf(browser);
    const asked = await remove(browser, logins[1]!.id);
    expect(asked.status).toBe(200);
    const { location } = (await asked.json()) as { location: string };
    expect(location).toBe('/auth/sign-in?to=%2Faccount%3Flogin%3Dconfirmed&with=main&again=1');
    expect(await providersOf(browser)).toEqual(['Main', 'Other']);
    expect(landed(await browser.signIn(EMAIL, location))).toBe('/account?login=confirmed');
    expect((await remove(browser, logins[1]!.id)).status).toBe(204);
    expect(await accountOf(browser)).toMatchObject({ currentLogin, logins: [{ provider: 'Main' }] });
  });

  it('is not satisfied by a service that still knew the browser', async () => {
    const browser = await linked();
    const at = (seconds: number) => ({ ...UNVERIFIED, auth_time: Math.floor(Date.now() / 1000) - seconds });
    browser.other.tampering.claims = at(3600);
    await browser.signIn(SECOND, withOther);
    const { logins } = await accountOf(browser);
    const { location } = (await (await remove(browser, logins[0]!.id)).json()) as { location: string };
    expect(location).toContain('with=other&again=1');
    const authorize = await browser.begin(location);
    expect(authorize.searchParams.get('max_age')).toBe('60');
    await browser.visit(await browser.approve(authorize, SECOND));
    expect((await remove(browser, logins[0]!.id)).status).toBe(200);
    expect(landed(await browser.visit(await browser.approve(await browser.begin(location), SECOND)))).toBe('/account?login=remembered');
    browser.other.tampering.claims = { ...UNVERIFIED, auth_time: undefined };
    expect(landed(await browser.signIn(SECOND, location))).toBe('/account?login=remembered');
    expect((await remove(browser, logins[0]!.id)).status).toBe(200);
    browser.other.tampering.claims = at(5);
    await browser.signIn(SECOND, location);
    expect((await remove(browser, logins[0]!.id)).status).toBe(204);
    expect(await providersOf(browser)).toEqual(['Other']);
  });

  it('does not ask Google for what it does not know, and no service at an ordinary sign-in', async () => {
    const google = { ...MAIN, issuer: GOOGLE, key: GOOGLE };
    const browser = await openBrowser(running, [google, OTHER]);
    expect((await browser.begin(`${withMain}&again=1`)).searchParams.has('max_age')).toBe(false);
    expect((await browser.begin(withOther)).searchParams.has('max_age')).toBe(false);
  });

  it('ends its sessions and the assistants connected with it, and not the others', async () => {
    const browser = await linked();
    const phone = await open();
    phone.other.tampering.claims = UNVERIFIED;
    await phone.signIn(SECOND, withOther);
    const { logins } = await accountOf(browser);
    await running.db.run("INSERT INTO assistant_clients (id, name, redirects, auth_method, registered_by, created_at) VALUES ('c', 'Workbench', '[]', 'none', 'x', 1)");
    const connect = async (login: number, name: string, until = Date.now() + HOUR) => (await running.db.first<{ id: number }>(
      `INSERT INTO assistant_tokens (login_id, token_hash, name, access, created_at, expires_at, client_id, resource, household_id)
       VALUES (?, ?, ?, 'change', 1, ?, 'c', ?, 1) RETURNING id`,
      login, name, name, until, `${SETTINGS.publicUrl}/mcp`,
    ))!.id;
    const kept = await connect(logins[0]!.id, 'Kept');
    const ended = await connect(logins[1]!.id, 'Ended');
    await connect(logins[1]!.id, 'Long gone', 1);
    expect((await accountOf(browser)).logins.map(({ assistants }) => assistants)).toEqual([['Kept'], ['Ended']]);
    const log = vi.spyOn(console, 'info').mockClear();
    expect((await remove(browser, logins[1]!.id)).status).toBe(204);
    expect((await phone.visit('/api/session')).status).toBe(401);
    expect((await browser.visit('/api/session')).status).toBe(200);
    expect(log.mock.calls).toEqual([[`security event=assistant-revoked person=1 assistant=${ended}`], ['security event=login-removed person=1']]);
    expect(await running.db.all('SELECT id, revoked_at FROM assistant_tokens')).toEqual([{ id: kept, revoked_at: null }]);
    expect((await remove(browser, logins[0]!.id)).status).toBe(409);
  });
});

describe('a service that is down', () => {
  const offline = (answer: () => Promise<Response>) => async (host: string, next: () => Response | Promise<Response>) =>
    host === 'other.example.com' ? answer() : next();

  it('is named, and the first one still works', async () => {
    const browser = await open();
    const site = elsewhere(browser, offline(() => Promise.reject(new TypeError('fetch failed'))));
    const page = await site.visit(`${withOther}&to=/BIN-014`);
    expect(page.status).toBe(502);
    const text = await page.text();
    expect(text).toContain('<h2>Other did not answer as expected</h2>');
    expect(text).toContain('Login with Main');
    expect(text).toContain('name="to" value="/BIN-014"');
    const { authorize, cookie } = await site.begin(withMain);
    expect((await site.visit(await browser.approve(authorize), cookie)).status).toBe(302);
  });

  it.each([
    ['is gone', () => Promise.reject(new TypeError('fetch failed'))],
    ['says that it is not available', async () => new Response('<h1>Down</h1>', { status: 503 })],
  ])('is named too when it %s after the sign-in', async (_, answer) => {
    const browser = await linked();
    let isDown = false;
    const site = elsewhere(browser, async (host, next) => (isDown && host === 'other.example.com' ? answer() : next()));
    const { authorize, cookie } = await site.begin(withOther);
    const callback = await browser.approve(authorize, SECOND);
    isDown = true;
    const page = await site.visit(callback, cookie);
    expect([page.status, await reasonOf(page)]).toEqual([502, 'Other did not answer as expected']);
  });

  it('does not hold up the answers of the first one', async () => {
    const browser = await linked();
    let hang = false;
    const site = elsewhere(browser, async (host, next) => (hang && host === 'other.example.com' ? new Promise(() => undefined) : next()));
    const stuck = await Promise.all(Array.from({ length: 5 }, () => site.begin(withOther)));
    const callbacks = await Promise.all(stuck.map(({ authorize }) => browser.approve(authorize, SECOND)));
    const good = await site.begin(withMain);
    const callback = await browser.approve(good.authorize);
    hang = true;
    callbacks.forEach((path, index) => void site.visit(path, stuck[index]!.cookie));
    expect((await site.visit(callback, good.cookie)).status).toBe(302);
  });

  it('is asked again about its addresses after an hour, and keeps the known ones when it does not say', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const browser = await open();
    let isDown = false;
    let asked = 0;
    const site = elsewhere(browser, async (host, next) => {
      asked++;
      if (isDown) throw new TypeError('fetch failed');
      return next();
    });
    await site.begin(withOther);
    await site.begin(withOther);
    expect(asked).toBe(1);
    vi.advanceTimersByTime(HOUR + 1000);
    isDown = true;
    await site.begin(withOther);
    await site.begin(withOther);
    expect(asked).toBe(2);
    vi.advanceTimersByTime(61_000);
    isDown = false;
    await site.begin(withOther);
    await site.begin(withOther);
    expect(asked).toBe(3);
  });
});

describe('an invite', () => {
  const create = async () => (await (await running.send('POST', '/api/household/invites')).json()) as NewInvite;
  const openInvites = async () => ((await running.get<{ invites: unknown[] }>('/api/household')).invites).length;
  const accept = async (browser: Browser, code: string, email: string) => {
    const offer = await (await browser.call('POST', '/auth/invite', { code })).text();
    expect([...offer.matchAll(/<button name="with" value="(\w+)">([^<]+)</g)].map(([, id, text]) => [id, text]))
      .toEqual([['main', 'Login with Main'], ['other', 'Login with Other']]);
    const begun = await browser.call('POST', '/auth/invite', { code, join: '1', with: 'other' });
    const authorize = new URL(landed(begun)!);
    expect(authorize.host).toBe('other.example.com');
    return browser.visit(await browser.approve(authorize, email));
  };

  it('can be accepted with either service', async () => {
    const browser = await open();
    expect((await accept(browser, (await create()).code, STRANGER)).status).toBe(302);
    expect(await providersOf(browser)).toEqual(['Other']);
    expect(await openInvites()).toBe(0);
  });

  it('stays open for a newcomer whose address is not verified', async () => {
    const browser = await open();
    browser.other.tampering.claims = UNVERIFIED;
    const refused = await accept(browser, (await create()).code, STRANGER);
    expect([refused.status, await reasonOf(refused)]).toEqual([403, 'Other has not verified your email address']);
    expect(await openInvites()).toBe(1);
    expect(await running.db.all('SELECT id FROM users')).toHaveLength(1);
  });

  it.skipIf(!SERVER)('takes a known person into another household without a verified address', async () => {
    const browser = await linked();
    const friend = await running.db.first<{ id: number }>("INSERT INTO users (name, created_at) VALUES ('friend', 0) RETURNING id");
    const home = await startHousehold(running.db, 'Elm Street', friend!.id);
    const invite = await create();
    await running.db.run('UPDATE invites SET household_id = ?, created_by = ? WHERE id = ?', home, friend!.id, invite.id);
    await browser.call('POST', '/auth/sign-out');
    expect((await accept(browser, invite.code, SECOND)).status).toBe(302);
    expect(await running.db.all('SELECT household_id AS home FROM members WHERE user_id = 1 ORDER BY household_id')).toEqual([{ home: 1 }, { home }]);
  });
});

describe('another service than Google as the only one', () => {
  const settings = {
    PUBLIC_URL: SETTINGS.publicUrl, OIDC_ISSUER: OTHER.issuer, OIDC_NAME: 'Workshop', OIDC_CLIENT_ID: 'id', OIDC_CLIENT_SECRET: 'secret',
  };
  const read = (more: Record<string, string> = {}) => {
    const result = readSignInSettings({ ...settings, ...more });
    if ('problems' in result) throw new Error(result.problems.join());
    return [...result.settings.providers];
  };

  it.each<Record<string, string>>([{}, { OIDC_TRUST_EMAILS: '1' }])('takes the first user, an invited one and a way for assistants with %j', async (more) => {
    const providers = read(more);
    const browser = await openBrowser(running, providers);
    // Without that setting, the service itself has to say that it has verified the address.
    browser.tampering.claims = 'OIDC_TRUST_EMAILS' in more ? UNVERIFIED : {};
    await approveEmail(running.db, 'demo', SECOND, providers[0]!.key);
    await running.db.run('DELETE FROM sessions');

    const asked = await browser.visit('/oauth/authorize?client_id=c');
    expect(landed(asked)).toBe('/auth/sign-in?to=%2Foauth%2Fauthorize%3Fclient_id%3Dc');
    expect(landed(await browser.signIn(SECOND, landed(asked)!))).toBe('/oauth/authorize?client_id=c');
    expect(await accountOf(browser)).toMatchObject({ name: 'demo', admin: true });

    const { code } = (await (await browser.call('POST', '/api/household/invites')).json()) as NewInvite;
    const guest = await openBrowser(running, providers);
    guest.tampering.claims = browser.tampering.claims;
    expect(await (await guest.call('POST', '/auth/invite', { code })).text()).toContain('Login with Workshop');
    const begun = await guest.call('POST', '/auth/invite', { code, join: '1' });
    expect((await guest.visit(await guest.approve(new URL(landed(begun)!), STRANGER))).status).toBe(302);
    expect(await providersOf(guest)).toEqual(['Workshop']);
  });

  it('refuses an approved address that is not verified and not trusted', async () => {
    const providers = read();
    await approveEmail(running.db, 'demo', SECOND, providers[0]!.key);
    const browser = await openBrowser(running, providers);
    browser.tampering.claims = UNVERIFIED;
    expect((await browser.signIn(SECOND)).status).toBe(403);
  });

  it('may tell the address only when it is asked for it', async () => {
    const providers = read();
    await approveEmail(running.db, 'demo', SECOND, providers[0]!.key);
    const browser = await openBrowser(running, providers, false, true);
    expect((await browser.signIn(SECOND)).status).toBe(302);
    expect((await accountOf(browser)).logins.map(({ email }) => email)).toEqual([EMAIL, SECOND]);
  });
});
