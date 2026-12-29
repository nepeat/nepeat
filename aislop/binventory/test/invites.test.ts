import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ID_CHARACTERS } from '../src/shared/codes.js';
import * as inviteCodes from '../src/shared/invite-code.js';
import { SIGNED_OUT } from '../src/shared/printing.js';
import type { HistoryEvent, Household, InvalidCodes, NewInvite } from '../src/shared/types.js';
import { inviteAttempts } from '../src/server/invite-attempts.js';
import { inviteKey, keyInvites } from '../src/server/invites.js';
import { hash } from '../src/server/sessions.js';
import { openBrowser, PAGE, SECOND, STRANGER } from './browser.js';
import { EMAIL, MAIN, proofOf, SERVER, SETTINGS, startApp, type TestApp } from './helpers.js';
import { connectComputer, startPod } from './printing.js';

let running: TestApp;
let site: ReturnType<TestApp['open']>;
const root = '/api/household';
const lookupKey = inviteKey(MAIN.clientSecret, 'lookup');
const entries = () => running.get<InvalidCodes>(`/api/admin/invalid-codes`);
const people = () => running.get<Household>(root);
const create = async () => (await (await running.send('POST', `${root}/invites`)).json()) as NewInvite;
const cancel = (id: number) => running.send('DELETE', `${root}/invites/${id}`);
const attempt = (code: string, ip = '192.0.2.1', target = site, join = false) =>
  target.request('/auth/invite', {
    method: 'POST',
    headers: { origin: SETTINGS.publicUrl, 'x-real-ip': ip, 'x-forwarded-for': '198.51.100.1' },
    body: new URLSearchParams({ code, ...(join && { join: '1' }) }),
  });

beforeEach(async () => {
  running = await startApp();
  site = running.open({ signIn: { ...SETTINGS, trustTraefik: true } });
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await running.close();
});

async function start(code: string, email: string) {
  const browser = await openBrowser(running);
  const target = running.open({ signInFetch: async (url, options) => browser.idps[0]!.app.request(url, options as RequestInit) });
  const response = await attempt(code, undefined, target, true);
  expect(response.status).toBe(303);
  const authorize = new URL(response.headers.get('location')!);
  expect(authorize.searchParams.get('scope')).toBe('openid email');
  expect(authorize.href).not.toContain(code);
  const header = response.headers.getSetCookie()[0]!;
  for (const value of ['HttpOnly', 'Secure', 'SameSite=Lax']) expect(header).toContain(value);
  const [, name, value] = /^([^=]+)=([^;]+)/.exec(header)!;
  browser.cookies.set(name!, value!);
  const callback = await browser.approve(authorize, email);
  return { ...browser, callback, finish: () => browser.visit(callback) };
}

it.each([' ', '%20'])('reads a pasted invite link grouped with "%s" before the end of the message', async (space) => {
  const { code } = await create();
  const link = `${SETTINGS.publicUrl}/auth/invite#${code.match(/.../g)!.join(space)}`;
  const message = `Household inventory ${link} until Sunday`;
  expect(inviteCodes.codeIn(message, SETTINGS.publicUrl)).toBe(code);
  expect(await (await attempt(message)).text()).toContain('demo invited you');
});

it('logs successful account changes by number, without credentials or extra History entries', async () => {
  const log = vi.spyOn(console, 'info').mockImplementation(() => {});
  const unused = await create();
  expect((await cancel(unused.id)).status).toBe(204);
  expect((await cancel(unused.id)).status).toBe(409);
  const invite = await create();
  const member = await start(invite.code, STRANGER);
  expect((await member.finish()).status).toBe(302);
  expect((await member.add(SECOND)).status).toBe(302);
  const { id } = (await people()).people[1]!;
  const other = await running.db.first<{ id: number }>('SELECT id FROM logins WHERE email = ?', SECOND);
  expect((await member.call('DELETE', `/api/logins/${other!.id}`)).status).toBe(204);
  const open = await create();
  expect((await (await start(open.code, STRANGER)).finish()).status).toBe(302);
  expect((await running.send('DELETE', `${root}/people/${id}`)).status).toBe(204);
  expect(log.mock.calls).toEqual([
    [`security event=invite-created person=1 invite=${unused.id}`],
    [`security event=invite-canceled person=1 invite=${unused.id}`],
    [`security event=invite-created person=1 invite=${invite.id}`],
    [`security event=invite-used person=${id} invite=${invite.id}`],
    [`security event=signed-in person=${id}`],
    [`security event=login-added person=${id}`],
    [`security event=login-removed person=${id}`],
    [`security event=invite-created person=1 invite=${open.id}`],
    [`security event=signed-in person=${id}`],
    [`security event=person-removed person=1 removed=${id} invite=${invite.id}`],
  ]);
  expect(await running.get('/api/history')).toEqual([]);
});

