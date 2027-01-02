import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inHousehold, startHousehold } from '../src/server/households.js';
import { createSession, isActive, sessionCookie } from '../src/server/sessions.js';
import { recheckLogins } from '../src/server/login-checks.js';
import { readSignInSettings, type Provider, type SignInSettings } from '../src/server/settings.js';
import { sweepLogins } from '../src/server/sign-in-scope.js';
import { approveEmail } from '../src/server/users.js';
import type { HouseholdSignIn, RemovedPerson } from '../src/shared/household-sign-in.js';
import type { AdminOverview } from '../src/shared/operator.js';
import type { Household, NewInvite, OwnAccount, Session } from '../src/shared/types.js';
import { openBrowser, SECOND, STRANGER } from './browser.js';
import { EMAIL, MAIN, SERVER, SETTINGS, startApp, type TestApp } from './helpers.js';

const KEY = Buffer.alloc(32, 7);
const OWN: Provider = {
  id: 'own', name: 'Elm Street', issuer: 'https://auth.example.org/application/o/inventory/', key: 'own',
  clientId: 'inventory', clientSecret: 'invented-own-secret', callback: '/auth/callback/home/1',
};
const INPUT = { name: OWN.name, issuer: OWN.issuer, clientId: OWN.clientId, secret: OWN.clientSecret, isOpen: false, group: '', writers: '' };
const HOUR = 60 * 60 * 1000;
const path = '/api/household/sign-in';

let running: TestApp;
beforeEach(async () => {
  running = await startApp();
  for (const kind of ['warn', 'error', 'info'] as const) vi.spyOn(console, kind).mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await running.close();
});

type Browser = Awaited<ReturnType<typeof open>>;
const open = async () => {
  const browser = await openBrowser(running, [MAIN], false, false, { households: { key: KEY, privateHosts: [] } }, [OWN]);
  browser.idps[1]!.tampering.claims = { email_verified: false };
  return { ...browser, own: browser.idps[1]! };
};
const read = async <T>(response: Response | Promise<Response>) => (await (await response).json()) as T;
const landed = (response: Response) => response.headers.get('location');
const reasonOf = async (response: Response) => /<h2>([^<]+)<\/h2>/.exec(await response.text())?.[1];
const allow = (household = 1) => running.db.run('INSERT INTO household_sign_in (household_id, revision) VALUES (?, 0)', household);
const look = (browser: Browser) => read<HouseholdSignIn>(browser.visit(path));
const test = async (browser: Browser, email = EMAIL) => {
  const { location } = await read<{ location: string }>(browser.call('POST', '/auth/test-provider', { household: 1 }));
  return browser.visit(await browser.approve(new URL(location), email));
};

/** An owner who has set it, tried it and turned it on. */
async function ready(email = EMAIL) {
  await allow();
  const owner = await open();
  await owner.signIn();
  expect((await owner.call('PUT', path, INPUT)).status).toBe(204);
  expect(landed(await test(owner, email))).toBe('/account/household?sign-in=tested');
  expect((await owner.call('POST', `${path}/on`)).status).toBe(204);
  return { owner, page: new URL((await look(owner)).page).pathname };
}

const ask = async (browser: Browser, page: string) => new URL(landed(await browser.call('POST', page))!);
const enter = async (browser: Browser, page: string, email: string) => browser.visit(await browser.approve(await ask(browser, page), email));

/** Somebody who has come in with an invite through the household's provider. */
async function invited(owner: Browser, email = SECOND) {
  const { code } = await read<NewInvite>(owner.call('POST', '/api/household/invites'));
  const guest = await open();
  const begun = await guest.call('POST', '/auth/invite', { code, join: '1', with: 'household' });
  const landedAt = landed(await guest.visit(await guest.approve(new URL(landed(begun)!), email)));
  return { guest, landedAt };
}
const isIn = async (browser: Browser) => (await browser.visit('/api/session')).status === 200;

