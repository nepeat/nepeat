import { afterAll, beforeAll, expect, it } from 'vitest';
import { addMember, startHousehold } from '../src/server/households.js';
import type { GatherPreview } from '../src/shared/gather.js';
import type { PickList } from '../src/shared/picks.js';
import type { Thing } from '../src/shared/types.js';
import { newLogin } from './crossing-data.js';
import { SERVER, startApp, type TestApp } from './helpers.js';

let app: TestApp;
let mia: number;
beforeAll(async () => {
  app = await startApp();
  mia = (await newLogin(app, 'mia')).userId;
  await addMember(app.db, 1, mia, { writer: false });
});
afterAll(() => app.close());

const lend = async (name: string, who: object) => {
  const thing = await app.add({ name });
  const { lendVersion: version } = await app.detail(thing.code);
  return { thing, response: await app.send('POST', `/api/loans/${thing.code}`, { ...who, version }) };
};
const loanOf = async (thing: Thing) => (await app.thing(thing.id)).loan;

it('takes the name of a member from the space, and leaves a typed name alone', async () => {
  const chosen = await lend('Drill', { borrower: 'somebody else', member: mia });
  expect(chosen.response.status).toBe(200);
  expect(await loanOf(chosen.thing)).toMatchObject({ borrower: 'mia', member: mia });
  const typed = await lend('Saw', { borrower: 'mia' });
  expect(typed.response.status).toBe(200);
  expect(await loanOf(typed.thing)).toMatchObject({ borrower: 'mia' });
  expect(await loanOf(typed.thing)).not.toHaveProperty('member');
});

it('keeps the name of a member who leaves, and lends nothing more to them', async () => {
  const { userId } = await newLogin(app, 'finn');
  await addMember(app.db, 1, userId, { writer: false });
  const { thing } = await lend('Ladder', { borrower: 'finn', member: userId });
  expect((await app.request(`/api/household/people/${userId}`, { method: 'DELETE', headers: { 'x-requested-with': 'XMLHttpRequest' } })).status).toBe(204);
  await app.db.run("UPDATE users SET name = 'someone' WHERE id = ?", userId);
  expect(await loanOf(thing)).toMatchObject({ borrower: 'finn', member: userId });
  const { response } = await lend('Rope', { borrower: 'finn', member: userId });
  expect([response.status, await response.text()]).toEqual([409, expect.stringContaining('finn is no longer in this space.')]);
});

it.skipIf(!SERVER)('does not lend to somebody of another space, or tell their name', async () => {
  const other = await newLogin(app, 'River');
  await startHousehold(app.db, 'Elm Street', other.userId);
  const { response } = await lend('Lamp', { borrower: 'x', member: other.userId });
  expect(response.status).toBe(409);
  expect(await response.text()).not.toContain('River');
});

it('lends what was gathered to a member', async () => {
  const bag = await app.add({ type: 'bin', name: 'Olive bag' });
  const { id } = await (await app.send('POST', '/api/picks', { target: { name: 'Kit' }, items: [{ id: bag.id, quantity: 1 }] })).json() as { id: number };
  expect((await app.send('POST', `/api/picks/${id}`, { kind: 'mark', id: bag.id, quantity: 1, revision: 1 })).status).toBe(204);
  const { revision } = await app.get<PickList>(`/api/picks/${id}`);
  const { version, lines } = await app.get<GatherPreview>(`/api/picks/${id}/preview?revision=${revision}&kind=lend&borrower=x&member=${mia}`);
  expect(lines).toEqual([expect.stringContaining('to mia.')]);
  const finish = async () => (await app.send('POST', `/api/picks/${id}`, { kind: 'finish', revision, version, action: { kind: 'lend', borrower: 'x', member: mia } })).status;
  await app.db.run("UPDATE users SET name = 'Mia B' WHERE id = ?", mia);
  expect(await finish()).toBe(409);
  await app.db.run("UPDATE users SET name = 'mia' WHERE id = ?", mia);
  expect(await finish()).toBe(204);
  expect(await loanOf(bag)).toMatchObject({ borrower: 'mia', member: mia });
});
