import { afterEach, beforeEach, expect, it } from 'vitest';
import type { LoanTerms } from '../src/shared/loans.js';
import type { HistoryEvent, Overview, Thing } from '../src/shared/types.js';
import { startApp, type TestApp } from './helpers.js';

let app: TestApp;
let home: Thing;
let lens: Thing;

beforeEach(async () => {
  app = await startApp();
  home = await app.add({ type: 'bin', name: 'Blue tote' });
  lens = await app.addOld('ITM-0042', 'Olive lens', { parent_id: home.id });
});
afterEach(() => app.close());

const terms = { borrower: 'Sam', note: 'Hood and rear cap', due: '2026-12-27' };
const loans = () => app.get<Thing[]>('/api/loans');
const overview = () => app.get<Overview>('/api/overview');
const lend = async (thing: Thing, input: LoanTerms = terms) => {
  const { lendVersion: version } = await app.detail(thing.code);
  const response = await app.send('POST', `/api/loans/${thing.code}`, { ...input, version });
  expect(response.status).toBe(200);
  return ((await response.json()) as { id: number }).id;
};
const back = (thing: Thing, loan: number, more = {}) =>
  app.send('POST', `/api/loans/${thing.id}/return`, { loan, to: home.id, ...more });
const undo = (thing: Thing, loan: number) => app.send('POST', `/api/loans/${thing.id}/undo`, { loan });

it.each(['free', 'occupied', 'removed', 'elsewhere', 'standalone'])('returns a drawer when its position is %s', async (state) => {
  const organizer = [{ columns: 4, height: 1 }];
  const parts = await app.add({ type: 'bin', name: 'Small parts', organizer });
  const drawer = await app.add({ type: 'bin', name: 'Bolts', parent: parts.id, drawer: 'A2' });
  const loan = await lend(drawer);
  const other = state === 'occupied' && await app.add({ type: 'bin', name: 'Pins', parent: parts.id, drawer: 'A2', hideWhenEmpty: true });
  if (state === 'removed') {
    const { splitVersion: version } = await app.detail(parts.id);
    expect((await app.send('POST', `/api/things/${parts.id}/organizer`, { organizer: null, version })).status).toBe(204);
  }
  const to = state === 'elsewhere' ? (await app.add({ type: 'bin', name: 'Spare parts', organizer })).id
    : state === 'standalone' ? null : parts.id;
  expect((await back(drawer, loan, { to })).status).toBe(204);
  const { thing, history } = await app.detail(drawer.id);
  expect(thing.loan).toBeUndefined();
  expect(thing.parent).toBe(to);
  expect(thing.drawer).toBe(state === 'free' ? 'A2' : undefined);
  expect(history[0]).toMatchObject({ type: 'returned', detail: state === 'free' ? { toDrawer: 'A2' } : { fromDrawer: 'A2' } });
  if (other) expect((await app.thing(other.id)).drawer).toBe('A2');
});

it('recognizes the borrower on old and new labels without counting an absent item as missing', async () => {
  await app.count(home.code, []);
  const id = await lend(lens);
  const item = { id: lens.id, sighting: 'seen', parent: null, path: [], loan: { id, ...terms, home: { id: home.id } } };
  expect(await loans()).toMatchObject([item]);
  expect(await app.scan('ITM-0042')).toMatchObject([item]);
  expect(await app.search('Olive lens')).toMatchObject([item]);
  expect(await app.thing(lens.code)).toMatchObject(item);
  expect(await overview()).toMatchObject({ loans: 1, lists: { missing: 0, unplaced: 0, in_use: 0 } });
  expect((await app.detail(home.code)).contents).toEqual([]);
  expect((await app.count(home.code, [])).missed).toEqual([]);
  expect((await app.send('POST', `/api/things/${home.id}/count`, { seen: [lens.id], startedAt: Date.now() + 1000 })).status).toBe(409);
  const shelf = await app.add({ type: 'bin', name: 'Top shelf' });
  expect((await back(lens, id, { to: shelf.id })).status).toBe(204);
  expect(await app.thing(lens.id)).toMatchObject({ parent: shelf.id, sighting: 'seen' });
  expect(await loans()).toEqual([]);
  expect(await app.get('/api/loans/borrowers')).toEqual(['Sam']);
  const { history } = await app.detail(lens.code);
  expect(history.slice(0, 2)).toMatchObject([
    { type: 'returned', actor: 'demo', to: { id: shelf.id }, detail: { loan: { borrower: 'Sam' } } },
    { type: 'lent', actor: 'demo', from: { id: home.id }, detail: { loan: terms } },
  ]);
});

