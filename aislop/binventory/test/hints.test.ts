import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDirectory } from '../src/server/directory.js';
import { recoverFiles } from '../src/server/pending-files.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { approveEmail, recognizeLogin } from '../src/server/users.js';
import { HINT_LENGTH, type HintInput, type HintMatch } from '../src/shared/hints.js';
import type { Thing } from '../src/shared/types.js';
import { identityOf, MAIN, startApp, type TestApp } from './helpers.js';
import { JPEG, withMetadata } from './photos.js';

let app: TestApp;
let bin: Thing;
let now: number;
beforeEach(async () => {
  app = await startApp();
  now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  bin = await app.add({ type: 'bin', name: 'Blue tote' });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
});

const photo = new File([withMetadata(JPEG)], 'sample.jpg', { type: 'image/jpeg' });
const form = (input: Partial<HintInput>, image?: File) => {
  const body = new FormData();
  body.set('input', JSON.stringify({ note: '', empty: false, at: now, base: null, keepPhoto: false, remove: false, ...input }));
  if (image) body.set('photo', image);
  return body;
};
const post = (place: Thing, body: FormData, key: string = randomUUID(), target?: ReturnType<TestApp['open']>) =>
  app.request(`/api/things/${place.code}/hint`, { method: 'POST', headers: { 'Idempotency-Key': key }, body }, target);
async function save(place: Thing, input: Partial<HintInput>, image?: File) {
  const key = randomUUID();
  expect((await post(place, form(input, image), key)).status).toBe(204);
  return key;
}
const read = async (place = bin) => (await app.detail(place.id)).hint!;
const search = (text: string) => app.get<HintMatch[]>(`/api/hints?q=${encodeURIComponent(text)}`);
const files = () => openDirectory(app.directory).list('files/');

it('keeps notes out of inventory, history and normal search and follows the current place', async () => {
  const room = await app.add({ type: 'location', name: 'Studio' });
  await app.add({ type: 'consumable', name: 'Tape', quantity: 2, parent: bin.id });
  const before = await app.detail(bin.id);
  const overview = await app.get('/api/overview');
  expect(before.hint).toBeNull();
  const revision = await save(bin, { note: '  Little RED spools  ' });
  const hint = { revision, note: 'Little RED spools', empty: false, changed: false, actor: 'demo', at: now, photo: null };
  expect(await app.detail(bin.id)).toEqual({ ...before, hint });
  expect(await app.get('/api/overview')).toEqual(overview);
  expect(await app.search('spools')).toEqual([]);
  for (const query of ['Blue', 'Tape', ' ', 'spool%']) expect(await search(query)).toEqual([]);
  now++;
  expect((await app.move(bin.id, room.id)).status).toBe(200);
  expect(await search('SPOOL  little')).toEqual([{ thing: await app.thing(bin.code), hint }]);
  expect((await app.thing(bin.code)).path).toMatchObject([{ id: room.id }]);
  await save(room, { empty: true });
  expect(await read(room)).toMatchObject({ empty: true, note: '', photo: null, changed: false });
});

it('never confirms unverified food or changes a lot, date, stock level, list or count', async () => {
  const food = await app.add({
    type: 'consumable', name: 'Oat bites', parent: bin.id, food: true,
    lots: [{ number: 'Mint', date: '2020-02-28', kind: 'expires', quantity: 2 }],
  });
  await app.add({ type: 'consumable', name: 'Tape', parent: bin.id, level: 'low' });
  await app.count(bin.id, []);
  expect((await app.thing(food.code)).sighting).toBe('unverified');
  const inventory = async () => Promise.all([
    app.thing(bin.id), app.detail(food.id), app.get('/api/overview'), app.get('/api/dates'),
    app.get('/api/things?list=low'), app.get('/api/things?list=missing'), app.get('/api/history'),
  ]);
  const before = await inventory();
  const base = await save(bin, { note: 'Tape, oat bites' }, photo);
  expect(await inventory()).toEqual(before);
  const empty = await save(bin, { base, empty: true });
  expect(await inventory()).toEqual(before);
  await save(bin, { base: empty, remove: true });
  expect(await inventory()).toEqual(before);
});

