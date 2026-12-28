import { afterEach, beforeEach, expect, it } from 'vitest';
import type { AdminLand, ManagedPerson, StartInvites } from '../src/shared/operator.js';
import type { NewInvite } from '../src/shared/types.js';
import { inHousehold } from '../src/server/households.js';
import { openBrowser, SECOND, STRANGER } from './browser.js';
import { newLogin } from './crossing-data.js';
import { SERVER, startApp, type TestApp } from './helpers.js';

const root = '/api/admin-land';
let app: TestApp;
beforeEach(async () => { app = await startApp(); });
afterEach(async () => { await app.close(); });

it('keeps creation off by default and restricts the premium switch to a household', async () => {
  const land = await app.get<AdminLand>(root);
  expect(await app.get<StartInvites>(root + '/invites')).toEqual({ enabled: false, invites: [] });
  expect(land).toMatchObject({ people: 1, sharedDollars: 0, sharedLimit: 10, readingLimit: 500, recentMistypes: 0 });
  expect(land.households).toMatchObject([{ id: 1, premium: true, storageLimit: null }]);
  expect((await app.send('POST', root + '/invites')).status).toBe(403);
  expect(await app.db.first('SELECT 1 FROM invites')).toBeUndefined();
  const path = root + '/homes/1/premium';
  expect((await app.send('PUT', path, { premium: false, operator: true })).status).toBe(400);
  expect((await app.send('PUT', path, { premium: 1 })).status).toBe(400);
  expect((await app.send('PUT', root + '/homes/2/premium', { premium: true })).status).toBe(404);
  expect((await app.send('PUT', root + '/people/1', { premium: false })).status).toBe(404);
  for (let i = 0; i < 2; i++) expect((await app.send('PUT', path, { premium: false })).status).toBe(204);
  expect((await app.get<AdminLand>(root)).households[0]?.premium).toBe(false);
  expect((await app.request('/api/household/invalid-codes')).status).toBe(404);
});

it('lists sign-ins, last use and roles separately and keeps premium through a handover and departure', async () => {
  const { userId } = await newLogin(app, 'Kim');
  await app.db.run("INSERT INTO members (household_id, user_id, role, joined_at) VALUES (1, ?, 'member', 2)", userId);
  await app.db.run('UPDATE logins SET last_used_at = 1');
  const since = Date.now();
  await app.get('/api/session');
  const roster = () => app.get<ManagedPerson[]>(root + '/people');
  expect(await roster()).toEqual([
    { id: 1, name: 'demo', emails: ['demo@example.com'], last: expect.any(Number), homes: [{ id: 1, name: 'Home', role: 'owner' }] },
    { id: userId, name: 'Kim', emails: ['Kim@example.com'], last: 1, homes: [{ id: 1, name: 'Home', role: 'member' }] },
  ]);
  expect((await roster())[0]!.last).toBeGreaterThanOrEqual(since);
  expect((await app.send('POST', '/api/household', { action: 'handover', person: userId })).status).toBe(204);
  expect((await app.send('POST', '/api/household', { action: 'leave' })).status).toBe(204);
  expect((await roster()).map((person) => person.homes)).toEqual([[], [{ id: 1, name: 'Home', role: 'owner' }]]);
  expect((await app.get<AdminLand>(root)).households).toMatchObject([{ premium: true, owners: ['Kim'] }]);
});

it('pauses without loss, closes without extending the grace period, and restores only within 14 days', async () => {
  const action = async (action: string) => (await app.send('PUT', root + '/homes/1', { action })).status;
  const thing = await app.add({ type: 'asset', name: 'Lamp' });
  const invite = await app.send('POST', '/api/household/invites');
  expect(invite.status).toBe(201);
  expect(await action('pause')).toBe(204);
  expect((await app.request('/api/things/' + thing.id)).status).toBe(403);
  await app.db.run('UPDATE households SET closed_at = 1');
  expect(await action('resume')).toBe(204);
  expect((await app.thing(thing.id)).name).toBe('Lamp');
  expect(await action('pause')).toBe(204);
  expect(await action('close')).toBe(204);
  expect(await app.db.first('SELECT 1 FROM invites WHERE canceled_at IS NULL')).toBeUndefined();
  expect(await action('resume')).toBe(409);
  expect(await action('restore')).toBe(204);
  expect((await app.thing(thing.id)).name).toBe('Lamp');
  expect(await action('close')).toBe(204);
  await app.db.run('UPDATE households SET closed_at = ?', Date.now() - 14 * 86_400_000);
  expect(await action('close')).toBe(204);
  expect(await action('pause')).toBe(409);
  expect(await action('restore')).toBe(409);
  expect((await app.request('/api/session')).status).toBe(403);
});

it.skipIf(!SERVER)('starts exactly one household for the verified invitee, with no membership in the original home', async () => {
  const enabled = app.open({ allowNewHouseholds: true });
  const issue = async () => (await (await app.request(root + '/invites', { method: 'POST' }, enabled)).json()) as NewInvite;
  const { code, id } = await issue();
  expect(await app.db.first('SELECT household_id FROM invites WHERE id = ?', id)).toEqual({ household_id: null });
  const begin = async (email: string) => {
    const browser = await openBrowser(app, undefined, true);
    const response = await browser.call('POST', '/auth/invite');
    expect(response.status).toBe(403);
    const attempt = await enabled.request('/auth/invite', { method: 'POST', body: new URLSearchParams({ code }) });
    expect(await attempt.text()).toContain('Household name');
    const start = await browser.call('POST', '/auth/invite', { code, join: '1', name: 'Elm Street', country: 'Canada' });
    const callback = await browser.approve(new URL(start.headers.get('location')!), email);
    return () => browser.visit(callback);
  };
  const a = await begin(STRANGER);
  const b = await begin(SECOND);
  const results = await Promise.all([a(), b()]);
  expect(results.map((answer) => answer.status).sort()).toEqual([302, 403]);
  expect(await app.db.all('SELECT name, country FROM households WHERE id <> 1 ORDER BY id')).toEqual([{ name: 'Elm Street', country: 'Canada' }]);
  expect((await app.get<AdminLand>(root)).households).toMatchObject([{ premium: true }, { premium: false, storageLimit: 2_000_000_000 }]);
  expect(await app.db.all('SELECT household_id, role FROM members ORDER BY user_id')).toEqual([
    { household_id: 1, role: 'owner' }, { household_id: 2, role: 'owner' },
  ]);
  expect(await inHousehold(2, () => app.db.first('SELECT 1 FROM things'))).toBeUndefined();
  const other = await issue();
  expect((await app.send('DELETE', root + '/invites/' + other.id)).status).toBe(204);
  await app.send('POST', '/api/household/invites');
  const expired = await issue();
  await app.db.run('UPDATE invites SET expires_at = 1 WHERE id = ?', expired.id);
  const history = (await app.get<StartInvites>(root + '/invites')).invites;
  expect(history).toMatchObject([
    { id: expired.id, expiresAt: 1, canceledAt: null, usedBy: null },
    { id: other.id, canceledAt: expect.any(Number), usedBy: null },
    { id, usedBy: expect.any(String), canceledAt: null },
  ]);
  expect((await enabled.request('/auth/invite', { method: 'POST', body: new URLSearchParams({ code: other.code }) })).status).toBe(403);
});
