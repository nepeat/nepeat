import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { save, startAssistant, type Assistant } from './assistant.js';
import type { TestApp } from './helpers.js';

let app: TestApp;
let assistant: Assistant;
let close: () => Promise<void>;
beforeEach(async () => { ({ app, assistant, close } = await startAssistant()); });
afterEach(() => close());

it.each(['person', 'assistant'])('records only the fields changed in one edit by a household member or assistant: %s', async (who) => {
  const { id, code } = await app.add({ name: 'Radio', description: 'Blue', serialNumber: 'R-01', priceCents: 300, seller: 'Shop' });
  const patch = { name: 'Receiver', description: '', serialNumber: 'R-02', priceCents: 400, seller: 'Market', assetTag: '' };
  const submit = () => who === 'person' ? app.send('PATCH', `/api/things/${id}`, patch) : assistant('edit', { edits: [{ code, patch }], ...save() });
  await submit();
  expect(await app.thing(id)).toMatchObject(patch);
  await submit();
  const { history } = await app.detail(id);
  expect(history.map(({ type }) => type)).toEqual(['edited', 'added']);
  const changes = [
    { field: 'Name', before: 'Radio', after: 'Receiver' },
    { field: 'Description', before: 'Blue', after: '' },
    { field: 'Serial number', before: 'R-01', after: 'R-02' },
    { field: 'Price', before: '$3.00', after: '$4.00' },
    { field: 'Seller', before: 'Shop', after: 'Market' },
  ];
  expect(history[0]!.detail).toEqual({ changes });
  expect(await assistant('look', { code })).toMatchObject({ history: [{ changes }, { type: 'added' }] });
});

it('keeps factory logins, legacy login descriptions and pairing codes out of saved edit history', async () => {
  const secret = randomUUID();
  const { id } = await app.add({ name: 'Radio', description: `iLO factory defaults, ${secret}` });
  const patch = {
    name: 'Receiver', description: 'MT:EXAMPLE', factoryLogin: { username: 'test', password: secret },
    attributes: [{ name: 'UniFi setup code', type: 'text', value: 'ABc123', keepAnyway: true }],
  };
  expect((await app.send('PATCH', `/api/things/${id}`, patch)).ok).toBe(true);
  const events = JSON.stringify(await app.db.all('SELECT detail FROM events WHERE thing_id = ? ORDER BY id', id));
  expect(events).toContain('Receiver');
  for (const value of [secret, 'MT:EXAMPLE', 'ABc123']) expect(events).not.toContain(value);
});

it('does not archive private text when moving it into or out of dedicated fields', async () => {
  const password = randomUUID();
  const { id } = await app.add({ name: 'Router', description: `Setup ABc123, admin / ${password}` });
  const edit = async (body: object) => expect((await app.send('PATCH', `/api/things/${id}`, body)).ok).toBe(true);
  await edit({
    description: '', factoryLogin: { username: 'admin', password },
    attributes: [{ name: 'UniFi setup code', type: 'text', value: 'ABc123', keepAnyway: true }],
  });
  const attribute = (await app.detail(id)).attributes[0]!;
  await edit({ description: `Setup ABc123, admin / ${password}`, factoryLogin: null, attributes: [{ id: attribute.id, value: null }] });
  await edit({ description: `Setup ABc123, admin / ${password} (attic)` });
  await edit({ description: '245A4C000000-DFg345 for the attic AP' });
  const rows = await app.db.all<{ detail: string }>('SELECT detail FROM events WHERE thing_id = ? ORDER BY id', id);
  for (const value of ['ABc123', password, 'DFg345']) expect(rows.some(({ detail }) => detail.includes(value))).toBe(false);
});

it('keeps old values hidden after their dedicated fields were removed separately', async () => {
  const password = randomUUID();
  const { id } = await app.add({
    name: 'AP', description: `ABc123 / ${password}`, factoryLogin: { password },
    attributes: [{ name: 'UniFi setup code', type: 'text', value: 'ABc123', keepAnyway: true }],
  });
  const attribute = (await app.detail(id)).attributes[0]!;
  for (const body of [{ factoryLogin: null, attributes: [{ id: attribute.id, value: null }] }, { name: 'Antenna' }, { description: '' }, { description: 'Attic' }]) {
    expect((await app.send('PATCH', `/api/things/${id}`, body)).ok).toBe(true);
  }
  const rows = await app.db.all<{ detail: string }>('SELECT detail FROM events WHERE thing_id = ? ORDER BY id', id);
  for (const value of ['ABc123', password]) expect(rows.some(({ detail }) => detail.includes(value))).toBe(false);
  expect((await app.detail(id)).history[0]?.detail.changes).toEqual([{ field: 'Description', before: '', after: 'Attic' }]);
});

it('records changes of level and counting method from assistant edits just once', async () => {
  const { id, code } = await app.add({ type: 'consumable', name: 'Markers', level: 'plenty' });
  for (const patch of [{ level: 'low' }, { level: 'out' }, { quantity: 4 }]) {
    await assistant('edit', { edits: [{ code, patch }], ...save() });
  }
  expect((await app.detail(id)).history.map((event) => event.detail.changes)).toEqual([
    [{ field: 'Stock', before: 'out', after: '4' }],
    [{ field: 'Stock', before: 'low', after: 'out' }],
    [{ field: 'Stock', before: 'plenty', after: 'low' }],
    undefined,
  ]);
});

it('shows ordinary numeric serial changes', async () => {
  const { id } = await app.add({ name: 'Switch', serialNumber: '12345678901' });
  expect((await app.send('PATCH', `/api/things/${id}`, { serialNumber: '12345678902' })).ok).toBe(true);
  expect((await app.detail(id)).history[0]?.detail.changes).toEqual([
    { field: 'Serial number', before: '12345678901', after: '12345678902' },
  ]);
});