it('keeps the secret out of previews, storage, labels, metrics and history', async () => {
  const before = Date.now();
  const { id, link, code } = await create();
  expect(code).toMatch(new RegExp(`^[${ID_CHARACTERS}]{9}$`, 'i'));
  expect(link).toBe(`${SETTINGS.publicUrl}/auth/invite#${code.toLowerCase()}`);
  const row = await running.db.first<{ code_hash: string }>('SELECT * FROM invites WHERE id = ?', id);
  expect(row?.code_hash).toBe(proofOf({ id, code }).hashes[0]);
  for (const secret of [code, hash(code.toLowerCase())]) expect(JSON.stringify(row)).not.toContain(secret);
  for (const path of ['/b8', '/BIN-008', '/bin-k7f3qx']) {
    expect((await site.request(path, { headers: PAGE })).headers.get('location')).toBe(`/auth/sign-in?to=${encodeURIComponent(path)}`);
  }
  const preview = await site.request('/auth/invite');
  expect(preview.headers.get('referrer-policy')).toBe('no-referrer');
  expect(await preview.text()).not.toContain('demo');
  for (const input of [code, link, code.toLowerCase()]) {
    const page = await attempt(input);
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(await page.text()).toContain('demo invited you');
  }
  const [open] = (await people()).invites;
  expect(open?.expiresAt).toBeGreaterThanOrEqual(before + 7 * 86400000);
  expect(open?.expiresAt).toBeLessThanOrEqual(Date.now() + 7 * 86400000);
  expect(await running.metrics()).not.toContain(code);
  expect(await running.get('/api/history')).toEqual([]);
  expect(await running.get('/api/household')).not.toHaveProperty('code');
});

it('keeps a newest-first list with the people, dates and outcomes of household invites', async () => {
  const used = await create();
  const member = await start(used.code, STRANGER);
  expect((await member.finish()).status).toBe(302);
  const expired = await create();
  await running.db.run('UPDATE invites SET expires_at = 1 WHERE id = ?', expired.id);
  const canceled = await create();
  expect((await cancel(canceled.id)).status).toBe(204);
  const old = await create();
  await running.db.run('UPDATE invites SET created_at = NULL, sealed_code = NULL WHERE id = ?', old.id);
  const before = Date.now();
  const open = await create();
  const recent = await member.call('GET', `${root}/invites`);
  expect(recent.headers.get('cache-control')).toBe('no-store');
  const rows = [
    { ...open, status: 'open', createdBy: 'demo', createdAt: expect.any(Number) },
    { id: old.id, code: null, link: null, status: 'open' },
    { code: canceled.code, link: null, status: 'canceled' },
    { code: expired.code, link: null, status: 'expired' },
  ];
  const result = await recent.json() as { rows: { createdAt: number; expiresAt: number }[] };
  expect(result).toMatchObject({ total: 5, rows });
  expect(result.rows[0]!.createdAt).toBeGreaterThanOrEqual(before);
  expect(result.rows[1]!.createdAt).toBe(result.rows[1]!.expiresAt - 7 * 86400000);
  expect(await running.get(`${root}/invites?open=1`)).toMatchObject({ rows: rows.slice(0, 2), total: 2 });
  const { name, id } = (await people()).people[1]!;
  const history = { total: 5, rows: [...rows, { code: used.code, status: 'used', usedBy: name, link: null }] };
  expect(await running.get(`${root}/invites?limit=8`)).toMatchObject(history);
  expect(await (await attempt(old.code)).text()).toContain('demo invited you');
  expect((await running.send('DELETE', `${root}/people/${id}`)).status).toBe(204);
  const ended = history.rows.map((row) => (row.status === 'open' ? { ...row, status: 'canceled', link: null } : row));
  expect(await running.get(`${root}/invites?limit=8`)).toMatchObject({ total: 5, rows: ended });
  expect((await member.call('GET', `${root}/invites`)).status).toBe(401);
});

