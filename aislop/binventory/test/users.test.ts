import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { readFirstUser } from '../src/server/settings.js';
import { approveEmail, createFirstUser, listUserIds, recognizeLogin } from '../src/server/users.js';
import type { OwnAccount } from '../src/shared/types.js';
import { openBrowser, SECOND, STRANGER } from './browser.js';
import { EMAIL, identityOf, MAIN, OTHER, startApp, type TestApp } from './helpers.js';

const HOUR = 60 * 60 * 1000;

let running: TestApp;

beforeEach(async () => {
  running = await startApp();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  await running.close();
  vi.restoreAllMocks();
});

type Browser = Awaited<ReturnType<typeof openBrowser>>;
const accountOf = async ({ visit }: Browser) => (await (await visit('/api/account')).json()) as OwnAccount;
const emailsOf = (account: OwnAccount) => account.logins.map((login) => login.email);

async function addPerson(name: string, email: string): Promise<number> {
  await running.db.run('INSERT INTO users (name, created_at) VALUES (?, 0)', name);
  await running.db.run("INSERT INTO members (household_id, user_id, role, joined_at) SELECT 1, id, 'member', 0 FROM users WHERE name = ?", name);
  await approveEmail(running.db, name, email, MAIN.key);
  return (await recognizeLogin(running.db, MAIN.key, identityOf(email)))!;
}

describe('the first user', () => {
  it('comes from the settings only while there are no users', async () => {
    const settings = readFirstUser({ FIRST_USER: 'someone', FIRST_USER_EMAILS: `${STRANGER}, ${SECOND}` });
    expect(settings).toEqual({ name: 'someone', emails: [STRANGER, SECOND] });
    await createFirstUser(running.db, settings!, MAIN.key);
    expect(await listUserIds(running.db)).toHaveLength(1);
    expect(await recognizeLogin(running.db, MAIN.key, identityOf(STRANGER))).toBeNull();
  });

  it.each([
    {},
    { FIRST_USER: 'demo' },
    { FIRST_USER_EMAILS: EMAIL },
    { FIRST_USER: 'demo', FIRST_USER_EMAILS: ' , nobody' },
  ])('is not created from incomplete settings %j', (env) => {
    expect(readFirstUser(env)).toBeNull();
  });
});

describe('an approved address', () => {
  beforeEach(() => approveEmail(running.db, 'demo', 'Demo.Second@example.com', MAIN.key));

  it('becomes a login the first time it is used', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const browser = await openBrowser(running);
    expect((await browser.signIn(SECOND)).status).toBe(302);
    const account = await accountOf(browser);
    expect(account.name).toBe('demo');
    expect(emailsOf(account)).toEqual([EMAIL, SECOND]);
    expect(account.approved).toEqual([]);
    expect(log.mock.calls).toEqual([['security event=login-added person=1'], ['security event=signed-in person=1']]);
  });

  it('no longer counts once it was used: only the subject does', async () => {
    const browser = await openBrowser(running);
    await browser.signIn(SECOND);
    browser.cookies.clear();
    browser.tampering.claims = { sub: 'someone-else' };
    expect((await browser.signIn(SECOND)).status).toBe(403);

    browser.tampering.claims = { email: 'renamed@example.com', email_verified: false };
    expect((await browser.signIn(SECOND)).status).toBe(302);
    expect(emailsOf(await accountOf(browser))).toEqual([EMAIL, 'renamed@example.com']);
  });

  it.each([
    ['unverified', { email_verified: false }],
    ['not marked as verified', { email_verified: undefined }],
    ['verified only by name', { email_verified: 'true' }],
    ['missing', { email: undefined }],
  ])('is refused when the address is %s', async (_, claims) => {
    const browser = await openBrowser(running);
    browser.tampering.claims = claims;
    expect((await browser.signIn(SECOND)).status).toBe(403);
    expect(browser.cookies.size).toBe(0);
  });

  it('does not let any other account in', async () => {
    const browser = await openBrowser(running);
    expect((await browser.signIn(STRANGER)).status).toBe(403);
    expect(browser.cookies.size).toBe(0);
  });
});