describe('the settings', () => {
  it('are only there where the site’s admin allows them, and only for owners', async () => {
    const owner = await open();
    await owner.signIn();
    expect(await look(owner)).toBeNull();
    expect((await owner.call('PUT', path, INPUT)).status).toBe(403);
    expect((await read<AdminOverview>(owner.visit('/api/admin'))).households[0]!.ownSignIn).toBe(false);
    expect((await owner.call('PUT', '/api/admin/homes/1/sign-in', { allowed: true })).status).toBe(204);
    expect((await read<AdminOverview>(owner.visit('/api/admin'))).households[0]!.ownSignIn).toBe(true);
    expect(await look(owner)).toMatchObject({ provider: null, callback: 'https://binventory.example.com/auth/callback/home/1', confirm: null });
    await running.db.run("UPDATE members SET role = 'member'");
    expect((await owner.visit(path)).status).toBe(403);
    expect((await owner.call('PUT', path, INPUT)).status).toBe(403);
    expect((await owner.call('POST', '/auth/test-provider', { household: 1 })).status).toBe(403);
  });

  it('are not offered without a key', async () => {
    await allow();
    expect(await running.get(path)).toBeNull();
    expect((await running.get<AdminOverview>('/api/admin')).households[0]).not.toHaveProperty('ownSignIn');
  });

  it('never show the secret, and keep it sealed for this household, issuer and client', async () => {
    const { owner } = await ready();
    expect(await (await owner.visit(path)).text()).not.toContain(INPUT.secret);
    const row = (await running.db.first<{ sealed_secret: string }>('SELECT sealed_secret FROM household_sign_in'))!;
    expect(row.sealed_secret).toMatch(/^v1:/);
    expect(Buffer.from(row.sealed_secret.slice(3), 'base64url').toString('latin1')).not.toContain(INPUT.secret);
    await running.db.run("UPDATE household_sign_in SET client_id = 'another'");
    expect((await owner.call('POST', '/auth/test-provider', { household: 1 })).status).toBe(409);
  });

  it('take the address without its last slash or with that of its document, and refuse what does not answer', async () => {
    await allow();
    const owner = await open();
    await owner.signIn();
    for (const issuer of [OWN.issuer.slice(0, -1), `${OWN.issuer}.well-known/openid-configuration`]) {
      expect((await owner.call('PUT', path, { ...INPUT, issuer })).status).toBe(204);
      expect((await look(owner)).provider!.issuer).toBe(OWN.issuer);
    }
    for (const issuer of ['http://auth.example.org/application/o/inventory/', 'https://auth.example.org/other/', 'not an address']) {
      expect((await owner.call('PUT', path, { ...INPUT, issuer })).status).toBe(400);
    }
  });

  it('need a fresh sign-in, a test before they count, and another one after a change', async () => {
    await allow();
    const owner = await open();
    await owner.signIn();
    await owner.call('PUT', path, INPUT);
    expect((await owner.call('POST', `${path}/on`)).status).toBe(409);
    await test(owner);
    expect((await look(owner)).provider!.state).toBe('tested');
    for (let i = 0; i < 2; i++) expect((await owner.call('POST', `${path}/on`)).status).toBe(204);
    expect((await owner.call('PUT', path, { name: 'Elm', issuer: OWN.issuer, clientId: OWN.clientId, isOpen: false, group: '', writers: '' })).status).toBe(204);
    expect((await look(owner)).provider).toMatchObject({ name: 'Elm', state: 'on' });
    await owner.call('PUT', path, INPUT);
    expect((await look(owner)).provider!.state).toBe('untested');
    await running.db.run('UPDATE sessions SET signed_in_at = ?', Date.now() - HOUR);
    const { confirm } = await look(owner);
    expect(confirm).toMatch(/^\/auth\/sign-in\?/);
    expect(await read(owner.call('DELETE', path))).toEqual({ location: confirm });
    expect((await look(owner)).provider).not.toBeNull();
  });

  it('do not count as tested when they changed during the test', async () => {
    await allow();
    const owner = await open();
    await owner.signIn();
    await owner.call('PUT', path, INPUT);
    const { location } = await read<{ location: string }>(owner.call('POST', '/auth/test-provider', { household: 1 }));
    const answer = await owner.approve(new URL(location));
    await owner.call('PUT', path, INPUT);
    expect((await owner.visit(answer)).status).toBeGreaterThanOrEqual(400);
    expect((await look(owner)).provider!.state).toBe('untested');
  });
});

describe('the page before signing in', () => {
  it('shows the button at the household’s own address, and does not tell which addresses exist', async () => {
    const { page } = await ready();
    const guest = await open();
    expect(await (await guest.visit(page)).text()).toContain('Login with Elm Street');
    const unknown = await guest.visit('/auth/home/aaaaaaaaaaaaaaaa');
    const general = await guest.visit('/auth/home/b');
    expect([unknown.status, await unknown.text()]).toEqual([general.status, await general.text()]);
    for (const at of ['/', '/auth/home/1']) expect(await (await guest.visit(at)).text()).not.toContain('Elm Street');
    for (const at of ['/auth/callback/home/1', '/auth/callback/home/2']) {
      const answer = await guest.visit(`${at}?state=x&code=y`);
      expect(await answer.text()).not.toContain('Elm Street');
    }
  });

  it('remembers the household in a browser that has come in this way', async () => {
    const { owner } = await ready();
    const { guest } = await invited(owner);
    await guest.call('POST', '/auth/sign-out');
    expect(await (await guest.visit('/')).text()).toContain('Login with Elm Street');
    await owner.call('POST', `${path}/off`);
    expect(await (await guest.visit('/')).text()).not.toContain('Elm Street');
  });
});

