import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { SCANNED, type Attribute, type AttributeType } from '../src/shared/attributes.js';
import { PAGE_HEADER } from '../src/shared/changes.js';
import type { Overview, Thing } from '../src/shared/types.js';
import { startApp, type TestApp } from './helpers.js';

let app: TestApp;

beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

const list = () => app.get<Attribute[]>('/api/attributes');
const define = async (name: string, type: AttributeType) => {
  const response = await app.send('POST', '/api/attributes', { name, type });
  expect(response.status).toBe(201);
  return (await response.json()) as Attribute;
};
const scanned = (value: string | null) => ({ id: SCANNED, value });

it('does not undo a later rename when retrying a lost attribute reply', async () => {
  const { id } = await define('Bulb', 'text');
  const path = `/api/attributes/${id}`;
  const headers = { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() };
  const save = () => app.request(path, { method: 'PATCH', headers, body: JSON.stringify({ name: 'Size' }) });
  expect((await save()).status).toBe(200);
  expect((await app.send('PATCH', path, { name: 'Bulb size' })).status).toBe(200);
  expect((await save()).status).toBe(200);
  expect((await list()).find((item) => item.id === id)?.name).toBe('Bulb size');
});

it('protects Scanned and keeps names distinct, even on rename', async () => {
  expect(await list()).toEqual([
    { id: 2, name: 'Matter code', type: 'text', things: 0 },
    { id: SCANNED, name: 'Scanned', type: 'boolean', things: 0 },
    { id: 4, name: 'Z-Wave DSK', type: 'text', things: 0 },
    { id: 3, name: 'Zigbee install code', type: 'text', things: 0 },
  ]);
  const path = `/api/attributes/${SCANNED}`;
  expect((await app.send('PATCH', path, { name: 'Archived' })).status).toBe(409);
  expect((await app.send('DELETE', path, { things: 0 })).status).toBe(409);
  expect((await app.send('POST', '/api/attributes', { name: ' ', type: 'text' })).status).toBe(400);
  const note = await define('  Binder   notes ', 'text');
  expect(note).toMatchObject({ name: 'Binder notes', type: 'text', things: 0 });
  expect((await app.send('POST', '/api/attributes', { name: 'binder note', type: 'number' })).status).toBe(409);
  expect((await app.send('PATCH', `/api/attributes/${note.id}`, { name: 'SCANNED' })).status).toBe(409);
  expect((await app.send('PATCH', `/api/attributes/${note.id}`, { name: 'Note', type: 'date' })).status).toBe(400);
});

it('adopts existing text fields without changing their IDs or even unrecognised values', async () => {
  const item = await app.add({});
  const sql = readFileSync(`migrations/${app.db.kind}/0033_pairing_codes.sql`, 'utf8');
  const rollback = new Error('Exit the migration rehearsal');
  await expect(app.db.transaction(async (db) => {
    await db.run('DELETE FROM attributes WHERE id > 1');
    await db.run("INSERT INTO attributes (name, name_key, type) VALUES ('Other', 'other', 'number'), ('mAtTeR CoDe', 'matter code', 'text')");
    const { id } = (await db.first<{ id: number }>("SELECT id FROM attributes WHERE name_key = 'matter code'"))!;
    await db.run("INSERT INTO thing_attributes VALUES (?, ?, 'odd printing')", item.id, id);
    await db.run(sql);
    expect(await db.first('SELECT a.id, a.name, v.value FROM attributes a JOIN thing_attributes v ON a.id = v.attribute_id')).toEqual({
      id, name: 'Matter code', value: 'odd printing',
    });
    expect(await db.first('SELECT COUNT(*) AS n FROM attributes')).toEqual({ n: 5 });
    throw rollback;
  })).rejects.toBe(rollback);
});

it('saves only the changes, finds text values and remembers each toggle once', async () => {
  const note = await define('Binder', 'text');
  const pages = await define('Pages', 'number');
  const due = await define('Due', 'date');
  const attributes = [
    { id: note.id, value: 'Blue marigold' },
    { id: pages.id, value: '219.5' },
    { id: due.id, value: '2028-02-29' },
    scanned('false'),
  ];
  const item = await app.add({ name: 'Booklet', attributes });
  expect(item).not.toHaveProperty('attributes');
  const saved = await app.detail(item.id);
  expect(saved.attributes).toHaveLength(4);
  expect(await app.search('booklet MARIG')).toEqual([item]);
  for (const term of ['219.5', '2028-02-29', 'false']) expect(await app.search(term)).toEqual([]);
  const path = `/api/things/${item.id}`;
  const edit = (body: object) => app.send('PATCH', path, body);
  expect((await edit({ version: saved.version, attributes: [scanned('true')] })).status).toBe(200);
  expect((await edit({ version: saved.version, attributes: [scanned('false')] })).status).toBe(409);
  expect((await app.send('DELETE', `${path}?version=${saved.deleteVersion}`)).status).toBe(409);
  expect((await edit({ attributes: [scanned('true')] })).status).toBe(200);
  expect((await edit({ description: 'Revised' })).status).toBe(200);
  const changed = await app.detail(item.id);
  expect(changed.attributes).toHaveLength(4);
  expect(changed.history).toHaveLength(saved.history.length + 2);
  expect(changed.history[0]).toMatchObject({
    type: 'edited', detail: { changes: [{ field: 'Description', before: '', after: 'Revised' }] },
  });
  expect(changed.history[1]).toMatchObject({
    type: 'attribute', detail: { attribute: { ...scanned('true'), name: 'Scanned', type: 'boolean' } },
  });
  expect((await edit({ attributes: [{ id: note.id, value: null }] })).status).toBe(200);
  expect(await app.search('marigold')).toEqual([]);
  expect((await app.detail(item.id)).history[0]!.detail.attribute).toMatchObject({ name: 'Binder', value: null });
});

