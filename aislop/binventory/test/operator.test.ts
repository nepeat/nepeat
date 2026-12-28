import { afterEach, beforeEach, expect, it } from 'vitest';
import type { AdminLand } from '../src/shared/operator.js';
import type { NewInvite } from '../src/shared/types.js';
import { inHousehold } from '../src/server/households.js';
import { openBrowser, SECOND, STRANGER } from './browser.js';
import { SERVER, startApp, type TestApp } from './helpers.js';

const root = '/api/admin-land';
let app: TestApp;
beforeEach(async () => { app = await startApp(); });
afterEach(async () => { await app.close(); });

it('keeps creation off by default and restricts account changes to premium', async () => {
  const land = await app.get<AdminLand>(root);
  expect(land.enabled).toBe(false);
  expect(land.people).toEqual([{ id: 1, name: 'demo', premium: true }]);
  expect((await app.send('POST', root + '/invites')).status).toBe(403);
  expect(await app.db.first('SELECT 1 FROM invites')).toBeUndefined();
  expect((await app.send('PUT', root + '/people/1', { premium: false, operator: true })).status).toBe(400);
  expect((await app.send('PUT', root + '/people/1', { premium: false })).status).toBe(204);
  expect((await app.get<AdminLand>(root)).people[0]?.premium).toBe(false);
  expect((await app.request('/api/household/invalid-codes')).status).toBe(404);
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
  expect(await app.db.all('SELECT household_id, role FROM members ORDER BY user_id')).toEqual([
    { household_id: 1, role: 'owner' }, { household_id: 2, role: 'owner' },
  ]);
  expect(await inHousehold(2, () => app.db.first('SELECT 1 FROM things'))).toBeUndefined();
  const other = await issue();
  expect((await app.send('DELETE', root + '/invites/' + other.id)).status).toBe(204);
  expect((await enabled.request('/auth/invite', { method: 'POST', body: new URLSearchParams({ code: other.code }) })).status).toBe(403);
});
