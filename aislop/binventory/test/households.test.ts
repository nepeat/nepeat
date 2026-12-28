import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import type { Household, NewInvite } from '../src/shared/types.js';
import { ask, newLogin } from './crossing-data.js';
import { startApp, type TestApp } from './helpers.js';

let app: TestApp;
const path = '/api/household';
beforeEach(async () => { app = await startApp(); });
afterEach(async () => app.close());

async function join(name: string) {
  const { userId, loginId } = await newLogin(app, name);
  await app.db.run("INSERT INTO members (household_id, user_id, role, joined_at) VALUES (1, ?, 'member', 2)", userId);
  const cookie = sessionCookie(await createSession(app.db, loginId));
  const site = app.open();
  const call = (input: object) => ask(site, cookie, 'POST', path, input);
  return { userId, call, read: (what = '/people') => ask(site, cookie, 'GET', path + what) };
}

const change = (input: object) => app.send('POST', path, input);

it('lets everyone see roles but keeps contact details, pending invites and changes with owners', async () => {
  const member = await join('Morgan');
  const promote = { action: 'promote', person: member.userId };
  const edit = { action: 'rename', name: '  Maple Street ', country: ' Canada ' };
  await app.send('POST', path + '/invites');
  expect(await (await member.read()).json()).toMatchObject({
    name: 'Home', role: 'member', invites: [],
    people: [{ name: 'demo', admin: true, emails: [] }, { name: 'Morgan', admin: false, emails: [] }],
  });
  for (const input of [promote, edit, { action: 'close', name: 'Home' }, { action: 'handover', person: 1 }]) {
    expect((await member.call(input)).status).toBe(403);
  }
  expect((await change({ ...edit, name: ' ' })).status).toBe(400);
  expect((await change({ action: 'leave' })).status).toBe(409);
  expect((await change(promote)).status).toBe(204);
  expect((await member.call(edit)).status).toBe(204);
  expect(await app.get<Household>(path)).toMatchObject({ name: 'Maple Street', country: 'Canada' });
  const exits = await Promise.all([change({ action: 'leave' }), member.call({ action: 'leave' })]);
  expect(exits.map(({ status }) => status).sort()).toEqual([204, 409]);
  expect(await app.db.all('SELECT role FROM members ORDER BY user_id')).toEqual([{ role: 'owner' }]);
});

it('hands over once, cancels the former owner’s invites, and lets them leave', async () => {
  const member = await join('Kim');
  const { code } = await (await app.send('POST', path + '/invites')).json() as NewInvite;
  const canceled = { rows: [{ code, status: 'canceled', createdBy: 'demo', link: null }] };
  const headers = { 'idempotency-key': randomUUID(), 'content-type': 'application/json' };
  const handover = () => app.request(path, {
    headers, method: 'POST', body: JSON.stringify({ action: 'handover', person: member.userId }),
  });
  expect((await handover()).status).toBe(204);
  expect((await handover()).status).toBe(204);
  expect((await app.send('POST', path + '/invites')).status).toBe(403);
  expect(await (await member.read()).json()).toMatchObject({ role: 'owner', invites: [] });
  expect(await app.get(path + '/invites')).toMatchObject(canceled);
  expect((await change({ action: 'leave' })).status).toBe(204);
  expect((await app.request('/api/session')).status).toBe(403);
  expect((await app.request(path + '/invites')).status).toBe(403);
  expect(await (await member.read('/invites')).json()).toMatchObject(canceled);
  expect((await member.read()).status).toBe(200);
});

it('checks the name at close, keeps the household intact for reopening and ends pending invites', async () => {
  const member = await join('Jules');
  const invite = await (await app.send('POST', path + '/invites')).json() as NewInvite;
  expect((await change({ action: 'close', name: 'home' })).status).toBe(409);
  expect((await change({ action: 'close', name: 'Home' })).status).toBe(204);
  expect((await member.read()).status).toBe(403);
  expect((await app.request('/api/overview')).status).toBe(403);
  expect(await app.db.first('SELECT canceled_at FROM invites WHERE id = ?', invite.id)).toMatchObject({ canceled_at: expect.any(Number) });
  expect((await app.send('PUT', '/api/admin-land/homes/1', { action: 'restore' })).status).toBe(204);
  expect((await member.read()).status).toBe(200);
  expect((await app.get<Household>(path)).people).toHaveLength(2);
});