describe('who gets in', () => {
  it('takes an invited person, asks for PKCE, and refuses everybody else like an unknown account today', async () => {
    const { owner, page } = await ready();
    const { guest, landedAt } = await invited(owner);
    expect(landedAt).toBe('/');
    expect(await isIn(guest)).toBe(true);
    const stranger = await open();
    const asked = await ask(stranger, page);
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({ code_challenge_method: 'S256', redirect_uri: 'https://binventory.example.com/auth/callback/home/1' });
    const refused = await stranger.visit(await stranger.approve(asked, STRANGER));
    expect([refused.status, await reasonOf(refused)]).toEqual([403, 'This Elm Street account is not on the list']);
    expect(await isIn(stranger)).toBe(false);
  });

  it('knows nobody by address, neither an approved one nor that of a member', async () => {
    await approveEmail(running.db, 'demo', SECOND, MAIN.key);
    const { owner, page } = await ready(STRANGER);
    owner.own.tampering.claims = { email_verified: true };
    await running.db.run('INSERT INTO approvals (user_id, issuer, email, created_at) VALUES (1, ?, ?, 1)', `household:1:${OWN.issuer}`, SECOND);
    for (const email of [EMAIL, SECOND]) {
      const guest = await open();
      guest.own.tampering.claims = { email_verified: true };
      expect((await enter(guest, page, email)).status).toBe(403);
    }
  });

  it.each([
    ['another issuer', { iss: 'https://auth.example.org/application/o/other/' }],
    ['another application', { aud: 'other' }],
    ['an old nonce', { nonce: 'old' }],
    ['an expired answer', { exp: 1 }],
  ])('refuses %s without details', async (_, claims) => {
    const { owner, page } = await ready();
    await invited(owner);
    const guest = await open();
    guest.own.tampering.claims = claims;
    const answer = await enter(guest, page, SECOND);
    expect([answer.status, await reasonOf(answer)]).toEqual([502, 'Elm Street did not answer as expected']);
    expect(await isIn(guest)).toBe(false);
  });

  it('refuses the answer of the site’s provider at its callback, and the other way around', async () => {
    const { owner, page } = await ready();
    await invited(owner);
    const guest = await open();
    const main = await guest.approve(await guest.begin('/auth/sign-in?with=main'));
    await guest.visit(main.replace(MAIN.callback, OWN.callback));
    expect(await isIn(guest)).toBe(false);
    const own = await guest.approve(await ask(guest, page), SECOND);
    await guest.visit(own.replace(OWN.callback, MAIN.callback));
    expect(await isIn(guest)).toBe(false);
  });

  it('refuses an answer that was begun before it was turned off or changed', async () => {
    const { owner, page } = await ready();
    await invited(owner);
    const [first, second] = [await open(), await open()];
    const answers = [await first.approve(await ask(first, page), SECOND), await second.approve(await ask(second, page), SECOND)];
    await owner.call('POST', `${path}/off`);
    await first.visit(answers[0]!);
    await owner.call('PUT', path, INPUT);
    await test(owner);
    await owner.call('POST', `${path}/on`);
    await second.visit(answers[1]!);
    expect([await isIn(first), await isIn(second)]).toEqual([false, false]);
  });

  it('starts no session when it is turned off while the service answers', async () => {
    const { owner, page } = await ready();
    const { guest } = await invited(owner);
    await guest.call('POST', '/auth/sign-out');
    const answer = await guest.approve(await ask(guest, page), SECOND);
    const request = guest.own.app.request.bind(guest.own.app);
    vi.spyOn(guest.own.app, 'request').mockImplementation(async (...values) => {
      if (String(values[0]).endsWith('/token')) await owner.call('POST', `${path}/off`);
      return request(...values);
    });
    expect((await guest.visit(answer)).status).toBe(502);
    await test(owner);
    await owner.call('POST', `${path}/on`);
    expect(await isIn(guest)).toBe(false);
    expect(await running.db.all('SELECT 1 FROM sessions s JOIN logins l ON l.id = s.login_id WHERE l.only_household_id = 1')).toEqual([]);
  });

  it('works in two tabs at once, and does not change the person of a browser', async () => {
    const { owner, page } = await ready();
    const { guest } = await invited(owner);
    const [one, two] = [await ask(guest, page), await ask(guest, page)];
    for (const tab of [two, one]) expect((await guest.visit(await guest.approve(tab, SECOND))).status).toBe(302);
    const before = await read<Session>(owner.visit('/api/session'));
    const other = await enter(owner, page, SECOND);
    expect([other.status, await reasonOf(other)]).toEqual([409, 'You are signed in as somebody else here']);
    expect(await read<Session>(owner.visit('/api/session'))).toEqual(before);
  });

  it('does not link an account that belongs to somebody else', async () => {
    const { owner } = await ready();
    await invited(owner);
    const answer = await test(owner, SECOND);
    expect([answer.status, await reasonOf(answer)]).toEqual([409, 'The login was not added']);
  });

  it('accepts no invite of another household, or after it was turned off', async () => {
    const { owner } = await ready();
    const { code } = await read<NewInvite>(owner.call('POST', '/api/household/invites'));
    const guest = await open();
    expect(await (await guest.call('POST', '/auth/invite', { code })).text()).toContain('Login with Elm Street');
    await owner.call('POST', `${path}/off`);
    expect(await (await guest.call('POST', '/auth/invite', { code })).text()).not.toContain('Elm Street');
  });
});