it('keeps the original observation when a household member edits only the words', async () => {
  const at = now;
  now += 10_000;
  await app.add({ parent: bin.id });
  const base = await save(bin, { at }, photo);
  const original = (await read()).photo!;
  expect(original).toMatchObject({ at, actor: 'demo', kind: 'photo', contentType: 'image/jpeg', size: JPEG.length });
  expect((await app.detail(bin.code)).files).toEqual([]);
  const path = `/files/${original.id}`;
  expect((await app.open().request(path)).status).toBe(401);
  expect(await (await app.request(path)).bytes()).toEqual(JPEG);
  expect((await app.send('DELETE', `/api${path}`)).status).toBe(404);
  await app.db.run("INSERT INTO users (name, created_at) VALUES ('sam', 0)");
  await app.db.run("INSERT INTO members (household_id, user_id, role, joined_at) VALUES (1, 2, 'member', 0)");
  await approveEmail(app.db, 'sam', 'sam@example.com', MAIN.key);
  const login = await recognizeLogin(app.db, MAIN.key, identityOf('sam@example.com'));
  const cookie = sessionCookie(await createSession(app.db, login!));
  const next = randomUUID();
  const response = await app.open().request(`/api/things/${bin.id}/hint`, {
    method: 'POST', headers: { cookie, 'X-Requested-With': 'XMLHttpRequest', 'Idempotency-Key': next },
    body: form({ note: 'New words', keepPhoto: true, base }),
  });
  expect(response.status).toBe(204);
  expect(await read()).toMatchObject({ actor: 'sam', at: now, changed: true, photo: original });
  expect((await search('words'))[0]?.hint).toEqual(await read());
  const last = await save(bin, { base: next, keepPhoto: true });
  expect(await read()).toMatchObject({ actor: 'demo', at, note: '', changed: true, photo: original });
  const replaced = await save(bin, { base: last, note: 'Other' }, photo);
  expect(await read()).toMatchObject({ at: now, changed: false, photo: { at: now } });
  expect((await app.request(path)).status).toBe(404);
  expect(await files()).toHaveLength(1);
  now++;
  await app.add({ parent: bin.id });
  await save(bin, { base: replaced, note: 'Other' });
  expect(await read()).toMatchObject({ at: now - 1, photo: null, changed: true });
  expect(await files()).toEqual([]);
});

it('replays uploads and removals once, without overwriting a later observation', async () => {
  const key = randomUUID();
  const upload = () => post(bin, form({}, photo), key);
  expect((await Promise.all([upload(), upload()])).map(({ status }) => status)).toEqual([204, 204]);
  const first = await read();
  expect((await upload()).status).toBe(204);
  expect((await post(bin, form({ note: 'Same revision' }), key)).status).toBe(204);
  expect(await read()).toEqual(first);
  expect((await post(bin, form({ note: 'Stale' }))).status).toBe(409);
  expect(await files()).toHaveLength(1);
  const remove = await save(bin, { base: key, remove: true });
  expect(await read()).toBeNull();
  expect(await files()).toEqual([]);
  await save(bin, { base: key, remove: true });
  const fresh = await save(bin, { empty: true });
  expect((await upload()).status).toBe(204);
  expect((await post(bin, form({ note: 'Different save' }), key)).status).toBe(409);
  expect((await post(bin, form({ base: key, remove: true }), remove)).status).toBe(204);
  expect((await post(bin, form({ base: key, remove: true }))).status).toBe(409);
  expect(await read()).toMatchObject({ revision: fresh, empty: true });
  expect(await files()).toEqual([]);
  expect(await app.db.all('SELECT * FROM pending_files')).toEqual([]);
});

it('rechecks the revision after storing a photo and recovers only unused uploads', async () => {
  const store = openDirectory(app.directory);
  const target = app.open({ files: { ...store, async put(key, file) {
    await store.put(key, file);
    await save(bin, { note: 'Won the race' }, photo);
  } } });
  expect((await post(bin, form({}, photo), randomUUID(), target)).status).toBe(409);
  const hint = await read();
  expect(hint.note).toBe('Won the race');
  await app.db.run("INSERT INTO pending_files (id, operation, started_at) VALUES (?, 'remove', 0)", hint.photo!.id);
  await recoverFiles(app.db, store);
  expect(await files()).toMatchObject([{ key: `files/${hint.photo!.id}` }]);
  expect((await app.send('DELETE', `/api/things/${bin.id}`)).status).toBe(204);
  expect(await search('race')).toEqual([]);
  expect(await files()).toEqual([]);
  expect(await app.db.all('SELECT * FROM pending_files')).toEqual([]);
});