it('refuses competing actions with a name and a route back, including stale pages', async () => {
  const { lendVersion: version } = await app.detail(lens.id);
  const loan = await lend(lens);
  for (const response of [
    await app.move(lens.id, home.id),
    await app.send('POST', `/api/things/${lens.id}/liquidate`, { state: 'sold', priceCents: 12 }),
    await app.send('POST', `/api/things/${lens.id}/liquidate`, { state: 'thrown_out' }),
    await app.send('POST', `/api/things/${lens.id}/pick`, { inUse: true }),
    await app.send('DELETE', `/api/things/${lens.id}`),
    await app.send('POST', `/api/loans/${lens.id}`, { borrower: 'Ali', version }),
    await app.send('PATCH', `/api/things/${lens.id}`, { type: 'consumable' }),
  ]) {
    expect(response.status).toBe(409);
    expect(await response.text()).toMatch(/Sam.*It is back/);
  }
  expect((await back(lens, loan)).status).toBe(204);
  const again = await lend(lens);
  expect((await back(lens, loan)).status).toBe(409);
  expect((await undo(lens, loan)).status).toBe(409);
  expect((await app.thing(lens.id)).loan?.id).toBe(again);
});

it('lends a bin and its nested contents as one loan and undoes the group without moving children', async () => {
  const caseOf = await app.add({ type: 'bin', parent: home.id, name: 'Inside case' });
  const cells = await app.add({ type: 'consumable', parent: caseOf.id, quantity: 5, name: 'Cells' });
  const loan = await lend(home);
  expect(await loans()).toHaveLength(1);
  expect((await overview()).places).toHaveLength(0);
  expect(await app.thing(cells.id)).toMatchObject({ quantity: 5, loan: { id: loan, root: { id: home.id } } });
  expect((await app.send('POST', `/api/things/${cells.id}/pick`, { take: 1 })).status).toBe(409);
  expect((await app.move(lens.id, caseOf.id)).status).toBe(409);
  expect((await app.send('POST', '/api/things', { name: 'Tripod', parent: caseOf.id })).status).toBe(409);
  expect((await back(lens, loan)).status).toBe(409);
  expect((await back(home, loan, { to: caseOf.id })).status).toBe(409);
  expect((await undo(home, loan)).status).toBe(204);
  expect((await app.thing(cells.id)).loan).toBeUndefined();
  expect(await app.thing(home.id)).toMatchObject({ parent: null, lastSeenAt: home.lastSeenAt });
  expect((await app.thing(cells.id)).parent).toBe(caseOf.id);
  const second = await lend(home);
  const other = await app.add({ type: 'bin', name: 'Studio' });
  expect((await back(home, second, { to: other.id })).status).toBe(204);
  expect((await app.thing(cells.id)).path.map(({ id }) => id)).toEqual([other.id, home.id, caseOf.id]);
});

it('requires another look if the contents changed, even one bin down', async () => {
  const inner = await app.add({ type: 'bin', parent: home.id });
  const { lendVersion: version } = await app.detail(home.id);
  await app.add({ parent: inner.id });
  expect((await app.send('POST', `/api/loans/${home.id}`, { version, ...terms })).status).toBe(409);
  expect(await loans()).toEqual([]);
});

it('can lend something already taken for personal use and Undo restores In use', async () => {
  const inUse = await app.act(lens.code, 'pick', { inUse: true });
  const loan = await lend(lens, { borrower: '  Ali  ' });
  expect((await overview()).lists.in_use).toBe(0);
  expect((await undo(lens, loan)).status).toBe(204);
  expect(await app.thing(lens.id)).toEqual(inUse);
});