describe('adding a login', () => {
  it('lets the same user in with either account', async () => {
    const browser = await openBrowser(running);
    await browser.signIn();
    expect((await browser.add(SECOND)).headers.get('location')).toBe('/account?login=added');
    expect(emailsOf(await accountOf(browser))).toEqual([EMAIL, SECOND]);

    const elsewhere = await openBrowser(running);
    await elsewhere.signIn(SECOND);
    expect((await accountOf(elsewhere)).name).toBe('demo');
    const { code } = (await (await elsewhere.call('POST', '/api/things', { name: 'Drill' })).json()) as { code: string };
    expect((await running.detail(code)).history[0]).toMatchObject({ actor: 'demo' });
  });

  it('uses up an approval for the same address', async () => {
    await approveEmail(running.db, 'demo', SECOND, MAIN.key);
    const browser = await openBrowser(running);
    await browser.signIn();
    await browser.add(SECOND);
    expect((await accountOf(browser)).approved).toEqual([]);
  });

  it('refuses a login that belongs to another user and moves nobody', async () => {
    await addPerson('other', SECOND);
    const browser = await openBrowser(running);
    await browser.signIn();
    expect((await browser.add(SECOND)).status).toBe(409);
    expect(emailsOf(await accountOf(browser))).toEqual([EMAIL]);
    await browser.signIn(SECOND);
    expect((await accountOf(browser)).name).toBe('other');
  });

  it('does not join users because of an address', async () => {
    await running.db.run("INSERT INTO users (name, created_at) VALUES ('other', 0)");
    await running.db.run("INSERT INTO members (household_id, user_id, role, joined_at) VALUES (1, 2, 'member', 0)");
    await approveEmail(running.db, 'other', SECOND, MAIN.key);
    const browser = await openBrowser(running);
    await browser.signIn();
    browser.tampering.claims = { sub: 'another-subject' };
    expect((await browser.add(SECOND)).headers.get('location')).toBe('/account?login=added');
    browser.tampering.claims = {};
    await browser.signIn(SECOND);
    expect((await accountOf(browser)).name).toBe('other');
  });

  it('changes nothing when the login is already there', async () => {
    const browser = await openBrowser(running);
    await browser.signIn();
    expect((await browser.add(EMAIL)).headers.get('location')).toBe('/account?login=known');
    expect(emailsOf(await accountOf(browser))).toEqual([EMAIL]);
  });

  it('is refused when it ends in a different session', async () => {
    await addPerson('other', STRANGER);
    const browser = await openBrowser(running);
    await browser.signIn();
    const callback = await browser.approve(await browser.askToAdd(), SECOND);
    await browser.signIn(STRANGER);
    expect((await browser.visit(callback)).status).toBe(403);
    expect(emailsOf(await accountOf(browser))).toEqual([STRANGER]);
    expect(await recognizeLogin(running.db, MAIN.key, identityOf(SECOND))).toBeNull();
  });

  it('is refused after signing out, and does not sign in either', async () => {
    const browser = await openBrowser(running);
    await browser.signIn();
    const callback = await browser.approve(await browser.askToAdd(), EMAIL);
    await browser.call('POST', '/auth/sign-out');
    expect((await browser.visit(callback)).status).toBe(403);
    expect(browser.cookies.size).toBe(0);
  });

  it('asks for a fresh sign-in first when the session is old', async () => {
    const browser = await openBrowser(running);
    const token = await createSession(running.db, running.loginId, Date.now() - HOUR);
    browser.cookies.set('__Host-binventory', token);
    const fresh = await browser.askToAdd();
    expect(fresh.pathname).toBe('/auth/sign-in');
    await browser.signIn(EMAIL, fresh.pathname + fresh.search);
    expect((await browser.askToAdd()).host).toBe('idp.example.com');
    const old = await running.open().request('/api/session', { headers: { cookie: sessionCookie(token) } });
    expect(old.status).toBe(401);
  });

  it('is refused from the page of somebody who used this browser before', async () => {
    await running.db.run('UPDATE sessions SET signed_in_at = 0');
    const { userId } = (await running.db.first<{ userId: number }>('SELECT user_id AS "userId" FROM logins WHERE id = ?', running.loginId))!;
    const add = async (page: number) => (await running.request('/auth/add-login', {
      method: 'POST', headers: { 'x-binventory-user': String(page) }, body: JSON.stringify({ provider: 'main' }),
    })).status;
    expect(await add(userId + 1)).toBe(401);
    expect(await add(userId)).toBe(200);
  });

  it('needs a session', async () => {
    const browser = await openBrowser(running);
    expect((await browser.call('POST', '/auth/add-login', { provider: 'main' })).status).toBe(401);
  });
});

