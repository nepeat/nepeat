import { afterEach, beforeEach, expect, it } from 'vitest';
import { inHousehold, startHousehold } from '../src/server/households.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { approveEmail, recognizeLogin } from '../src/server/users.js';
import { identityOf, MAIN, SERVER, startApp, type TestApp } from './helpers.js';

let app: TestApp;
beforeEach(async () => { app = await startApp(); });
afterEach(async () => { await app.close(); });

it.skipIf(!SERVER).each(['leaves', 'is removed'] as const)(
  'revokes a station when its owner %s without deleting the household printer', async (departure) => {
  const household = await startHousehold(app.db, 'Invented Home', 1);
  await app.db.run("INSERT INTO users (name, created_at) VALUES ('Other Owner', ?) ", Date.now());
  const second = await app.db.first<{ id: number }>("SELECT id FROM users WHERE name = 'Other Owner'");
  await app.db.run("INSERT INTO members (household_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)", household, second!.id, Date.now());
  const request = (path: string, input: object) => app.request(path, {
    method: 'POST', headers: { 'x-binventory-household': String(household), 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const station = await request('/api/print/daemons', { name: 'Invented station' });
  expect(station.status).toBe(200);
  const { id, key } = await station.json() as { id: number; key: string };
  expect(await app.db.first('SELECT created_by FROM print_daemons WHERE id = ?', id)).toEqual({ created_by: 1 });
  const printer = await request('/api/print/printers', {
    name: 'Invented printer', kind: 'zebra', connection: 'network', daemonId: id,
    address: '192.0.2.55', dpi: 203, serialNumber: 'TESTZEBRA001',
  });
  expect(printer.status).toBe(200);
  const poll = () => app.open().request('/api/daemon/poll', {
    method: 'POST', headers: { authorization: `Bearer ${key}`, 'x-requested-with': 'XMLHttpRequest' }, body: '{}',
  });
  expect(await (await poll()).json()).toMatchObject([{ address: '192.0.2.55' }]);
  if (departure === 'leaves') {
    expect((await request('/api/household', { action: 'leave' })).status).toBe(204);
  } else {
    const email = 'other-owner@example.com';
    await approveEmail(app.db, 'Other Owner', email, MAIN.key);
    const login = await recognizeLogin(app.db, MAIN.key, identityOf(email));
    const token = await createSession(app.db, login!);
    expect((await app.open().request('/api/household/people/1', {
      method: 'DELETE', headers: {
        cookie: sessionCookie(token), 'x-binventory-household': String(household), 'x-requested-with': 'XMLHttpRequest',
      },
    })).status).toBe(204);
  }
  expect((await poll()).status).toBe(401);
  expect(await app.db.first('SELECT key_hash, public_key FROM print_daemons WHERE id = ?', id))
    .toEqual({ key_hash: null, public_key: null });
  expect(await inHousehold(household, () => app.db.first('SELECT address FROM printers WHERE daemon_id = ?', id)))
    .toEqual({ address: '192.0.2.55' });
});