it('ignores edits and ordinary counts but notices moves, finds, takes and removals inside a shelf', async () => {
  const response = await app.send('POST', '/api/shelves', { name: 'Rack', tiers: 2 });
  const [shelf, level, other] = await response.json() as [Thing, Thing, Thing];
  const clips = await app.add({ type: 'consumable', quantity: 4, parent: level.id });
  for (const place of [shelf, level, other, bin]) await save(place, { note: 'metal' });
  now++;
  await app.count(level.id, [clips.id]);
  expect((await app.send('PATCH', `/api/things/${clips.id}`, { name: 'Clips' })).ok).toBe(true);
  expect((await read(shelf)).changed).toBe(false);
  await app.act(clips.id, 'pick', { take: 1 });
  expect((await read(shelf)).changed).toBe(true);
  expect((await read(level)).changed).toBe(true);
  expect((await read(other)).changed).toBe(false);
  await save(level, { base: (await read(level)).revision, note: 'Three left' });
  now++;
  expect((await app.count(bin.id, [clips.id])).found).toHaveLength(1);
  for (const place of [bin, level]) expect((await read(place)).changed).toBe(true);
  expect((await app.move(clips.id, other.id)).ok).toBe(true);
  expect((await read(other)).changed).toBe(true);
  await save(other, { base: (await read(other)).revision, note: 'Clips' }, photo);
  now++;
  expect((await app.send('DELETE', `/api/things/${clips.id}`)).ok).toBe(true);
  expect((await read(other)).changed).toBe(true);
  await save(level, { base: (await read(level)).revision }, photo);
  expect((await app.send('PATCH', `/api/things/${shelf.id}`, { tiers: 1 })).ok).toBe(true);
  expect(await files()).toHaveLength(1);
  expect((await app.send('DELETE', `/api/things/${shelf.id}`)).ok).toBe(true);
  expect(await files()).toEqual([]);
  expect(await search('metal')).toMatchObject([{ thing: { id: bin.id } }]);
});

it('distinguishes a missed count and an offer for sale from actually giving something away', async () => {
  const item = await app.add({ parent: bin.id });
  await save(bin, { note: 'Clips' });
  now++;
  await app.count(bin.id, []);
  await app.act(item.id, 'liquidate', { state: 'for_sale' });
  expect((await read()).changed).toBe(false);
  await app.act(item.id, 'liquidate', { state: 'given_away' });
  expect((await read()).changed).toBe(true);
});

it('notices rehomed contents and forgets the hint even when a slot comes back', async () => {
  const halves = { axis: 'across', cuts: [3] };
  const split = async (split: typeof halves | null, into?: string) => {
    const { splitVersion } = await app.detail(bin.id);
    expect((await app.send('POST', `/api/things/${bin.id}/split`, { split, into, version: splitVersion })).status).toBe(204);
  };
  await app.add({ parent: bin.id });
  await save(bin, { note: 'Loose' });
  now++;
  await split(halves, 'Left');
  expect((await read()).changed).toBe(true);
  const left = (await app.detail(bin.id)).contents[0]!;
  await save(left, { note: 'Clamps' }, photo);
  await split(null);
  await split(halves);
  expect(await read(left)).toBeNull();
  expect(await files()).toEqual([]);
});

it('validates the place, revision, observation, note, form and image', async () => {
  const path = `/api/things/${bin.id}/hint`;
  const note = 'Wire';
  expect((await app.request(path, { method: 'POST', body: form({ note }) })).status).toBe(400);
  expect((await post(bin, form({ note }), 'not a uuid')).status).toBe(400);
  for (const item of [await app.add({ holdsThings: true }), await app.add({ type: 'consumable' })]) {
    expect((await post(item, form({ note }))).status).toBe(409);
  }
  const twice = form({}, photo);
  twice.append('photo', photo);
  const invalid = form({ note });
  invalid.set('input', '{');
  const bad = [{ note: ' ' }, { note: note.repeat(HINT_LENGTH) }, { note, empty: true }, { empty: true, remove: true },
    { keepPhoto: true }, { note, at: -1 }, { note, at: now + 86_400_000 }, { note, base: 'invalid' }];
  for (const body of [invalid, twice, form({ remove: true }, photo), form({ keepPhoto: true }, photo), ...bad.map((input) => form(input))]) {
    expect((await post(bin, body)).status).toBe(400);
  }
  for (const type of ['image/jpeg', 'application/pdf']) {
    expect((await post(bin, form({}, new File(['%PDF-1.7 sample'], 'sample', { type })))).status).toBe(415);
  }
  expect(await read()).toBeNull();
  expect(await files()).toEqual([]);
});
