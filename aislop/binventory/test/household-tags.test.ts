import { afterEach, beforeEach, expect, it } from 'vitest';
import { startHousehold } from '../src/server/households.js';
import type { HouseholdTag, Thing } from '../src/shared/types.js';
import { names, SERVER, startApp, type TestApp } from './helpers.js';

let app: TestApp;
beforeEach(async () => { app = await startApp(); });
afterEach(() => app.close());

const tags = () => app.get<HouseholdTag[]>('/api/tags');
const edit = (code: string, patch: object) => app.send('PATCH', `/api/things/${code}`, patch);
const latest = async (code: string) => (await app.detail(code)).history[0]!;
const undo = (code: string, undo: number) => app.send('POST', `/api/things/${code}/tags/undo`, { undo });

it('shares the first spelling across places and things and intersects search with an exact tag', async () => {
  const bin = await app.add({ name: 'Crate', type: 'bin', tags: ['  Field   kit ', 'FIELD\tKIT'] });
  const lamp = await app.add({ name: 'Lamp', tags: ['field KIT', 'Spare'] });
  await app.add({ name: 'Lamp stand', tags: ['Field kits'] });
  expect(bin.tags).toEqual(['Field kit']);
  expect(lamp.tags).toEqual(['Field kit', 'Spare']);
  expect((await tags())[0]).toMatchObject({ name: 'Field kit', count: 2 });
  expect(names(await app.search('kit lamp'))).toEqual(['Lamp', 'Lamp stand']);
  expect(names(await app.get<Thing[]>('/api/search?tag=+FIELD++kit+'))).toEqual(['Crate', 'Lamp']);
  expect(names(await app.get<Thing[]>('/api/search?q=lamp&tag=field+kit'))).toEqual(['Lamp']);
  expect(await app.get('/api/search?tag=field')).toEqual([]);
  expect(await (await app.send('POST', '/api/search', { query: '', tag: 'spare' })).json()).toMatchObject([{ id: lamp.id }]);
});

it('keeps tags on used-up supplies and after restocking', async () => {
  const { code } = await app.add({ name: 'Tape', type: 'consumable', quantity: 2, tags: ['Field kit'] });
  await app.act(code, 'pick', { take: 2 });
  expect(await app.get('/api/search?tag=field+kit')).toMatchObject([{ code, quantity: 0, tags: ['Field kit'] }]);
  expect((await app.act(code, 'restock', { add: 1 })).tags).toEqual(['Field kit']);
});

it('edits by delta, rejects conflicts and undoes only the last real change', async () => {
  const { code } = await app.add({ name: 'Books', type: 'location', tags: ['Check', 'Keep'] });
  const { version } = await app.detail(code);
  expect((await edit(code, { addTags: ['check'], removeTags: [' CHECK '] })).status).toBe(400);
  expect((await edit(code, { addTags: [' '] })).status).toBe(400);
  expect((await edit(code, { addTags: ['New', 'new'], removeTags: ['check'], version })).ok).toBe(true);
  expect((await edit(code, { addTags: ['Wrong'], version })).status).toBe(409);
  expect((await app.thing(code)).tags).toEqual(['Keep', 'New']);
  const event = await latest(code);
  expect(event.detail.tagChange).toEqual({ added: ['New'], removed: ['Check'] });
  await edit(code, { addTags: [' NEW '], removeTags: ['missing'] });
  expect((await undo(code, event.id)).status).toBe(204);
  expect((await app.thing(code)).tags).toEqual(['Check', 'Keep']);
  expect((await undo(code, event.id)).status).toBe(409);
});

it('renames and deletes for the household, with one guarded undo and no deleted things', async () => {
  const one = await app.add({ name: 'Tent', tags: ['Travel', 'Light'] });
  const two = await app.add({ name: 'Loft', type: 'location', tags: ['travel'] });
  const tag = (await tags()).find(({ name }) => name === 'Travel')!;
  const manage = (patch: object) => app.send('POST', `/api/tags/${tag.id}`, { name: 'Travel', ...patch });
  expect((await manage({ rename: 'light' })).status).toBe(409);
  expect((await manage({ rename: 'Camping' })).status).toBe(204);
  expect((await app.thing(two.code)).tags).toEqual(['Camping']);
  expect((await manage({ remove: true })).status).toBe(409);
  expect((await undo(one.code, (await latest(one.code)).id)).status).toBe(204);
  expect((await app.thing(two.code)).tags).toEqual(['Travel']);
  expect((await manage({ remove: true })).status).toBe(204);
  expect((await app.thing(two.code)).tags).toBeUndefined();
  expect((await app.thing(one.code)).tags).toEqual(['Light']);
  expect((await undo(two.code, (await latest(two.code)).id)).status).toBe(204);
  expect((await app.thing(one.code)).tags).toEqual(['Light', 'Travel']);
  const restored = (await tags()).find(({ name }) => name === 'Travel')!;
  await app.send('POST', `/api/tags/${restored.id}`, { name: 'Travel', rename: 'Weekend' });
  await edit(one.code, { removeTags: ['Weekend'] });
  expect((await undo(two.code, (await latest(two.code)).id)).status).toBe(409);
});

it.skipIf(!SERVER)('isolates suggestions, searches, assignments, management and undo in a new household', async () => {
  const { code } = await app.add({ name: 'Snowshoes', tags: ['Snow'] });
  const [tag] = await tags();
  const event = await latest(code);
  const other = await startHousehold(app.db, 'The cabin', 1);
  expect(await app.get(`/api/tags?household=${other}`)).toEqual([]);
  expect(await app.get(`/api/search?q=snow&household=${other}`)).toEqual([]);
  expect(await app.get(`/api/search?tag=snow&household=${other}`)).toEqual([]);
  expect((await app.send('POST', `/api/tags/${tag!.id}?household=${other}`, { name: 'Snow', remove: true })).status).toBe(409);
  expect((await app.send('PATCH', `/api/things/${code}?household=${other}`, { addTags: ['Leak'] })).status).toBe(404);
  expect((await app.send('POST', `/api/things/${code}/tags/undo?household=${other}`, { undo: event.id })).status).toBe(404);
  const created = await app.send('POST', `/api/things?household=${other}`, { name: 'Sled', tags: ['SNOW'] });
  expect(await created.json()).toMatchObject({ tags: ['SNOW'] });
  expect(await tags()).toEqual([tag]);
  await app.db.run('DELETE FROM members WHERE household_id = ? AND user_id = 1', other);
  expect((await app.request(`/api/tags?household=${other}`)).status).toBe(403);
});
