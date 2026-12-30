import { afterEach, beforeEach, expect, it } from 'vitest';
import { startHousehold } from '../src/server/households.js';
import { propose } from '../src/server/suggestions.js';
import type { Proposal, Suggestion, SuggestionChoice } from '../src/shared/suggestions.js';
import type { Overview } from '../src/shared/types.js';
import { SERVER, startApp, type TestApp } from './helpers.js';
import { JPEG } from './photos.js';
import { labelFor } from './printing.js';

let app: TestApp;
let thing: string;
beforeEach(async () => {
  app = await startApp();
  thing = (await app.add({ name: 'Toolkit', type: 'bin' })).id;
});
afterEach(async () => { await app.close(); });

const offer = (...items: Proposal[]) => app.db.transaction(db => propose({ db, now: Date.now(), userId: 1 }, items));
const open = () => app.get<Suggestion[]>('/api/suggestions');
const count = async () => (await app.get<Overview>('/api/overview?home')).suggestions;
const choose = (action: SuggestionChoice['action'], rows: Suggestion[], key: string = crypto.randomUUID(), undo?: string, headers = {}) =>
  app.request('/api/suggestions', {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key, ...headers },
    body: JSON.stringify({ action, items: rows.map(({ id, version }) => ({ id, version })), undo }),
  });
const source = 'Rack photo';
const rename = (value: string): Proposal => ({ thing, source, kind: 'name', value });

it('groups kinds, edits before moving, retries once and undoes the batch through the normal history', async () => {
  const target = await app.add({ type: 'location', name: 'Workshop' });
  await offer(rename('Adapters'), { thing, source, kind: 'bin', value: { binColor: 'red', binLook: 'ammo' } },
    { thing, source, kind: 'place', value: target.id }, { thing: target.id, source, kind: 'name', value: 'Garage' });
  expect(await count()).toBe(4);
  const rows = await open();
  expect((await app.detail(thing)).suggestions).toEqual(rows.filter(row => row.thing === thing));
  expect(rows.find(row => row.kind === 'place')).toMatchObject({ to: 'Workshop', current: { name: 'Toolkit' } });
  const key = crypto.randomUUID();
  expect((await choose('apply', rows, key)).status).toBe(204);
  expect((await choose('apply', rows, key)).status).toBe(204);
  expect(await count()).toBe(0);
  const applied = await app.detail(thing);
  expect(applied.thing).toMatchObject({ name: 'Adapters', binColor: 'red', binLook: 'ammo', parent: target.id });
  expect(applied.history.map(event => event.type)).toEqual(['moved', 'edited', 'bin_color', 'added']);
  expect((await choose('apply', rows, crypto.randomUUID(), key)).status).toBe(204);
  expect(await app.thing(thing)).toMatchObject({ name: 'Toolkit', parent: null });
  expect((await app.thing(thing)).binColor).toBeUndefined();
  expect((await app.thing(target.id)).name).toBe('Workshop');
  expect((await open()).map(({ thing, kind, value, at }) => ({ thing, kind, value, at })))
    .toEqual(rows.map(({ thing, kind, value, at }) => ({ thing, kind, value, at })));
});

it('undo restores the value without replacing a newer proposal or reviving a deleted photo', async () => {
  await app.upload(thing, 'image/jpeg', JPEG);
  const photo = (await app.detail(thing)).files[0]!.id;
  await offer(rename('Drill'), { thing, source, kind: 'bin', value: { binColor: 'red' },
    picture: { photo, box: [[0, 0], [1, 0], [1, 1], [0, 1]] } });
  const rows = await open();
  const key = crypto.randomUUID();
  expect((await choose('apply', rows, key)).status).toBe(204);
  await offer(rename('Drill bits'));
  await app.send('DELETE', `/api/files/${photo}`);
  expect((await choose('apply', rows, crypto.randomUUID(), key)).status).toBe(204);
  expect((await app.thing(thing)).name).toBe('Toolkit');
  expect(await open()).toMatchObject([{ kind: 'name', value: 'Drill bits' }]);
});

it('mutes the value, not the picture or the order of bin fields; undo never replaces a newer proposal', async () => {
  const first: Proposal = { thing, source, kind: 'bin', value: { binLook: 'ammo', binColor: 'blue' } };
  await offer(first);
  const rows = await open();
  const key = crypto.randomUUID();
  expect((await choose('skip', rows, key)).status).toBe(204);
  await offer({ ...first, source: 'Second photo', value: { binColor: 'blue', binLook: 'ammo' } });
  expect(await open()).toEqual([]);
  expect((await choose('skip', rows, crypto.randomUUID(), key)).status).toBe(204);
  const next = await open();
  expect(next).toHaveLength(1);
  const again = crypto.randomUUID();
  expect((await choose('skip', next, again)).status).toBe(204);
  await offer({ ...first, value: { binColor: 'green' } });
  expect((await choose('skip', next, crypto.randomUUID(), again)).status).toBe(409);
  expect(await open()).toMatchObject([{ value: { binColor: 'green' } }]);
});