describe('a session through it', () => {
  it('is a member, also for an owner, and changes neither logins nor the sign-in', async () => {
    const { page } = await ready();
    const limited = await open();
    expect((await enter(limited, page, EMAIL)).status).toBe(302);
    const session = await read<Session>(limited.visit('/api/session'));
    expect(session.households).toMatchObject([{ id: 1, role: 'writer' }]);
    expect(await read<OwnAccount>(limited.visit('/api/account'))).toMatchObject({ limited: true, providers: [], approved: [], admin: false, logins: [{ provider: 'Elm Street' }] });
    expect((await limited.visit('/api/admin')).status).toBe(404);
    expect(await (await limited.visit('/admin')).text()).not.toContain('data-service');
    expect((await limited.visit(path)).status).toBe(403);
    expect((await limited.call('POST', '/api/household/invites')).status).toBe(403);
    expect(await read(limited.visit('/api/household/invites'))).toMatchObject({ total: 0 });
    for (const body of [{ action: 'rename', name: 'Mine', country: 'Germany' }, { action: 'close', name: 'Home' }, { action: 'leave' }]) {
      expect((await limited.call('POST', '/api/household', body)).status).toBe(403);
    }
    expect((await limited.call('POST', '/auth/add-login', { provider: 'main' })).status).toBe(403);
    const [login] = await running.db.all<{ id: number }>('SELECT id FROM logins WHERE only_household_id IS NULL');
    expect((await limited.call('DELETE', `/api/logins/${login!.id}`)).status).toBe(403);
  });

  it('sees and ends only the assistants that it has connected itself', async () => {
    const { owner, page } = await ready();
    const limited = await open();
    await enter(limited, page, EMAIL);
    await running.db.run("INSERT INTO assistant_clients (id, name, redirects, auth_method, registered_by, created_at) VALUES ('c', 'Workbench', '[]', 'none', 'x', 1)");
    await running.db.run(
      `INSERT INTO assistant_tokens (login_id, token_hash, name, access, created_at, expires_at, client_id, resource, household_id)
       SELECT id, 'h' || id, CASE WHEN only_household_id IS NULL THEN 'Site' ELSE 'Own' END, 'look', 1, ?, 'c', 'r', 1 FROM logins ORDER BY id`, Date.now() + HOUR,
    );
    const seen = async (browser: Browser) => read<{ id: number; name: string }[]>(browser.visit('/api/assistants'));
    expect((await seen(limited)).map(({ name }) => name)).toEqual(['Own']);
    const all = await seen(owner);
    expect(all.map(({ name }) => name).sort()).toEqual(['Own', 'Site']);
    expect((await limited.call('DELETE', `/api/assistants/${all.find(({ name }) => name === 'Site')!.id}`)).status).toBe(404);
  });

  it.skipIf(!SERVER)('sees no other household of the person', async () => {
    const { owner, page } = await ready();
    const other = await startHousehold(running.db, 'Oak Avenue', 1, 1, 'Germany');
    const limited = await open();
    await enter(limited, page, EMAIL);
    expect((await read<Session>(limited.visit('/api/session'))).households!.map(({ id }) => id)).toEqual([1]);
    expect((await read<Session>(owner.visit('/api/session'))).households!.map(({ id }) => id).sort()).toEqual([1, other]);
    for (const at of ['/api/things', '/api/household/people', '/api/overview', path]) {
      expect((await limited.visit(at, { 'x-binventory-household': String(other) })).status).toBe(403);
      expect((await limited.visit(`${at}?household=${other}`, {})).status).toBe(403);
    }
    expect((await limited.call('PUT', `/api/session/household/${other}`)).status).toBeGreaterThanOrEqual(400);
    const session = (await running.db.first<{ id: string }>('SELECT s.token_hash AS id FROM sessions s JOIN logins l ON l.id = s.login_id WHERE l.only_household_id = 1'))!.id;
    const live = (household: number) => inHousehold(household, () => isActive(running.db, session));
    expect([await live(1), await live(other)]).toEqual([true, false]);
  });

  it.skipIf(!SERVER)('can have the same account of the same service in two households', async () => {
    const { owner } = await ready();
    const other = await startHousehold(running.db, 'Oak Avenue', 1, 1, 'Germany');
    await allow(other);
    const there = { 'x-binventory-household': String(other) };
    expect((await owner.call('PUT', path, INPUT, there)).status).toBe(204);
    const rows = await running.db.all<{ sealed_secret: string }>('SELECT sealed_secret FROM household_sign_in ORDER BY household_id');
    await running.db.run('UPDATE household_sign_in SET sealed_secret = ? WHERE household_id = ?', rows[0]!.sealed_secret, other);
    expect((await owner.call('POST', '/auth/test-provider', { household: other })).status).toBe(409);
  });
});

