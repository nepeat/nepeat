import { randomBytes } from 'node:crypto';
import { beforeEach, expect, it } from 'vitest';
import { passwordEnvelope } from '../src/daemon/zebra-profiles.js';
import { hash } from '../src/server/sessions.js';
import type { ZebraFleet, ZebraStatus, ZebraTask } from '../src/shared/zebra.js';
import { startApp, type TestApp } from './helpers.js';

let app: TestApp;
const path = '/api/print/zebra';
const hello = { publicKey: passwordEnvelope().publicKey, profiles: ['Studio'] };
const result: ZebraStatus = {
  serial: 'DEMO01', model: 'ZQ610', firmware: 'V85.20.20Z', linkOs: '6.1', address: '192.0.2.15',
  battery: 78, signal: null, paper: 'loaded', network: 'ethernet', managed: false, restorePassword: false,
  profile: null, waitingSince: null, drift: [],
};
const inspect = { daemonId: 1, request: { action: 'inspect', address: result.address }, sealed: null };
const keys = [1, 2].map(() => `bpd_${randomBytes(32).toString('base64url')}`);
const post = (n: number, route: string, body: unknown) =>
  app.request(`/api/daemon/zebra/${route}`, {
    method: 'POST', body: JSON.stringify(body),
    headers: { authorization: `Bearer ${keys[n - 1]}`, 'content-type': 'application/json' },
  });
const poll = async (id: number) => (await (await post(id, 'poll', hello)).json() as { task: ZebraTask | null }).task;

beforeEach(async () => {
  app = await startApp();
  for (const [index, key] of keys.entries()) {
    await app.db.run('INSERT INTO print_daemons (name, key_hash) VALUES (?, ?)', `Shop ${index}`, hash(key));
    expect((await post(index + 1, 'poll', hello)).status).toBe(200);
  }
  return app.close;
});

it('routes one check to one host, follows the same serial and never saves the handoff in the queue or History', async () => {
  const request = app.send('POST', path, inspect);
  let task: ZebraTask | null;
  await expect.poll(async () => (task = await poll(1))).not.toBeNull();
  expect(await poll(1)).toBeNull();
  expect(await poll(2)).toBeNull();
  const report = { id: task!.id, result: { status: result } };
  expect((await post(2, 'result', report)).status).toBe(409);
  expect((await post(1, 'result', report)).status).toBe(200);
  expect((await request).status).toBe(200);
  expect((await post(1, 'result', report)).status).toBe(409);
  const changed = { ...result, address: '192.0.2.79', network: 'wifi' };
  expect((await post(2, 'result', { id: null, result: { status: changed } })).status).toBe(409);
  expect((await post(1, 'result', { id: null, result: { status: changed } })).status).toBe(200);
  const fleet = await app.get<ZebraFleet>(path);
  expect(fleet.printers).toHaveLength(1);
  expect(fleet.printers[0]).toMatchObject({ id: 2, address: changed.address, serial: result.serial });
  expect(await app.db.all('SELECT id FROM print_jobs')).toEqual([]);
  expect(await app.get('/api/history')).toEqual([]);
});

it('names the printer that still has the address of the next one, and lets two known ones trade theirs', async () => {
  const check = async (status: ZebraStatus) => {
    const request = app.send('POST', path, { ...inspect, request: { action: 'inspect', address: status.address } });
    let task: ZebraTask | null;
    await expect.poll(async () => (task = await poll(1))).not.toBeNull();
    expect(await (await post(1, 'result', { id: task!.id, result: { status } })).text()).not.toContain('ZQ-DEMO01');
    return request;
  };
  const addresses = async () => (await app.get<ZebraFleet>(path)).printers.map(({ serial, address }) => [serial, address]);
  const next = { ...result, serial: 'DEMO02' };
  expect((await check(result)).status).toBe(200);
  const refused = await check(next);
  expect(refused.status).toBe(409);
  expect((await refused.json() as { error: string }).error).toContain('192.0.2.15 is still listed for ZQ-DEMO01');
  expect((await check({ ...next, address: '192.0.2.16' })).status).toBe(200);
  expect((await post(1, 'result', { id: null, result: { status: next } })).status).toBe(200);
  expect(await addresses()).toEqual([['DEMO01', '192.0.2.16'], ['DEMO02', '192.0.2.15']]);
});

it('never trusts unsolicited enrollments, raw settings, plain passwords or replies from revoked daemons', async () => {
  expect((await app.send('POST', '/api/daemon/zebra/poll', hello)).status).toBe(401);
  expect((await app.send('POST', path, { ...inspect, password: 'test only' })).status).toBe(400);
  expect((await app.send('POST', path, { ...inspect, request: { ...inspect.request, raw: 'text' } })).status).toBe(400);
  expect((await post(1, 'result', { id: null, result: { status: result } })).status).toBe(409);
  expect((await post(1, 'result', { id: null, result: { status: { ...result, ssid: 'local' } } })).status).toBe(400);
  await app.send('DELETE', '/api/print/daemons/1');
  expect((await post(1, 'poll', hello)).status).toBe(401);
  expect((await app.send('POST', path, inspect)).status).toBe(409);
  expect((await app.get<ZebraFleet>(path)).printers).toEqual([]);
});

it('does not disclose printer or profile information or run actions for invited accounts', async () => {
  await app.db.run("INSERT INTO users (name, created_at) VALUES ('Household owner', 0)");
  await app.db.run("INSERT INTO invites (code_hash, created_by, expires_at, accepted_by) VALUES ('test', 2, 0, 1)");
  expect((await app.request(path)).status).toBe(403);
  expect((await app.send('POST', path, inspect)).status).toBe(403);
  expect(await poll(1)).toBeNull();
});
