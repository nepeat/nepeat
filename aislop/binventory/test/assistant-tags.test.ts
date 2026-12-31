import { afterEach, beforeEach, expect, it } from 'vitest';
import { save, startAssistant, type Assistant } from './assistant.js';
import type { TestApp } from './helpers.js';

let app: TestApp;
let assistant: Assistant;
let close: () => Promise<void>;
beforeEach(async () => { ({ app, assistant, close } = await startAssistant()); });
afterEach(() => close());

it('previews tags on items and shelves, then finds an exact tag alone or with a query', async () => {
  const things = [
    { name: 'Travel torch', tags: [' Field kit ', 'FIELD KIT'] },
    { type: 'shelf', name: 'Workroom', levels: 2, tags: ['Field kit'] },
    { name: 'Desk torch', tags: ['Field kit extras'] },
  ];
  const preview = await assistant<{ digest: string }>('add', { things });
  const tags = ['Field kit'];
  expect(preview).toMatchObject({ preview: true, added: [{ tags }, { tags }, { tags: ['Field kit extras'] }] });
  const tag = '  field KIT ';
  expect(await assistant('find', { tag })).toMatchObject({ things: [] });
  const saved = await assistant<{ added: { code: string }[] }>('add', { things, digest: preview.digest, ...save() });
  expect(saved).toMatchObject({ saved: true, added: [{ tags }, { tags }, { tags: ['Field kit extras'] }] });
  const { code } = saved.added[0]!;
  expect(await assistant('look', { code })).toMatchObject({ tags });
  expect((await assistant('find', { tag })).things).toHaveLength(2);
  expect(await assistant('find', { tag, query: 'torch' })).toMatchObject({ things: [{ code, tags }] });
  expect(await assistant('find', { tag, query: '', places: true })).toMatchObject({ things: [{ code: saved.added[1]!.code, tags }] });
});

it('saves only the previewed tag changes once and leaves the tag event last', async () => {
  const { code } = await app.add({ name: 'Pocket radio', tags: ['Carry', 'Old'] });
  const edits = [{ code, patch: { addTags: ['Ready'], removeTags: [' old '] } }];
  const preview = await assistant<{ digest: string }>('edit', { edits });
  const expected = { edited: [{ from: { tags: ['Carry', 'Old'] }, to: { tags: ['Carry', 'Ready'] } }] };
  expect(preview).toMatchObject({ preview: true, ...expected });
  const before = await app.detail(code);
  expect(before.thing.tags).toEqual(['Carry', 'Old']);
  const approved = { edits, digest: preview.digest, ...save() };
  const saved = await assistant('edit', approved);
  expect(saved).toMatchObject({ saved: true, ...expected });
  expect(await assistant('edit', approved)).toEqual(saved);
  const after = await app.detail(code);
  expect(after.thing.tags).toEqual(['Carry', 'Ready']);
  expect(after.history).toHaveLength(before.history.length + 1);
  const undo = after.history[0]!.id;
  const look = await assistant<{ history: object[] }>('look', { code });
  expect(look.history[0]).toMatchObject({ id: undo, tagChange: { added: ['Ready'], removed: ['Old'] } });
  expect((await assistant('edit', { edits: [{ code, patch: { tags: ['Replacement'] } }], ...save() })).error).toContain('tags');
  expect((await app.send('POST', `/api/things/${code}/tags/undo`, { undo })).status).toBe(204);
  expect((await app.thing(code)).tags).toEqual(before.thing.tags);
});

it('rejects a stale tag preview and rolls back the rest of the edit', async () => {
  const { code } = await app.add({ name: 'Gauge' });
  const edits = [{ code, patch: { addTags: ['Bench'], name: 'Dial gauge' } }];
  const preview = await assistant<{ digest: string }>('edit', { edits });
  expect(preview).toMatchObject({ edited: [{ from: { tags: [], name: 'Gauge' }, to: { tags: ['Bench'], name: 'Dial gauge' } }] });
  expect((await app.send('PATCH', `/api/things/${code}`, { addTags: ['Loan'] })).ok).toBe(true);
  expect((await assistant('edit', { edits, digest: preview.digest, ...save() })).error).toContain('something changed since then');
  expect(await assistant('look', { code })).toMatchObject({ name: 'Gauge', tags: ['Loan'] });
});

it('checks the spelling shown at preview even when another item gets the tag first', async () => {
  const { code } = await app.add({ name: 'Meter' });
  const things = [{ name: 'Probe', tags: ['Lab'] }];
  const edits = [{ code, patch: { addTags: ['Lab'] } }];
  const add = await assistant<{ digest: string }>('add', { things });
  const edit = await assistant<{ digest: string }>('edit', { edits });
  await app.add({ name: 'Stand', tags: ['LAB'] });
  expect((await assistant('add', { things, digest: add.digest, ...save() })).error).toContain('something changed since then');
  expect((await assistant('edit', { edits, digest: edit.digest, ...save() })).error).toContain('something changed since then');
  expect(await assistant('edit', { edits })).toMatchObject({ edited: [{ to: { tags: ['LAB'] } }] });
});