describe('a provider that lets everybody in', () => {
  const settings: SignInSettings = { ...SETTINGS, households: { key: KEY, privateHosts: [] } };
  const askAgain = (browser: Browser, at = 16 * 60 * 1000) => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + at);
    return recheckLogins(running.db, settings, async (url, options) => browser.own.app.request(url, options as RequestInit))
      .finally(() => vi.mocked(Date.now).mockRestore());
  };
  /** One that gives refresh tokens, shared by all browsers of a test. */
  async function opened(more: Partial<typeof INPUT> = {}) {
    await allow();
    const owner = await open();
    owner.own.refreshing.isOn = true;
    await owner.signIn();
    owner.own.tampering.claims = { email_verified: false, groups: ['members'] };
    expect((await owner.call('PUT', path, { ...INPUT, isOpen: true, ...more })).status).toBe(204);
    expect(landed(await test(owner))).toBe('/account/household?sign-in=tested');
    await owner.call('POST', `${path}/on`);
    return { owner, page: new URL((await look(owner)).page).pathname };
  }
  const arrive = async (owner: Browser, page: string, email = SECOND, groups = ['members']) => {
    const guest = await open();
    Object.assign(guest, { own: owner.own });
    guest.idps[1] = owner.own;
    owner.own.tampering.claims = { email_verified: false, groups };
    return { guest, answer: await enter(guest, page, email) };
  };
  const roleOf = async (browser: Browser) => (await read<Session>(browser.visit('/api/session'))).households![0]!.role;
  const people = () => running.db.all<{ name: string }>('SELECT u.name FROM members m JOIN users u ON u.id = m.user_id WHERE m.household_id = 1 ORDER BY u.id');

  it('makes them members at their first sign-in, once, and writers by a group', async () => {
    const { owner, page } = await opened({ writers: 'keepers' });
    const { guest, answer } = await arrive(owner, page);
    expect([answer.status, landed(answer)]).toEqual([302, '/']);
    expect(await roleOf(guest)).toBe('member');
    await arrive(owner, page);
    expect(await people()).toHaveLength(2);
    expect(await roleOf((await arrive(owner, page, STRANGER, ['members', 'keepers'])).guest)).toBe('writer');
    expect((await guest.visit('/api/admin')).status).toBe(404);
  });

  it('lets in only those with the group it needs, at each sign-in and at the test', async () => {
    const { owner, page } = await opened({ group: 'members' });
    const { guest } = await arrive(owner, page);
    expect(await isIn(guest)).toBe(true);
    expect((await arrive(owner, page, STRANGER, ['others'])).answer.status).toBe(403);
    expect((await arrive(owner, page, SECOND, [])).answer.status).toBe(403);
    expect(await isIn(guest)).toBe(false);
    owner.own.tampering.claims = { groups: ['others'] };
    expect((await test(owner)).status).toBe(403);
    expect(await people()).toHaveLength(2);
  });

  it('is asked again after a quarter of an hour, and ends the access of who is gone with their assistants', async () => {
    const { owner, page } = await opened();
    const { guest } = await arrive(owner, page);
    const login = (await running.db.first<{ id: number }>('SELECT id FROM logins WHERE email = ? AND only_household_id = 1', SECOND))!.id;
    await running.db.run("INSERT INTO assistant_clients (id, name, redirects, auth_method, registered_by, created_at) VALUES ('c', 'Workbench', '[]', 'none', 'x', 1)");
    await running.db.run(
      `INSERT INTO assistant_tokens (login_id, token_hash, name, access, created_at, expires_at, client_id, resource, household_id)
       VALUES (?, 'h', 'Workbench', 'look', 1, ?, 'c', 'r', 1)`, login, Date.now() + 48 * HOUR,
    );
    await askAgain(owner, 60 * 1000);
    expect(owner.own.refreshing.asked).toBe(0);
    for (let round = 1; round <= 2; round++) {
      await askAgain(owner, round * 16 * 60 * 1000);
      expect([owner.own.refreshing.asked, await isIn(guest)]).toEqual([round, true]);
    }
    owner.own.refreshing.tokens.clear();
    await askAgain(owner, 3 * 16 * 60 * 1000);
    expect(await isIn(guest)).toBe(false);
    expect(await running.db.first('SELECT 1 FROM assistant_tokens WHERE revoked_at IS NULL')).toBeUndefined();
    expect(await isIn(owner)).toBe(true);
    expect(await people()).toHaveLength(2);
    expect((await arrive(owner, page)).answer.status).toBe(302);
  });

  it('asks everybody else too while one provider fails for many people, and not the same ones each minute', async () => {
    const { owner, page } = await opened();
    await arrive(owner, page);
    const broken = vi.fn(() => Promise.reject(new TypeError('fetch failed')));
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60 * 1000);
    for (let i = 0; i < 3; i++) await recheckLogins(running.db, settings, broken);
    vi.mocked(Date.now).mockRestore();
    expect(broken).toHaveBeenCalledTimes(1);
  });

  it('keeps the new token when the service fails right after giving it', async () => {
    const { owner, page } = await opened({ group: 'members' });
    const { guest } = await arrive(owner, page);
    const row = () => running.db.first<{ sealed_token: string }>('SELECT sealed_token FROM login_checks WHERE login_id = (SELECT id FROM logins WHERE email = ?)', SECOND);
    const before = await row();
    const real = running.db.run.bind(running.db);
    const fails = vi.spyOn(running.db, 'run').mockImplementation(async (sql, ...values) => {
      if (sql.startsWith('UPDATE login_checks SET checked_at')) throw new Error('away');
      return real(sql, ...values);
    });
    await askAgain(owner);
    fails.mockRestore();
    expect((await row())!.sealed_token).not.toBe(before!.sealed_token);
    await askAgain(owner, 32 * 60 * 1000);
    expect(await isIn(guest)).toBe(true);
  });

  it('lets nobody in under rules that changed while the service answered, and can be set up again after it was removed', async () => {
    const { owner, page } = await opened();
    const guest = await open();
    guest.idps[1] = owner.own;
    const answer = await guest.approve(await ask(guest, page), SECOND);
    const request = owner.own.app.request.bind(owner.own.app);
    const waits = vi.spyOn(owner.own.app, 'request').mockImplementation(async (...values) => {
      if (String(values[0]).endsWith('/token')) await owner.call('PUT', path, { ...INPUT, secret: undefined, isOpen: false });
      return request(...values);
    });
    expect((await guest.visit(answer)).status).toBe(502);
    waits.mockRestore();
    expect(await people()).toHaveLength(1);
    expect((await look(owner)).provider).toMatchObject({ state: 'on', isOpen: false });
    expect((await owner.call('DELETE', path)).status).toBe(204);
    expect((await owner.call('PUT', path, INPUT)).status).toBe(204);
    expect((await look(owner)).provider).toMatchObject({ state: 'untested' });
  });

  it('ends the access of who has left the group, and of a token that is now about somebody else', async () => {
    const { owner, page } = await opened({ group: 'members' });
    const { guest } = await arrive(owner, page);
    owner.own.tampering.claims = { groups: [] };
    await askAgain(owner);
    expect(await isIn(guest)).toBe(false);
    const { guest: again } = await arrive(owner, page);
    owner.own.tampering.claims = { groups: ['members'], sub: 'somebody else' };
    await askAgain(owner);
    expect(await isIn(again)).toBe(false);
  });

  it('keeps people in for a day while it is down, holds them back after that, and takes them back when it answers', async () => {
    const { owner, page } = await opened();
    const { guest } = await arrive(owner, page);
    owner.own.refreshing.isDown = true;
    await askAgain(owner, 23 * HOUR);
    expect(await isIn(guest)).toBe(true);
    await askAgain(owner, 25 * HOUR);
    expect([await isIn(guest), await isIn(owner)]).toEqual([false, true]);
    owner.own.refreshing.isDown = false;
    await askAgain(owner, 26 * HOUR);
    expect(await isIn(guest)).toBe(true);
  });

  it('counts for a day when it gives no refresh token', async () => {
    const { owner, page } = await opened();
    owner.own.refreshing.isOn = false;
    const { guest } = await arrive(owner, page);
    await askAgain(owner, 23 * HOUR);
    expect(await isIn(guest)).toBe(true);
    await askAgain(owner, 25 * HOUR);
    expect(await isIn(guest)).toBe(false);
    expect((await arrive(owner, page)).answer.status).toBe(302);
  });

  it('does not bring back whom an owner has removed, with any login of the same address, until the owner lets them in', async () => {
    const { owner, page } = await opened();
    await arrive(owner, page);
    const id = (await running.db.first<{ user_id: number }>('SELECT user_id FROM logins WHERE email = ?', SECOND))!.user_id;
    expect((await owner.call('DELETE', `/api/household/people/${id}`)).status).toBeLessThan(300);
    const back = await arrive(owner, page);
    expect([back.answer.status, await isIn(back.guest)]).toEqual([403, false]);
    await running.db.run("UPDATE removed_people SET subject = 'other' WHERE issuer <> 'mailto'");
    expect((await arrive(owner, page)).answer.status).toBe(403);
    const removed = '/api/household/removed';
    expect((await (await arrive(owner, page, STRANGER)).guest.visit(removed)).status).toBe(403);
    const gone = await read<RemovedPerson[]>(owner.visit(removed));
    expect(gone).toHaveLength(1);
    await owner.call('POST', removed, { ...gone[0], at: 1 });
    expect(await read(owner.visit(removed))).toEqual(gone);
    expect((await owner.call('POST', removed, gone[0])).status).toBe(204);
    expect((await arrive(owner, page)).answer.status).toBe(302);
    expect(await read(owner.visit(removed))).toEqual([]);
  });

  it('takes back somebody who left by themselves', async () => {
    const { owner, page } = await opened();
    const { guest } = await arrive(owner, page);
    expect((await guest.call('POST', '/api/household', { action: 'leave' })).status).toBe(204);
    expect((await arrive(owner, page)).answer.status).toBe(302);
  });

  it('can be the only one of a copy of its own, never Google, and stays closed without the setting', async () => {
    const env = { PUBLIC_URL: SETTINGS.publicUrl, OIDC_ISSUER: MAIN.issuer, OIDC_CLIENT_ID: MAIN.clientId, OIDC_CLIENT_SECRET: MAIN.clientSecret };
    const read = (more: Record<string, string>) => readSignInSettings({ ...env, ...more });
    expect(read({ OIDC_EVERYBODY_JOINS: '1', OIDC_ISSUER: 'https://accounts.google.com/' })).toEqual({ problems: ['OIDC_EVERYBODY_JOINS cannot be used with Google'] });
    const stranger = async (more: Record<string, string>) => {
      const found = read(more);
      if (!('settings' in found)) throw new Error('not expected');
      const browser = await openBrowser(running, [...found.settings.providers]);
      browser.tampering.claims = { email_verified: false, groups: ['members'] };
      return { browser, status: (await browser.signIn(STRANGER)).status };
    };
    expect((await stranger({})).status).toBe(403);
    expect((await stranger({ OIDC_EVERYBODY_JOINS: '1', OIDC_GROUP: 'others' })).status).toBe(403);
    const { browser, status } = await stranger({ OIDC_EVERYBODY_JOINS: '1', OIDC_GROUP: 'members' });
    expect(status).toBe(302);
    expect((await (await browser.visit('/api/session')).json() as Session).households).toMatchObject([{ id: 1, role: 'member' }]);
  });
});