it.each(['removed', 'leaving'])('ends the open invites that somebody %s could read, and lets a new one in', async (how) => {
  const member = await start((await create()).code, STRANGER);
  expect((await member.finish()).status).toBe(302);
  const open = await create();
  expect(await (await member.call('GET', `${root}/invites?open=1`)).json()).toMatchObject({ rows: [{ code: open.code }], total: 1 });
  const late = await start(open.code, SECOND);
  const { id } = (await people()).people[1]!;
  const gone = how === 'removed' ? await running.send('DELETE', `${root}/people/${id}`) : await member.call('POST', root, { action: 'leave' });
  expect(gone.status).toBe(204);
  expect(await (await attempt(open.code)).text()).toContain('This invite was canceled');
  expect((await late.finish()).status).toBe(403);
  expect((await people()).people).toHaveLength(1);
  expect((await people()).invites).toEqual([]);
  const back = await start((await create()).code, STRANGER);
  expect((await back.finish()).status).toBe(302);
  expect((await people()).people).toHaveLength(2);
});

it('keeps the list readable without revealing a code under another key or in another row', async () => {
  const first = await create();
  const second = await create();
  const changed = running.open({ signIn: { ...SETTINGS, providers: [{ ...SETTINGS.providers[0]!, clientSecret: 'another test value' }] } });
  const path = `${root}/invites`;
  const hidden = { code: null, link: null, status: 'open' };
  expect(await (await running.request(path, {}, changed)).json()).toMatchObject({ rows: [hidden, hidden] });
  await running.db.run('UPDATE invites SET sealed_code = (SELECT sealed_code FROM invites WHERE id = ?) WHERE id = ?', first.id, second.id);
  expect(await running.get(path)).toMatchObject({ rows: [hidden, first] });
  expect(await (await attempt(second.code)).text()).toContain('demo invited you');
});

it('keeps invites to start a household out of the household list', async () => {
  if (running.db.kind !== 'postgres') return;
  const own = await create();
  const enabled = running.open({ allowNewHouseholds: true });
  const start = await (await running.request('/api/admin/invites', { method: 'POST' }, enabled)).json() as NewInvite;
  expect(await running.db.first('SELECT sealed_code, household_id FROM invites WHERE id = ?', start.id))
    .toEqual({ sealed_code: expect.any(String), household_id: null });
  expect(await running.get('/api/admin/invites')).toMatchObject({ invites: [start], total: 1 });
  expect(await running.get(`${root}/invites`)).toMatchObject({ rows: [own], total: 1 });
});

it('keeps the first household in step with sign-ins, printer choices and removals', async () => {
  const membership = () => running.db.all('SELECT user_id, role, printer_id FROM members WHERE household_id = 1 ORDER BY user_id');
  const owner = { user_id: 1, role: 'owner', printer_id: null };
  expect(await membership()).toEqual([owner]);
  const { code } = await create();
  expect((await (await start(code, STRANGER)).finish()).status).toBe(302);
  await running.db.run('UPDATE users SET last_printer_id = 1 WHERE id = 2');
  expect(await membership()).toEqual([owner, { user_id: 2, role: 'member', printer_id: 1 }]);
  expect((await running.send('DELETE', `${root}/people/2`)).status).toBe(204);
  expect(await membership()).toEqual([owner]);
});

it('lets only one verified newcomer in; removal revokes every login and keeps History', async () => {
  const { id, code } = await create();
  const a = await start(code, STRANGER);
  const b = await start(code, SECOND);
  const results = await Promise.all([a.finish(), b.finish()]);
  expect(results.map(({ status }) => status).sort()).toEqual([302, 403]);
  expect(await results.find((r) => r.status === 403)!.text()).toContain('already been used');
  const winner = results[0]!.status === 302 ? a : b;
  const other = results[0]!.status === 302 ? SECOND : STRANGER;
  const [admin, member] = (await people()).people;
  expect(admin?.admin).toBe(true);
  expect(member?.admin).toBe(false);
  expect((await people()).invites).toEqual([]);
  expect((await cancel(id)).status).toBe(409);
  expect((await running.send('DELETE', `${root}/people/${admin!.id}`)).status).toBe(409);
  expect((await winner.call('GET', '/api/admin/invalid-codes')).status).toBe(404);
  for (const [method, path] of [
    ['GET', root], ['POST', `${root}/invites`],
    ['DELETE', `${root}/invites/${id}`], ['DELETE', `${root}/people/${admin!.id}`],
  ] as const) expect((await winner.call(method, path)).status).toBe(403);
  expect((await winner.call('POST', '/api/things', { type: 'bin', name: 'Lilac bin' })).status).toBe(201);
  expect((await winner.add(other)).status).toBe(302);
  const elsewhere = await openBrowser(running);
  expect((await elsewhere.signIn(other)).status).toBe(302);
  expect((await running.send('DELETE', `${root}/people/${member!.id}`)).status).toBe(204);
  for (const client of [winner, elsewhere]) expect((await client.visit('/api/session')).status).toBe(401);
  for (const email of [STRANGER, SECOND]) expect((await elsewhere.signIn(email)).status).toBe(403);
  expect((await people()).people).toEqual([admin]);
  expect((await running.get<HistoryEvent[]>('/api/history'))[0]?.actor).toBe(member!.name);
});

