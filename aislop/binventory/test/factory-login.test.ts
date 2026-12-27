import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { startApp, type TestApp } from './helpers.js';

const login = { username: 'SampleUser', password: '  Sample-Case!9  ', hostname: 'ILO-Example42' };
let app: TestApp;

beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

it('logs the short code and reader only when a factory login is opened', async ({ onTestFinished }) => {
  const log = vi.spyOn(console, 'info').mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  const { id, code } = await app.add({ name: 'Spare server', factoryLogin: login });
  const empty = await app.add({ name: 'Lamp' });
  expect((await app.request(`/api/things/${empty.id}/factory-login`)).status).toBe(404);
  expect((await app.request(`/api/things/${id}/factory-login`)).status).toBe(200);
  expect(log.mock.calls).toEqual([[`security event=factory-login-opened person=1 thing=${code}`]]);
});

it('returns the login only on an explicit, signed-in request and finds only the host name', async () => {
  const { code, id } = await app.add({ name: 'Test server', factoryLogin: login });
  const path = `/api/things/${code}/factory-login`;
  expect((await app.open().request(path)).status).toBe(401);
  const cookie = sessionCookie(await createSession(app.db, app.loginId));
  expect((await app.open().request(path, { headers: { cookie } })).status).toBe(403);
  const response = await app.request(path);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual(login);
  expect(await app.get(`/api/things/${id}/factory-login`)).toEqual(login);
  const detail = await app.detail(code);
  expect(detail.hasFactoryLogin).toBe(true);
  const matches = await app.search('server ilo-exam');
  expect(matches.map((item) => item.id)).toEqual([id]);
  for (const value of [login.username, login.password]) {
    expect(await app.search(value)).toEqual([]);
    expect(await app.scan(value)).toEqual([]);
  }
  const surfaces = [
    detail, matches, await app.get('/api/things?list=unplaced'), await app.get('/api/history'),
    await app.get('/api/overview'), await app.metrics(), await app.db.all('SELECT * FROM events'),
  ];
  for (const value of Object.values(login)) expect(JSON.stringify(surfaces)).not.toContain(value.trim());
});

it('does not echo, log in History or save a factory password in a retry record', async () => {
  const options = {
    method: 'POST',
    headers: { 'idempotency-key': crypto.randomUUID(), 'content-type': 'application/json' },
    body: JSON.stringify({ factoryLogin: { password: login.password } }),
  };
  const first = await app.request('/api/things', options);
  expect(first.status).toBe(201);
  const body = await first.text();
  expect(body).not.toContain(login.password);
  expect(await (await app.request('/api/things', options)).text()).toBe(body);
  expect(JSON.stringify(await app.db.all('SELECT * FROM saved_requests'))).not.toContain(login.password);
  const { code } = JSON.parse(body);
  const updated = await app.send('PATCH', `/api/things/${code}`, { factoryLogin: login });
  expect(updated.status).toBe(200);
  expect(await updated.text()).not.toContain(login.password);
  expect(JSON.stringify(await app.get('/api/history'))).not.toContain(login.password);
});

it('keeps omitted fields, rejects stale changes and lets the last field be cleared', async () => {
  const { code } = await app.add({ factoryLogin: { username: login.username } });
  const path = `/api/things/${code}`;
  const saved = await app.detail(code);
  const edit = (body: object) => app.send('PATCH', path, body);
  expect((await edit({ version: saved.version, factoryLogin: { password: login.password } })).status).toBe(200);
  expect((await edit({ version: saved.version, factoryLogin: null })).status).toBe(409);
  expect((await app.send('DELETE', `${path}?version=${saved.deleteVersion}`)).status).toBe(409);
  expect((await edit({ description: 'Test' })).status).toBe(200);
  expect(await app.get(`${path}/factory-login`)).toEqual({ ...login, hostname: '' });
  expect((await edit({ factoryLogin: { username: '', password: '' } })).status).toBe(200);
  expect((await app.detail(code)).hasFactoryLogin).toBe(false);
  expect((await app.request(`${path}/factory-login`)).status).toBe(404);
});

it('keeps logins on assets only and removes them on deletion', async () => {
  expect((await app.send('POST', '/api/things', { type: 'bin', factoryLogin: login })).status).toBe(400);
  const { code } = await app.add({ factoryLogin: { hostname: login.hostname } });
  const path = `/api/things/${code}`;
  expect((await app.send('PATCH', path, { type: 'consumable' })).status).toBe(409);
  expect((await app.send('PATCH', path, { factoryLogin: null })).status).toBe(200);
  expect((await app.detail(code)).hasFactoryLogin).toBe(false);
  expect((await app.send('PATCH', path, { factoryLogin: login })).status).toBe(200);
  expect((await app.send('DELETE', path)).status).toBe(204);
  expect((await app.request(`${path}/factory-login`)).status).toBe(404);
  expect(await app.db.all('SELECT thing_id FROM factory_logins')).toEqual([]);
  // The version before the logins can leave one behind when it makes an asset a consumable.
  const { id } = await app.add({ factoryLogin: login });
  await app.db.run("UPDATE things SET type = 'consumable', level = 'plenty' WHERE id = ?", id);
  expect(await app.search(login.hostname)).toEqual([]);
  expect((await app.request(`/api/things/${id}/factory-login`)).status).toBe(404);
});