it('counts only available stock and allows several returns or closing with some kept', async () => {
  const cells = await app.add({ type: 'consumable', name: 'Cells', quantity: 7, parent: home.id });
  const loan = await lend(cells, { ...terms, quantity: 5 });
  expect(await app.thing(cells.id)).toMatchObject({ quantity: 2, loan: { remaining: 5 } });
  expect(await app.thing(home.id)).toMatchObject({ countableCount: 1 });
  expect((await app.count(home.code, [lens.id])).missed).toEqual([]);
  const part = { remaining: 5, quantity: 2, keepRest: true };
  expect((await back(cells, loan, part)).status).toBe(204);
  expect((await back(cells, loan, part)).status).toBe(409);
  expect((await undo(cells, loan)).status).toBe(409);
  expect(await app.thing(cells.id)).toMatchObject({ quantity: 4, loan: { remaining: 3 } });
  expect((await back(cells, loan, { remaining: 3, quantity: 1 })).status).toBe(204);
  expect(await app.thing(cells.id)).toMatchObject({ quantity: 5, parent: home.id });
  expect(await loans()).toHaveLength(0);
  const all = await lend(cells, { borrower: 'Ali', quantity: 5 });
  expect((await overview()).lists.low).toBe(0);
  expect((await back(cells, all, { remaining: 5, quantity: 0, to: null })).status).toBe(204);
  expect(await app.thing(cells.id)).toMatchObject({ quantity: 0, parent: home.id });
  expect((await overview()).lists.low).toBe(1);
});

it('never silently clamps a lending quantity and restores the chosen lot on Undo', async () => {
  const lot = { number: 'Olive', quantity: 4, date: '2027-01', kind: 'expires' } as const;
  const cells = await app.add({ type: 'consumable', name: 'Cells', lots: [lot], parent: home.id });
  const { lendVersion: version } = await app.detail(cells.id);
  for (const input of [{ quantity: 5, lot }, { quantity: 2 }, { quantity: 0, lot }, { quantity: 3, lot, borrower: ' ' }]) {
    const response = await app.send('POST', `/api/loans/${cells.id}`, { version, ...terms, ...input });
    expect([400, 409]).toContain(response.status);
  }
  const loan = await lend(cells, { ...terms, quantity: 4, lot });
  expect(await app.thing(cells.id)).toMatchObject({ quantity: 0, lots: [{ quantity: 0 }] });
  expect((await undo(cells, loan)).status).toBe(204);
  expect(await app.thing(cells.id)).toEqual(cells);
});

it('does not reuse an unavailable place and can return elsewhere after the old place is deleted', async () => {
  const loan = await lend(lens);
  const other = await app.add({ type: 'bin', name: 'Studio' });
  const binLoan = await lend(home);
  expect((await back(lens, loan)).status).toBe(409);
  expect((await undo(home, binLoan)).status).toBe(204);
  expect((await app.send('DELETE', `/api/things/${home.id}`)).ok).toBe(true);
  expect((await app.thing(lens.id)).loan?.home).toBeNull();
  expect((await back(lens, loan, { to: other.id })).status).toBe(204);
});