describe('the end of it', () => {
  async function connected() {
    const { owner, page } = await ready();
    const { guest } = await invited(owner);
    const login = (await running.db.first<{ id: number; user_id: number }>("SELECT id, user_id FROM logins WHERE email = ? AND only_household_id = 1", SECOND))!;
    await running.db.run("INSERT INTO assistant_clients (id, name, redirects, auth_method, registered_by, created_at) VALUES ('c', 'Workbench', '[]', 'none', 'x', 1)");
    await running.db.run(
      `INSERT INTO assistant_tokens (login_id, token_hash, name, access, created_at, expires_at, client_id, resource, household_id)
       VALUES (?, 'h', 'Workbench', 'look', 1, ?, 'c', 'https://binventory.example.com/mcp', 1)`, login.id, Date.now() + HOUR,
    );
    const token = async () => (await running.db.first<{ revoked_at: number | null }>('SELECT revoked_at FROM assistant_tokens'))!.revoked_at;
    return { owner, page, guest, login, token };
  }

  it('turned off, signs its people out and disconnects their assistants, and nobody else', async () => {
    const { owner, guest, token, page } = await connected();
    expect(await look(owner)).toMatchObject({ onlyWay: 1, assistants: ['Workbench'] });
    expect((await owner.call('POST', `${path}/off`)).status).toBe(204);
    expect([await isIn(guest), await isIn(owner)]).toEqual([false, true]);
    expect(await token()).not.toBeNull();
    expect((await owner.call('POST', `${path}/on`)).status).toBe(409);
    await test(owner);
    await owner.call('POST', `${path}/on`);
    expect((await enter(guest, page, SECOND)).status).toBe(302);
  });

  it('counts at once for a session that is still in the database', async () => {
    const { login } = await connected();
    const cookie = sessionCookie(await createSession(running.db, login.id));
    const app = running.open();
    const status = async () => (await app.request('/api/session', { headers: { cookie } })).status;
    expect(await status()).toBe(200);
    await running.db.run('UPDATE household_sign_in SET enabled_at = NULL');
    expect(await status()).toBe(401);
  });

  it('removed or no longer allowed, forgets its logins and keeps the members', async () => {
    const { owner, guest } = await connected();
    expect((await owner.call('PUT', '/api/admin/homes/1/sign-in', { allowed: false })).status).toBe(204);
    expect([await isIn(guest), await isIn(owner)]).toEqual([false, true]);
    expect(await running.db.all('SELECT 1 FROM logins WHERE only_household_id IS NOT NULL')).toEqual([]);
    expect((await read<Household>(owner.visit('/api/household/people'))).people).toHaveLength(2);
  });

  it('ends the login of a person who is removed, and the provider when its owner is', async () => {
    const { owner, guest, login } = await connected();
    expect((await owner.call('DELETE', `/api/household/people/${login.user_id}`, undefined, { 'x-request-id': crypto.randomUUID() })).status).toBeLessThan(300);
    expect(await isIn(guest)).toBe(false);
    expect(await running.db.all('SELECT 1 FROM logins l LEFT JOIN assistant_tokens a ON a.login_id = l.id WHERE l.id = ?', login.id)).toEqual([]);
    expect((await look(owner)).provider!.state).toBe('on');
    const { guest: next } = await invited(owner);
    const person = (await running.db.first<{ user_id: number }>('SELECT user_id FROM logins WHERE email = ? AND only_household_id = 1', SECOND))!.user_id;
    expect((await owner.call('POST', '/api/household', { action: 'handover', person })).status).toBe(204);
    expect(await isIn(next)).toBe(false);
    expect((await running.db.first<{ enabled_at: number | null }>('SELECT enabled_at FROM household_sign_in'))!.enabled_at).toBeNull();
  });

  it('is not the last login that the site keeps, and its own can be removed', async () => {
    const { owner } = await connected();
    const logins = (await read<OwnAccount>(owner.visit('/api/account'))).logins;
    expect(logins.map(({ space }) => space)).toEqual([undefined, 'Home']);
    expect((await owner.call('DELETE', `/api/logins/${logins[0]!.id}`)).status).toBe(409);
    expect((await owner.call('DELETE', `/api/logins/${logins[1]!.id}`)).status).toBe(204);
  });

  it('sweeps the logins that an earlier version left behind', async () => {
    const { login } = await connected();
    await running.db.run('DELETE FROM members WHERE user_id = ?', login.user_id);
    await sweepLogins(running.db);
    expect(await running.db.first('SELECT 1 FROM logins WHERE id = ?', login.id)).toBeUndefined();
    const isOn = async () => (await running.db.first<{ enabled_at: number | null }>('SELECT enabled_at FROM household_sign_in'))!.enabled_at !== null;
    expect(await isOn()).toBe(true);
    await running.db.run("UPDATE members SET role = 'member'");
    await sweepLogins(running.db);
    expect(await isOn()).toBe(false);
  });
});
