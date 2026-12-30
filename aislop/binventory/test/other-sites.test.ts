import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { openBrowser, PAGE } from './browser.js';
import { EMAIL, startApp, type TestApp } from './helpers.js';
import { JPEG } from './photos.js';

type Headers = Record<string, string>;
const from = (site: string, mode: string, dest: string): Headers => ({ 'sec-fetch-site': site, 'sec-fetch-mode': mode, 'sec-fetch-dest': dest });
const ELSEWHERE = ['same-site', 'cross-site'];

let app: TestApp;
let cookie: string;
let code: string;
let photo: string;
const get = (path: string, headers: Headers = {}, method = 'GET') => app.open().request(path, { method, headers: { cookie, ...headers } });

beforeEach(async () => {
  app = await startApp();
  cookie = sessionCookie(await createSession(app.db, app.loginId));
  ({ code } = await app.add({ name: 'Spare server', factoryLogin: { username: 'SampleUser' } }));
  const saved = await app.upload(code, 'image/jpeg', new Uint8Array(JPEG));
  photo = `/files/${((await saved.json()) as { id: string }).id}`;
});
afterEach(() => app.close());

it.each(ELSEWHERE)('refuses what a %s page reads, shows or frames', async (site) => {
  const ways = [
    from(site, 'no-cors', 'image'), from(site, 'no-cors', 'script'), from(site, 'no-cors', 'empty'), from(site, 'cors', 'empty'),
    from(site, 'navigate', 'iframe'), from(site, 'navigate', 'object'), from(site, 'navigate', 'empty'), { 'sec-fetch-site': site },
  ];
  for (const path of [photo, '/api/session', `/api/things/${code}`, '/api/nothing', '/assets/app.js', `/${code}`, '/']) {
    for (const way of ways) {
      for (const method of ['GET', 'HEAD']) expect((await get(path, { ...PAGE, ...way }, method)).status, `${method} ${path} ${JSON.stringify(way)}`).toBe(403);
    }
  }
});

it('leaves no trace of a refused read', async () => {
  await app.db.run('UPDATE logins SET last_used_at = 1');
  expect((await get('/api/session', from('same-site', 'no-cors', 'image'))).status).toBe(403);
  expect(await app.db.first('SELECT last_used_at AS used FROM logins WHERE id = ?', app.loginId)).toEqual({ used: 1 });
});

it('does not log a factory login that another site asks for, not even by leading somebody there', async ({ onTestFinished }) => {
  const log = vi.spyOn(console, 'info').mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  const path = `/api/things/${code}/factory-login`;
  for (const site of ELSEWHERE) {
    for (const way of [from(site, 'no-cors', 'image'), from(site, 'cors', 'empty'), from(site, 'navigate', 'iframe'), from(site, 'navigate', 'document')]) {
      expect((await get(path, way)).status).toBe(403);
    }
    expect((await get(path, { ...from(site, 'cors', 'empty'), 'x-requested-with': 'XMLHttpRequest' })).status).toBe(403);
  }
  expect(log).not.toHaveBeenCalled();
  expect((await get(path, { ...from('same-origin', 'cors', 'empty'), 'x-requested-with': 'XMLHttpRequest' })).status).toBe(200);
  expect(log).toHaveBeenCalledOnce();
});

it('opens links, scanned codes and the installed app', async () => {
  for (const site of [...ELSEWHERE, 'none', 'same-origin']) {
    for (const path of ['/', `/${code}`, photo]) expect((await get(path, { ...PAGE, ...from(site, 'navigate', 'document') })).status, `${site} ${path}`).toBe(200);
  }
});

it('serves the app itself, and clients that do not say where they come from', async () => {
  for (const headers of [
    {}, from('same-origin', 'no-cors', 'image'), from('same-origin', 'cors', 'empty'), from('same-origin', 'cors', 'script'),
    from('same-origin', 'navigate', 'empty'), from('none', 'no-cors', 'empty'),
  ]) {
    for (const path of [photo, '/api/session', '/index.html']) expect((await get(path, headers)).status, `${path} ${JSON.stringify(headers)}`).toBe(200);
  }
});

it('comes back from the sign-in service, which is another site', async () => {
  const { visit, begin, approve } = await openBrowser(app);
  const led = { ...PAGE, ...from('cross-site', 'navigate', 'document') };
  const asked = await visit(`/${code}`, led);
  const landed = await visit(await approve(await begin(asked.headers.get('location')!), EMAIL), led);
  expect(landed.headers.get('location')).toBe(`/${code}`);
  expect((await visit(`/${code}`, led)).status).toBe(200);
});

it('leaves the assistants, the stations and the public files to their own checks', async () => {
  const web = from('cross-site', 'cors', 'empty');
  const { key } = await (await app.send('POST', '/api/print/daemons', { name: 'Desk' })).json() as { key: string };
  const poll = await app.open().request('/api/daemon/poll', {
    method: 'POST', headers: { ...web, authorization: `Bearer ${key}`, 'x-requested-with': 'XMLHttpRequest' }, body: '{}',
  });
  expect(poll.status).toBe(200);
  expect((await get('/mcp', web)).status).toBe(401);
  for (const path of ['/.well-known/oauth-authorization-server', '/healthz', '/about']) {
    expect((await get(path, web)).status, path).toBe(200);
  }
});