it('replays a lost response and refuses unauthenticated readers', async () => {
  expect((await app.open().request('/api/loans')).status).toBe(401);
  const { lendVersion: version } = await app.detail(lens.id);
  const key = crypto.randomUUID();
  const retry = () => app.request(`/api/loans/${lens.id}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify({ version, ...terms }),
  });
  const first = await retry();
  expect(first.status).toBe(200);
  expect(await (await retry()).json()).toEqual(await first.json());
  expect((await app.detail(lens.id)).history.filter(({ type }) => type === 'lent')).toHaveLength(1);
});

it('does not put empty stock into a lent bin when none comes back', async () => {
  const cells = await app.add({ type: 'consumable', name: 'Cells', quantity: 2, parent: home.id });
  const id = await lend(cells, { borrower: 'Ali', quantity: 2 });
  await lend(home);
  expect((await back(cells, id, { quantity: 0, remaining: 2, to: null })).status).toBe(204);
  expect(await app.thing(cells.id)).toMatchObject({ quantity: 0, parent: null });
  expect(await loans()).toHaveLength(1);
});
it('still reminds of the dates of what stayed at home, but not of what went along in a bin', async () => {
  const lot = (number: string, quantity: number) => ({ number, quantity, date: '2020-01-02', kind: 'best_by' }) as const;
  const jam = await app.add({ type: 'consumable', name: 'Jam', food: true, lots: [lot('Olive', 6), { ...lot('Lime', 4), date: '' }], parent: home.id });
  const reminders = async () => {
    const { dates, lists, places } = await overview();
    const { things } = await app.get<{ things: Thing[] }>('/api/dates');
    return { past: dates!.past, listed: lists.dates, on: things.map(({ id }) => id), marked: places[0]?.directDates?.length ?? 0 };
  };
  const all = { past: 1, listed: 1, on: [jam.id], marked: 1 };
  const none = { past: 0, listed: 0, on: [], marked: 0 };
  expect(await reminders()).toEqual(all);
  const one = await lend(jam, { ...terms, quantity: 1, lot: jam.lots!.find(({ number }) => number === 'Lime')! });
  expect(await reminders()).toEqual(all);
  expect((await undo(jam, one)).status).toBe(204);
  const { lots } = await app.thing(jam.id);
  const old = await lend(jam, { ...terms, quantity: 6, lot: lots!.find(({ number }) => number === 'Olive')! });
  expect(await reminders()).toEqual(none);
  expect((await undo(jam, old)).status).toBe(204);
  await lend(home);
  expect(await reminders()).toEqual(none);
});

it('tells the old place when the rest moves to where the lent part came back', async () => {
  const cells = await app.add({ type: 'consumable', name: 'Cells', quantity: 7, parent: home.id });
  const other = await app.add({ type: 'bin', name: 'Studio' });
  const loan = await lend(cells, { ...terms, quantity: 2 });
  expect((await back(cells, loan, { to: other.id, quantity: 1, remaining: 2, keepRest: true })).status).toBe(204);
  expect((await app.detail(home.id)).history[0]).toMatchObject({ type: 'returned', thing: { id: cells.id }, from: { id: home.id }, to: { id: other.id } });
  expect((await back(cells, loan, { to: other.id, quantity: 1, remaining: 1 })).status).toBe(204);
  expect((await app.detail(cells.id)).history[0]).toMatchObject({ type: 'returned', from: null, to: { id: other.id } });
});

it('is one line in the history of everything, and one on the page of each thing that goes along', async () => {
  const hood = await app.add({ name: 'Hood', parent: home.id });
  const history = async (query = '') => (await app.get<HistoryEvent[]>(`/api/history${query}`)).map(({ type, thing }) => [type, thing.id]);
  const before = await history();
  const loan = await lend(home);
  expect(await history()).toEqual([['lent', home.id], ...before]);
  expect((await back(home, loan, { to: null })).status).toBe(204);
  expect((await undo(home, await lend(home))).status).toBe(204);
  expect(await history('?activity=loans')).toEqual([['loan_undone', home.id], ['lent', home.id], ['returned', home.id], ['lent', home.id]]);
  expect((await app.detail(hood.id)).history.map(({ type }) => type)).toEqual(['loan_undone', 'lent', 'returned', 'lent', 'added']);
});

it('says whether the thing or the place to put it is lent out', async () => {
  const loan = await lend(lens);
  await lend(home, { borrower: 'Ali' });
  const response = await back(lens, loan);
  expect(response.status).toBe(409);
  expect(await response.text()).toMatch(/Blue tote.* has been lent to Ali/);
});

it('says which of several things is lent out', async () => {
  const lamp = await app.add({ name: 'Lamp', parent: home.id });
  const other = await app.add({ type: 'bin', name: 'Studio' });
  await lend(lens);
  const items = [lamp, await app.thing(lens.id)].map(({ id, path, state, sighting, lastSeenAt }) => ({ id, path: path.map((node) => node.id), state, sighting, lastSeenAt }));
  const response = await app.send('POST', '/api/moves', { items, to: { id: other.id, path: [] } });
  expect(response.status).toBe(409);
  expect(await response.text()).toMatch(/Olive lens.*Sam.*It is back/);
});
