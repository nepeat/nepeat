import { afterEach, beforeEach, expect, it } from 'vitest';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { begin } from './assistant-login.js';
import { SETTINGS, startApp, type TestApp } from './helpers.js';
import { startPod, type Pod } from './printing.js';

let app: TestApp;
let pod: Pod;
let path: string;
const login = async () => sessionCookie(await createSession(app.db, app.loginId));
const visit = (cookie: string, headers: Record<string, string> = {}, method = 'GET') =>
  app.open().request(path, { method, headers: { cookie, ...headers } });

beforeEach(async () => {
  app = await startApp();
  pod = await startPod(app);
  const { query } = await begin(pod.address, undefined, undefined, `${SETTINGS.publicUrl}/mcp`);
  path = `/oauth/authorize?${query}`;
});
afterEach(async () => {
  await pod.stop();
  await app.close();
});

it('leaves room for another session and keeps an overall limit', async () => {
  const first = await login();
  const second = await login();
  for (let i = 0; i < 20; i++) expect((await visit(first)).status).toBe(302);
  expect((await visit(first)).status).toBe(429);
  expect((await visit(second)).status).toBe(302);
  await app.db.run(
    `INSERT INTO assistant_authorizations (digest, session_hash, client_id, resource, redirect_uri, challenge, expires_at, household_id)
     WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 379)
     SELECT 'open-' || n, session_hash, client_id, resource, redirect_uri, challenge, expires_at, household_id
     FROM numbers CROSS JOIN (SELECT * FROM assistant_authorizations ORDER BY digest LIMIT 1) AS sample`,
  );
  const fresh = await login();
  expect((await visit(fresh)).status).toBe(429);
  await app.db.run("UPDATE assistant_authorizations SET expires_at = 1 WHERE digest = 'open-1'");
  expect((await visit(fresh)).status).toBe(302);
});

it.each(['cross-site', 'same-site'])('waits for a person before keeping an automatic %s visit', async (site) => {
  const cookie = await login();
  const headers = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': site };
  const response = await visit(cookie, headers);
  expect(response.status).toBe(200);
  expect(await response.text()).toContain(`href="${path.replaceAll('&', '&amp;')}"`);
  expect((await visit(cookie, {}, 'HEAD')).status).toBe(204);
  expect((await visit(cookie, { 'sec-purpose': 'prefetch' })).status).toBe(204);
  expect(await app.db.first('SELECT COUNT(*) AS total FROM assistant_authorizations')).toEqual({ total: 0 });
  expect((await visit(cookie, { ...headers, 'sec-fetch-site': 'same-origin' })).status).toBe(302);
  expect((await visit(cookie, { ...headers, 'sec-fetch-user': '?1' })).status).toBe(302);
});