it('keeps the new event out of tabs that cannot render it', async () => {
  const item = await app.add({ name: 'Map', attributes: [scanned('true')] });
  const oldTab = { headers: { [PAGE_HEADER]: 'old-tab' } };
  expect(await (await app.request('/api/history', oldTab)).json()).toMatchObject([{ type: 'added' }]);
  expect(await (await app.request(`/api/things/${item.id}`, oldTab)).json()).toMatchObject({ history: [{ type: 'added' }] });
  expect((await app.detail(item.id)).history[0]!.type).toBe('attribute');
});

it('checks values by type and rejects a bad edit without changing the item or its history', async () => {
  const date = await define('Expiry', 'date');
  const weight = await define('Weight', 'number');
  const item = await app.add({ type: 'consumable', quantity: 6 });
  const before = await app.detail(item.id);
  for (const attributes of [
    [scanned('yes')], [scanned('true'), scanned('false')], [{ id: weight.id, value: '0xff' }],
    [{ id: weight.id, value: '1e999' }], [scanned('true'), { id: date.id, value: '2027-02-29' }],
  ]) {
    expect((await app.send('PATCH', `/api/things/${item.id}`, { quantity: 5, attributes })).status).toBe(400);
  }
  expect(await app.detail(item.id)).toMatchObject({ thing: item, attributes: [], history: before.history });
  const attributes = [scanned('true')];
  expect((await app.send('POST', '/api/things', { type: 'location', attributes })).status).toBe(400);
  const bin = await app.add({ type: 'bin' });
  expect((await app.send('PATCH', `/api/things/${bin.id}`, { attributes })).status).toBe(400);
});

it('renames in place, checks usage again on delete and never reuses a deleted definition', async () => {
  const { id } = await define('Edition', 'text');
  const path = `/api/attributes/${id}`;
  const attributes = [{ id, value: 'Deluxe' }];
  const paper = await app.add({ attributes });
  const rolls = await app.add({ type: 'consumable', attributes });
  const before = await app.detail(paper.id);
  const renamed = await app.send('PATCH', path, { name: 'Series' });
  expect(await renamed.json()).toEqual({ id, name: 'Series', type: 'text', things: 2 });
  const current = await app.detail(paper.id);
  expect(current.attributes).toEqual([{ id, name: 'Series', type: 'text', value: 'Deluxe' }]);
  expect(current.history[0]!.detail.attribute?.name).toBe('Edition');
  expect((await app.send('PATCH', `/api/things/${paper.id}`, { version: before.version, attributes })).status).toBe(409);
  expect((await app.send('DELETE', `/api/things/${rolls.id}`)).status).toBe(204);
  expect(await app.db.all('SELECT * FROM thing_attributes WHERE thing_id = ?', rolls.id)).toEqual([]);
  expect((await list()).find((a) => a.id === id)?.things).toBe(1);
  expect((await app.send('DELETE', path)).status).toBe(400);
  expect((await app.send('DELETE', path, { things: 2 })).status).toBe(409);
  expect((await app.send('DELETE', path, { things: 1 })).status).toBe(204);
  const cleared = await app.detail(paper.id);
  expect(cleared.attributes).toEqual([]);
  expect(cleared.history[0]!.detail.attribute).toMatchObject({ name: 'Series', value: null });
  expect(cleared.deleteVersion).not.toBe(current.deleteVersion);
  expect((await define('Series', 'text')).id).not.toBe(id);
  expect((await app.send('POST', '/api/things', { attributes })).status).toBe(409);
  expect(await app.search('Deluxe')).toEqual([]);
});

it('does not lose a new value if a deletion is confirmed at the same time', async () => {
  const { id } = await define('Reviewed', 'boolean');
  const item = await app.add({});
  const [save, remove] = await Promise.all([
    app.send('PATCH', `/api/things/${item.id}`, { attributes: [{ id, value: 'true' }] }),
    app.send('DELETE', `/api/attributes/${id}`, { things: 0 }),
  ]);
  expect([[200, 409], [409, 204]]).toContainEqual([save.status, remove.status]);
  const { attributes } = await app.detail(item.id);
  expect(attributes).toEqual(save.ok ? [{ id, name: 'Reviewed', type: 'boolean', value: 'true' }] : []);
});

it('lists and counts only one-offs still here without a yes for Scanned', async () => {
  const first = await app.add({ name: 'Foldout', oneOffKind: 'Manual' });
  const other = await app.add({ name: 'Diagram', oneOffKind: 'Manual', attributes: [scanned('false')] });
  await app.add({ name: 'Ordinary item', attributes: [scanned('false')] });
  const check = async (...wanted: Thing[]) => {
    const items = await app.get<Thing[]>('/api/things?list=to_scan');
    expect(items.map(({ id }) => id).sort()).toEqual(wanted.map(({ id }) => id).sort());
    expect((await app.get<Overview>('/api/overview')).lists.to_scan).toBe(wanted.length);
  };
  await check(first, other);
  await app.send('PATCH', `/api/things/${first.id}`, { attributes: [scanned('true')] });
  await check(other);
  await app.act(other.id, 'liquidate', { state: 'given_away' });
  await check();
  await app.send('PATCH', `/api/things/${first.id}`, { attributes: [scanned(null)] });
  await check(first);
});