describe('removing a login', () => {
  it('ends its sessions and keeps the others', async () => {
    const [browser, elsewhere] = [await openBrowser(running), await openBrowser(running)];
    await browser.signIn();
    await browser.add(SECOND);
    await elsewhere.signIn(SECOND);
    const second = (await accountOf(browser)).logins.find((login) => login.email === SECOND)!;

    expect((await browser.call('DELETE', `/api/logins/${second.id}`)).status).toBe(204);
    expect((await elsewhere.visit('/api/session')).status).toBe(401);
    expect((await elsewhere.signIn(SECOND)).status).toBe(403);
    expect(emailsOf(await accountOf(browser))).toEqual([EMAIL]);
  });

  it('refuses the last login', async () => {
    const browser = await openBrowser(running);
    await browser.signIn();
    expect((await browser.call('DELETE', `/api/logins/${running.loginId}`)).status).toBe(409);
    expect((await browser.visit('/api/session')).status).toBe(200);
  });

  it('refuses the last login that a configured service can use', async () => {
    const browser = await openBrowser(running, [MAIN, OTHER]);
    await browser.signIn(EMAIL, '/auth/sign-in?with=main');
    await browser.add(SECOND, 'other');
    const onlyMain = await openBrowser(running, [MAIN]);
    await onlyMain.signIn();
    expect((await onlyMain.call('DELETE', `/api/logins/${running.loginId}`)).status).toBe(409);
  });

  it('cannot reach the login of another user', async () => {
    const theirs = await addPerson('other', SECOND);
    await addPerson('third', STRANGER);
    const browser = await openBrowser(running);
    await browser.signIn();
    expect((await browser.call('DELETE', `/api/logins/${theirs}`)).status).toBe(404);
  });
});

describe('several sign-in services', () => {
  it('offers a choice and signs in with the chosen one', async () => {
    const browser = await openBrowser(running, [MAIN, OTHER]);
    const choice = await browser.visit('/auth/sign-in?to=/BIN-014');
    expect(choice.status).toBe(200);
    const text = await choice.text();
    expect(text).toContain('Login with Main');
    expect(text).toContain('Login with Other');
    const landed = await browser.signIn(EMAIL, '/auth/sign-in?to=/BIN-014&with=main');
    expect(landed.headers.get('location')).toBe('/BIN-014');
  });

  it('does not accept the answer of one service for another', async () => {
    const browser = await openBrowser(running, [MAIN, OTHER]);
    const authorize = await browser.begin('/auth/sign-in?with=other');
    expect(authorize.searchParams.get('redirect_uri')).toBe('https://binventory.example.com/auth/callback/other');
    const callback = await browser.approve(authorize);
    expect((await browser.visit(callback.replace('/auth/callback/other', '/auth/callback'))).status).toBe(403);
    expect(browser.cookies.size).toBe(0);
  });

  it('keeps equal subjects and addresses from different services apart', async () => {
    await approveEmail(running.db, 'demo', SECOND, MAIN.key);
    const browser = await openBrowser(running, [MAIN, OTHER]);
    expect((await browser.signIn(EMAIL, '/auth/sign-in?with=other')).status).toBe(403);
    expect((await browser.signIn(SECOND, '/auth/sign-in?with=other')).status).toBe(403);
    expect((await browser.signIn(SECOND, '/auth/sign-in?with=main')).status).toBe(302);
  });

  it('ends sessions of a service that is no longer configured', async () => {
    const browser = await openBrowser(running, [MAIN, OTHER]);
    await browser.signIn(EMAIL, '/auth/sign-in?with=main');
    await browser.add(SECOND, 'other');
    await browser.signIn(SECOND, '/auth/sign-in?with=other');
    const headers = { cookie: `__Host-binventory=${browser.cookies.get('__Host-binventory')}` };
    expect((await running.open().request('/api/session', { headers })).status).toBe(401);
  });
});

describe('the users command', () => {
  const command = (...values: string[]) =>
    execFileSync('node', ['--no-warnings', '--import', 'tsx', 'src/server/users-command.ts', ...values], {
      encoding: 'utf8',
      stdio: 'pipe',
      env: {
        ...process.env,
        ...running.env,
        FILES_DIR: running.directory,
        PUBLIC_URL: 'https://binventory.example.com',
        OIDC_ISSUER: MAIN.issuer,
        OIDC_CLIENT_ID: 'id',
        OIDC_CLIENT_SECRET: 'secret',
      },
    });

  it('approves another address and removes the lost login', async () => {
    expect(command('list')).toContain(`login ${running.loginId}: idp.example.com, ${EMAIL}`);
    expect(() => command('remove-login', String(running.loginId))).toThrow('The last login cannot be removed');
    expect(command('approve', 'demo', SECOND)).toContain(`approved, not used yet: idp.example.com, ${SECOND}`);

    const browser = await openBrowser(running);
    await browser.signIn(SECOND);
    expect(command('remove-login', String(running.loginId))).not.toContain(`, ${EMAIL}`);
    expect((await browser.signIn(EMAIL)).status).toBe(403);
  });

  it('explains itself and refuses mistakes', () => {
    expect(() => command()).toThrow('Usage');
    expect(() => command('approve', 'nobody', SECOND)).toThrow('There is no user called nobody');
    expect(() => command('approve', 'demo', SECOND, 'unknown')).toThrow('Unknown provider unknown');
  });
});
