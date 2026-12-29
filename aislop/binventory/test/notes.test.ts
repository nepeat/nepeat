import { afterEach, beforeEach, expect, it } from 'vitest';
import { startHousehold } from '../src/server/households.js';
import { SERVER, startApp, type TestApp } from './helpers.js';

let app: TestApp;
beforeEach(async () => { app = await startApp(); });
afterEach(async () => { await app.close(); });

const warning = { text: 'Quarantine batch B14', critical: true, ai: true, model: 'example/inspector-2' };
const change = async (id: string, body: object) => (await app.send('POST', `/api/things/${id}/note`, body)).status;

it('appends a note once per selected item and undoes the whole set or none of it', async () => {
  const a = await app.add({ name: 'Drive A', notes: [warning] });
  const b = await app.add({ name: 'Drive B' });
  const note = { text: 'Recycle', critical: true };
  const submit = (input: unknown, key: string = crypto.randomUUID()) => app.request('/api/notes', {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(input),
  });
  expect((await submit({ items: [a.id, a.id], note })).status).toBe(400);
  const input = { items: [a.id, b.id], note };
  const key = crypto.randomUUID();
  const saved = await (await submit(input, key)).json();
  expect(await (await submit(input, key)).json()).toEqual(saved);
  expect((await app.thing(a.id)).notes).toMatchObject([warning, { ...note, ai: false }]);
  expect((await app.thing(b.id)).notes).toMatchObject([{ ...note, ai: false }]);
  const undo = crypto.randomUUID();
  expect((await submit(saved, undo)).status).toBe(200);
  expect((await submit(saved, undo)).status).toBe(200);
  expect((await app.thing(a.id)).notes).toEqual(a.notes);
  expect((await app.thing(b.id)).notes).toBeUndefined();
  const again = await (await submit(input)).json();
  expect(await change(b.id, { text: 'Later' })).toBe(204);
  expect((await submit(again)).status).toBe(409);
  expect((await app.thing(a.id)).notes).toMatchObject([warning, note]);
  expect((await app.thing(b.id)).notes).toMatchObject([note, { text: 'Later' }]);
});

it('keeps other notes and the description, refuses stale or foreign IDs, and undoes only the latest change', async () => {
  const drive = await app.add({ name: 'Spare drive', description: 'Blue cover', notes: [{ text: 'Spare cable' }, warning] });
  const bin = await app.add({ type: 'bin', name: 'Spare parts' });
  const { id } = drive.notes![1]!;
  expect(await change(bin.id, { id, remove: true })).toBe(409);
  expect(await change(drive.id, { id, text: 'Checked' })).toBe(204);
  expect(await change(drive.id, { id, remove: true })).toBe(409);
  const edited = await app.detail(drive.id);
  expect(edited.thing.notes).toEqual([drive.notes![0], { text: 'Checked', ai: false, critical: false, id: edited.history[0]!.id }]);
  expect(edited.history[0]!.detail).toEqual({ noteChange: 'edited' });
  expect(await change(drive.id, { undo: id })).toBe(409);
  expect(await change(drive.id, { undo: edited.history[0]!.id })).toBe(204);
  const restored = await app.thing(drive.id);
  expect(restored).toMatchObject({ description: 'Blue cover', notes: [drive.notes![0], warning] });
  expect(restored.notes![1]!.id).not.toBe(id);
  expect(await change(drive.id, { undo: restored.notes![1]!.id })).toBe(409);
  expect(await app.search('quarantine b14')).toMatchObject([{ id: drive.id }]);
  expect(await app.search('inspector-2')).toMatchObject([{ id: drive.id }]);
  expect(await change(bin.id, { text: 'Keep upright' })).toBe(204);
  const event = (await app.detail(bin.id)).history[0]!.id;
  expect(await change(bin.id, { undo: event })).toBe(204);
  expect((await app.thing(bin.id)).notes).toBeUndefined();
});

it('requires text and a model exactly for AI notes', async () => {
  const supply = await app.add({ name: 'Cotton', type: 'consumable', quantity: 5 });
  for (const invalid of [{ text: ' ' }, { text: 'Note', ai: true }, { ...warning, model: ' ' }, { ...warning, ai: false }]) {
    expect(await change(supply.id, invalid)).toBe(400);
  }
  expect(await change(supply.id, warning)).toBe(204);
  expect(await app.thing(supply.id)).toMatchObject({ quantity: 5, notes: [warning] });
});

it.skipIf(!SERVER)('does not read, find or change notes in a different home', async () => {
  const item = await app.add({ name: 'Spare drive', notes: [warning] });
  const second = await startHousehold(app.db, 'Birch', 1);
  const headers = { 'x-binventory-household': String(second), 'content-type': 'application/json' };
  expect((await app.request(`/api/things/${item.id}`, { headers })).status).toBe(404);
  expect(await (await app.request('/api/search?q=quarantine', { headers })).json()).toEqual([]);
  expect((await app.request(`/api/things/${item.id}/note`, { method: 'POST', headers, body: JSON.stringify({ text: 'Changed' }) })).status).toBe(404);
  expect((await app.thing(item.id)).notes).toEqual(item.notes);
});