it('rejects replay, another browser, a forged cookie, a cross-site form and unverified email', async () => {
  const { code } = await create();
  expect((await site.request('/auth/invite', { method: 'POST', headers: { origin: 'https://other.example' },
    body: new URLSearchParams({ code, join: '1' }) })).status).toBe(403);
  const visitor = await start(code, STRANGER);
  expect((await site.request(visitor.callback)).status).toBe(400);
  const [key, cookie] = [...visitor.cookies][0]!;
  visitor.cookies.set(key, `X${cookie}`);
  expect((await visitor.finish()).status).toBe(400);
  const next = await start(code, STRANGER);
  next.tampering.claims = { email_verified: false };
  expect((await next.finish()).status).toBe(403);
  expect((await next.finish()).status).toBe(400);
  expect((await people()).invites).toHaveLength(1);
});

it('does not consume a link for a current account or attach it to another sign-in', async () => {
  const { code } = await create();
  expect((await running.request('/auth/invite')).headers.get('location')).toBe('/#');
  const user = await start(code, EMAIL);
  expect((await user.signIn(STRANGER)).status).toBe(403);
  expect((await user.finish()).status).toBe(302);
  expect((await people()).invites).toHaveLength(1);
});

it('requires the same invite number and code when sign-in finishes', async () => {
  const { id, code } = await create();
  const visitor = await start(code, STRANGER);
  await running.db.run('UPDATE invites SET code_hash = ? WHERE id = ?', hash('replacement'), id);
  expect((await visitor.finish()).status).toBe(403);
  expect((await people()).people).toHaveLength(1);
  expect((await people()).invites).toMatchObject([{ id }]);
});

it.each(['before', 'during'])('knows a code by its keyed hash too, stored %s the trip to the sign-in service', async (when) => {
  const invite = await create();
  const [keyed] = proofOf(invite).hashes;
  expect(keyed).toMatch(/^v1:[0-9a-f]{64}$/);
  const store = () => running.db.run('UPDATE invites SET code_hash = ? WHERE id = ?', keyed, invite.id);
  if (when === 'before') {
    await store();
    expect(await (await attempt(invite.code)).text()).toContain('demo invited you');
  }
  const guest = await start(invite.code, STRANGER);
  await store();
  expect((await guest.finish()).status).toBe(302);
  expect((await people()).people).toHaveLength(2);
  for (let tries = 0; tries < 7; tries++) await attempt(invite.code, '192.0.2.9');
  await attempt('nQt4kq7rx', '192.0.2.8');
  await expect.poll(async () => (await entries()).codes).toMatchObject([{ code: 'nQt4kq7rx', attempts: 1 }]);
});