it('replaces open values, refuses stale selections atomically and retires hand edits and moves', async () => {
  const destination = await app.add({ type: 'location', name: 'Shed' });
  await offer(rename('Drill'), { thing, source, kind: 'place', value: destination.id });
  const old = await open();
  await offer(rename('Drill bits'));
  expect((await choose('apply', old)).status).toBe(409);
  expect((await app.thing(thing)).parent).toBeNull();
  const newer = await open();
  expect(newer).toHaveLength(2);
  await app.send('PATCH', `/api/things/${thing}`, { name: 'Bits' });
  expect((await choose('apply', newer)).status).toBe(409);
  await app.send('PATCH', `/api/things/${thing}`, { name: 'Drill bits' });
  await app.send('PATCH', `/api/things/${thing}`, { name: 'Toolkit' });
  await app.move(thing, destination.id);
  await offer(rename('Toolkit'), { thing, source, kind: 'bin', value: { binColor: null } });
  expect(await open()).toEqual([]);
});

it('never undoes over a later edit, even one that did not add a history entry', async () => {
  await offer(rename('Drill'));
  const rows = await open();
  const key = crypto.randomUUID();
  expect((await choose('apply', rows, key)).status).toBe(204);
  await app.send('PATCH', `/api/things/${thing}`, { name: 'Bits' });
  expect((await choose('apply', rows, crypto.randomUUID(), key)).status).toBe(409);
  expect((await app.thing(thing)).name).toBe('Bits');
});

it('does not revive a skipped proposal that someone has since made true', async () => {
  await offer(rename('Adapters'));
  const rows = await open();
  const key = crypto.randomUUID();
  expect((await choose('skip', rows, key)).status).toBe(204);
  await app.send('PATCH', `/api/things/${thing}`, { name: 'Adapters' });
  expect((await choose('skip', rows, crypto.randomUUID(), key)).status).toBe(204);
  expect(await open()).toEqual([]);
});

it('withdraws a deleted photo, a removed thing and the last of a supply', async () => {
  const supply = await app.add({ name: 'Clips', type: 'consumable', quantity: 1 });
  await app.upload(thing, 'image/jpeg', JPEG);
  const picture = { photo: (await app.detail(thing)).files[0]!.id, box: [[0, 0], [1, 0], [1, 1], [0, 1]] } as const;
  await offer({ ...rename('Hand tools'), picture }, { thing: supply.id, source, kind: 'label', value: 'name' });
  expect((await app.detail(thing)).suggestions).toMatchObject([{ picture }]);
  await app.send('DELETE', `/api/files/${picture.photo}`);
  expect(await count()).toBe(1);
  await app.act(supply.id, 'pick', { take: 1 });
  await offer(rename('Another name'), { thing: supply.id, source, kind: 'name', value: 'Paper clips' });
  expect(await count()).toBe(1);
  await app.send('DELETE', `/api/things/${thing}`);
  expect(await open()).toEqual([]);
});

it('keeps the label suggestion until the job is confirmed printed', async () => {
  await offer({ thing, source, kind: 'label', value: 'code' });
  expect((await choose('apply', await open())).status).toBe(400);
  expect(await app.db.first('SELECT id FROM print_jobs')).toBeUndefined();
  const response = await app.send('POST', '/api/print/jobs', labelFor(thing));
  const { id } = await response.json() as { id: number };
  expect(await count()).toBe(1);
  await app.db.run("UPDATE print_jobs SET state = 'unclear' WHERE id = ?", id);
  await app.send('POST', '/api/print/answers', { answer: 'printed', jobs: [{ id, attempt: 1 }] });
  expect(await count()).toBe(0);
});

it.skipIf(!SERVER)('cannot read, accept or skip another household’s suggestions', async () => {
  await offer(rename('Adapters'));
  const other = await startHousehold(app.db, 'Birch', 1);
  const headers = { 'x-binventory-household': String(other) };
  expect(await (await app.request('/api/suggestions', { headers })).json()).toEqual([]);
  for (const action of ['apply', 'skip'] as const) {
    expect((await choose(action, await open(), crypto.randomUUID(), undefined, headers)).status).toBe(409);
  }
  expect(await count()).toBe(1);
});
