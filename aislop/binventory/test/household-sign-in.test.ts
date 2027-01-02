import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inHousehold, startHousehold } from '../src/server/households.js';
import { createSession, isActive, sessionCookie } from '../src/server/sessions.js';
import type { Provider } from '../src/server/settings.js';
import { sweepLogins } from '../src/server/sign-in-scope.js';
import { approveEmail } from '../src/server/users.js';
import type { HouseholdSignIn } from '../src/shared/household-sign-in.js';
import type { AdminOverview } from '../src/shared/operator.js';
import type { Household, NewInvite, OwnAccount, Session } from '../src/shared/types.js';
import { openBrowser, SECOND, STRANGER } from './browser.js';
import { EMAIL, MAIN, SERVER, startApp, type TestApp } from './helpers.js';

const KEY = Buffer.alloc(32, 7);
const OWN: Provider = {
  id: 'own', name: 'Elm Street', issuer: 'https://auth.example.org/application/o/inventory/', key: 'own',
  clientId: 'inventory', clientSecret: 'invented-own-secret', callback: '/auth/callback/home/1',
};
const INPUT = { name: OWN.name, issuer: OWN.issuer, clientId: OWN.clientId, secret: OWN.clientSecret };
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
    expect((await owner.call('PUT', path, { name: 'Elm', issuer: OWN.issuer, clientId: OWN.clientId })).status).toBe(204);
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