it('keys the hashes of invites that an earlier version stored, whose codes keep working', async () => {
  const joins = { code: 'SNSNPGVYU', home: 1, sealed: 'Ew1SG_9OcnJJtb_aGM9_Wr8CFr2ZG2ZKmwYtVtEllgtAlFan3w' };
  const starts = { code: 'DK9VZ5EFB', home: null, sealed: '0aA9qepOX4R37G5BxFzkqpde_03F6HtWm6ay71jYzRUdk-kmTg' };
  const older = { code: 'QT4KQ7RXN', home: 1, sealed: null };
  const stored = SERVER ? [joins, starts, older] : [joins, older];
  const now = Date.now();
  for (const { code, home, sealed } of stored) {
    await running.db.run(
      'INSERT INTO invites (code_hash, created_by, expires_at, household_id, created_at, sealed_code) VALUES (?, 1, ?, ?, ?, ?)',
      hash(code.toLowerCase()), now + 86400000, home, now, sealed,
    );
  }
  const guest = await start(joins.code, STRANGER);
  const rows = () => running.db.all<{ code_hash: string }>('SELECT * FROM invites ORDER BY id');
  await running.db.transaction((tx) => keyInvites(tx, MAIN.clientSecret));
  const keyed = await rows();
  expect(keyed.map(({ code_hash }) => code_hash)).toEqual(stored.map(({ code }) => proofOf({ id: 0, code }).hashes[0]));
  await running.db.transaction((tx) => keyInvites(tx, MAIN.clientSecret));
  expect(await rows()).toEqual(keyed);

  const link = (code: string) => `${SETTINGS.publicUrl}/auth/invite#${code.toLowerCase()}`;
  expect(await running.get(`${root}/invites`)).toMatchObject({ rows: [{ code: null, status: 'open' }, { code: joins.code, link: link(joins.code), status: 'open' }] });
  for (const { code } of [joins, older]) expect(await (await attempt(code)).text()).toContain('demo invited you');
  if (SERVER) {
    expect(await running.get('/api/admin/invites')).toMatchObject({ invites: [{ code: starts.code, link: link(starts.code), status: 'open' }] });
    expect(await (await attempt(starts.code)).text()).toContain('Invites for new households are off.');
  }
  expect((await guest.finish()).status).toBe(302);
  expect((await people()).people).toHaveLength(2);
});

it('disconnects an invited printing computer on removal without waiting for its next status', async () => {
  const member = await start((await create()).code, STRANGER);
  expect((await member.finish()).status).toBe(302);
  const guest = (await people()).people.find((user) => !user.admin)!;
  const login = await running.db.first<{ id: number }>('SELECT id FROM logins WHERE user_id = ?', guest.id);
  const pod = await startPod(running);
  try {
    const laptop = await connectComputer({ ...running, loginId: login!.id }, pod);
    await expect.poll(() => running.db.first('SELECT id FROM print_computers')).toBeDefined();
    expect((await running.send('DELETE', `${root}/people/${guest.id}`)).status).toBe(204);
    expect(await laptop.closed).toBe(SIGNED_OUT);
    expect(laptop.jobs()).toEqual([]);
  } finally {
    await pod.stop();
  }
});

it.each(['expired', 'canceled'])('explains a link that was %s during the trip to Google', async (reason) => {
  const { id, code } = await create();
  const user = await start(code, STRANGER);
  if (reason === 'expired') await running.db.run('UPDATE invites SET expires_at = 0 WHERE id = ?', id);
  else expect((await cancel(id)).status).toBe(204);
  for (const response of [await attempt(code), await user.finish()]) {
    const text = await response.text();
    expect(text).toContain(reason);
    expect(text).toContain('ask for a new invite');
    expect(text).toContain('data-temper="sad"');
  }
  expect((await people()).people).toHaveLength(1);
});

it('counts simultaneous misses, groups IPv6 by /64, ignores forged forwarding chains and resets at the first miss plus one hour', async () => {
  const { code } = await create();
  const first = '2001:db8::1';
  const same = '2001:0db8:0:0:a:b:c:d';
  const clock = vi.spyOn(Date, 'now');
  const now = Date.now();
  clock.mockReturnValue(now);
  await attempt('GueSs', first);
  clock.mockReturnValue(now + 3000);
  expect((await attempt(code, first)).status).toBe(200);
  await Promise.all(Array.from({ length: 5 }, () => attempt('guess', same)));
  const refused = await (await attempt(code, same)).text();
  expect(refused).toContain('Too many tries');
  expect(await (await attempt('GUESS', first)).text()).toBe(refused);
  await attempt('!äpp-!le123456789', first);
  await attempt('!@#', first);
  expect((await attempt(code, '2001:db8:0:1::1')).status).toBe(200);
  expect((await site.request('/', { headers: PAGE })).status).toBe(200);
  clock.mockReturnValue(now + 3600000);
  expect((await attempt(code, same)).status).toBe(200);
  await expect.poll(async () => (await entries()).codes).toMatchObject([
    { code: 'pple12345', attempts: 1, overLimit: 1 },
    { code: 'GueSs', attempts: 7, overLimit: 1, firstAt: now, lastAt: now + 3000 },
  ]);
  expect(await running.metrics()).not.toContain('GueSs');
  expect(await running.get('/api/history')).toEqual([]);
});

