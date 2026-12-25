import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { approveEmail, createFirstUser, listUserIds, recognizeLogin, removeLogin } from '../src/server/users.js';
import type { Thing } from '../src/shared/types.js';
import { identityOf, MAIN, SERVER, startApp, type TestApp } from './helpers.js';

const SECOND = 'demo.second@example.com';

let app: TestApp;
let other: TestApp['db'];
let send: TestApp['send'];

beforeEach(async () => {
  app = await startApp();
  other = SERVER ? app.connect() : app.db;
  const pods = [app.open(), app.open({ db: other })];
  let turn = 0;
  send = (method, path, body = {}) =>
    app.request(
      path,
      { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } },
      pods[turn++ % pods.length],
    );
});
afterEach(async () => {
  if (SERVER) await other.close();
  await app.close();
});

const together = <T>(times: number, work: (index: number) => Promise<T>) =>
  Promise.all(Array.from({ length: times }, (_, index) => work(index)));
const statuses = (responses: Response[]) => responses.map((response) => response.status).sort();

describe('changes at the same moment', () => {
  it('give every new thing its own code', async () => {
    const created = await together(30, async (index) => {
      const response = await send('POST', '/api/things', { name: `Thing ${index}` });
      return ((await response.json()) as Thing).code;
    });
    expect(created.sort()).toEqual(Array.from({ length: 30 }, (_, index) => `ITM-${String(index + 1).padStart(4, '0')}`));
  });

  it('never put two bins inside each other', async () => {
    for (let round = 0; round < 10; round++) {
      const first = await app.add({ type: 'bin', name: 'First' });
      const second = await app.add({ type: 'bin', name: 'Second' });
      const moves = await together(2, (index) => {
        const [from, to] = index ? [second, first] : [first, second];
        return send('POST', `/api/things/${from.code}/move`, { to: to.code });
      });
      expect(statuses(moves)).toEqual([200, 409]);
    }
  });

  it('count every pick once and stop at zero', async () => {
    const { code } = await app.add({ type: 'consumable', name: 'Batteries', quantity: 20 });
    await together(15, () => send('POST', `/api/things/${code}/pick`, { take: 1 }));
    expect((await app.thing(code)).quantity).toBe(5);
    await together(15, () => send('POST', `/api/things/${code}/pick`, { take: 1 }));
    expect((await app.thing(code)).quantity).toBe(0);
  });

  it('leave an item in one bin when two counts find it', async () => {
    const bins = await Promise.all(['Tote', 'Drawer'].map((name) => app.add({ type: 'bin', name })));
    const drill = await app.add({ name: 'Drill' });
    const counts = await together(2, (index) =>
      send('POST', `/api/things/${bins[index]!.code}/count`, { startedAt: Date.now(), seen: [drill.code] }),
    );
    expect(statuses(counts)).toEqual([200, 200]);
    const { thing, history } = await app.detail(drill.code);
    const [last, earlier] = history.filter((event) => event.type === 'found');
    expect(last!.to!.code).toBe(thing.parent);
    expect(last!.from!.code).toBe(earlier!.to!.code);
  });

  it('accept an asset tag once', async () => {
    const added = await together(4, () => send('POST', '/api/things', { name: 'Drill', assetTag: 'A-1' }));
    expect(statuses(added)).toEqual([201, 409, 409, 409]);
  });

  it('keep the last login', async () => {
    await approveEmail(app.db, 'demo', SECOND, MAIN.key);
    const second = (await recognizeLogin(app.db, MAIN.key, identityOf(SECOND)))!;
    const removals = await Promise.allSettled([
      removeLogin(app.db, app.loginId, { providers: [MAIN] }),
      removeLogin(other, second, { providers: [MAIN] }),
    ]);
    expect(removals.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
  });

  it('create the first user once', async () => {
    await app.db.run('DELETE FROM sessions');
    for (const table of ['logins', 'approvals', 'users']) await app.db.run(`DELETE FROM ${table}`);
    await Promise.all(
      [app.db, other].map((db) => createFirstUser(db, { name: 'demo', emails: [SECOND] }, MAIN.key)),
    );
    expect(await listUserIds(app.db)).toHaveLength(1);
  });
});