it('counts repeats after the first 100 new codes from an address in the hour', async () => {
  const record = inviteAttempts(running.db, lookupKey);
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const first = '192.0.2.1';
  const second = '192.0.2.2';
  for (let i = 1; i <= 101; i++) await record(first, `Try${i}`);
  await record(first, 'TRY100');
  await record(second, 'Elsewhere');
  await record(first, 'elsewhere');
  const count = () => running.db.first('SELECT count(*) AS total FROM invalid_invite_codes');
  await expect.poll(async () => (await entries()).codes.find((c) => c.code === 'Elsewhere')).toMatchObject({
    attempts: 2, overLimit: 1,
  });
  expect(await count()).toEqual({ total: 101 });
  expect(await running.db.first("SELECT attempts, over_limit FROM invalid_invite_codes WHERE code = 'Try100'"))
    .toMatchObject({ attempts: 2, over_limit: 2 });
  expect(await running.db.first("SELECT id FROM invalid_invite_codes WHERE code = 'Try101'")).toBeUndefined();
  clock.mockReturnValue(now + 3_600_000);
  await record(first, 'Try101');
  await expect.poll(count).toEqual({ total: 102 });
});

it('keeps the reserved row and recently seen codes when reusing the oldest slots', async () => {
  vi.spyOn(inviteCodes, 'checkEasterEgg').mockImplementation((code) => code.toLowerCase() === 'reserved');
  await running.db.run(`INSERT INTO invalid_invite_codes (id, code, first_at, last_at) VALUES
    (1, 'Reserved', 1, 1), (2, 'Older', 2, 2), (3, 'Old', 3, 3), (4, 'Seen', 1, 4), (1000000, 'Newest', 5, 5)`);
  await attempt('OLDER');
  await attempt('first');
  await attempt('second');
  await expect.poll(async () => (await entries()).codes.some((c) => c.code === 'second')).toBe(true);
  const rows = await running.db.all('SELECT code, attempts FROM invalid_invite_codes ORDER BY id');
  expect(rows).toEqual([
    { code: 'Reserved', attempts: 1 }, { code: 'Older', attempts: 2 }, { code: 'first', attempts: 1 },
    { code: 'second', attempts: 1 }, { code: 'Newest', attempts: 1 },
  ]);
});

it('reuses only the last slot when full and paginates tied timestamps without a count', async () => {
  for (let id = 1; id <= 26; id++) {
    await running.db.run('INSERT INTO invalid_invite_codes (id, code, first_at, last_at) VALUES (?, ?, 1, 1)', id, `Try${id}`);
  }
  await running.db.run("INSERT INTO invalid_invite_codes (id, code, first_at, last_at) VALUES (1000000, 'last', 0, 0)");
  await attempt('TRY1');
  await attempt('new');
  await attempt('NEW');
  await expect.poll(async () => (await entries()).codes.find((c) => c.code === 'new')?.attempts).toBe(2);
  const page = await entries();
  expect(page.codes).toHaveLength(25);
  const next = await running.get<InvalidCodes>(`/api/admin/invalid-codes?before=${page.next}`);
  const all = [...page.codes, ...next.codes];
  expect(new Set(all.map((entry) => entry.id)).size).toBe(27);
  expect(all.find((entry) => entry.id === 1)).toMatchObject({ code: 'Try1', attempts: 2 });
  expect(all.find((entry) => entry.id === 1000000)?.code).toBe('new');
});

it('refuses immediately even if saving fails', async () => {
  vi.spyOn(running.db, 'transaction').mockRejectedValue(new Error('unavailable'));
  expect(await (await attempt('wrong')).text()).toContain('That code didn’t work');
  await expect.poll(() => vi.mocked(running.db.transaction).mock.calls.length).toBe(1);
});

it('counts direct posts too, without trusting forwarding headers on an unproxied server', async () => {
  const direct = running.open();
  for (let i = 0; i < 7; i++) {
    const response = await direct.request('/auth/invite', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': `192.0.2.${i}` },
      body: JSON.stringify({ code: 'ab-⌂c Def3456' }),
    });
    expect(response.status).toBe(403);
    expect((await response.text()).includes('Too many tries')).toBe(i === 6);
  }
  await expect.poll(async () => (await entries()).codes).toMatchObject([{ code: 'abcDef345', attempts: 7, overLimit: 1 }]);
});
