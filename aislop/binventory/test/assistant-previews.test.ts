import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Order, OrderInput } from '../src/shared/orders.js';
import type { Thing } from '../src/shared/types.js';
import { save, startAssistant, type Assistant } from './assistant.js';
import type { TestApp } from './helpers.js';

let app: TestApp;
let assistant: Assistant;
let close: () => Promise<void>;
let bin: Thing;
let crate: Thing;
let drill: Thing;
let clips: Thing;
beforeEach(async () => {
  ({ app, assistant, close } = await startAssistant());
  const room = await app.add({ type: 'location', name: 'Workshop' });
  bin = await app.add({ type: 'bin', name: 'Box', parent: room.id });
  crate = await app.add({ type: 'bin', name: 'Crate', parent: room.id });
  drill = await app.add({ name: 'Drill', parent: bin.id, description: 'Red' });
  clips = await app.add({ type: 'consumable', name: 'Clips', parent: bin.id, quantity: 10 });
});
afterEach(() => close());

type Preview = { digest: string; preview: boolean; note: string };
const CHANGED = 'something changed since then';

it('previews an ammo case and changes the look of a full bin without replacing it', async () => {
  const things = [{ type: 'bin', name: 'Field kit', binLook: 'ammo' }];
  expect(await assistant('add', { things })).toMatchObject({ added: [{ binLook: 'ammo' }] });
  const edits = [{ code: bin.code, patch: { binLook: 'ammo' } }];
  const preview = await assistant<Preview>('edit', { edits });
  expect(preview).toMatchObject({ edited: [{ from: { binLook: null }, to: { binLook: 'ammo' } }] });
  expect((await app.thing(bin.id)).binLook).toBeUndefined();
  await assistant('edit', { edits, digest: preview.digest, ...save() });
  expect(await assistant('look', { code: bin.code })).toMatchObject({ binLook: 'ammo', inside: 2 });
  expect((await app.search('ammo case')).map(({ id }) => id)).toContain(bin.id);
  expect((await app.thing(drill.id)).path.at(-1)).toMatchObject({ code: bin.code, binLook: 'ammo' });
  expect((await app.send('PATCH', `/api/things/${drill.code}`, { binLook: 'ammo' })).status).toBe(409);
  expect((await app.send('POST', '/api/things', { ...things[0], toolbox: { slots: 2 } })).status).toBe(409);
  const layout = [{ code: bin.code, patch: { grid: { rows: 2, columns: 2 } } }];
  expect(await assistant('edit', { edits: layout, ...save() })).toMatchObject({ edited: [{ from: { binLook: 'ammo' }, to: { binLook: null } }] });
  expect((await app.thing(bin.id)).binLook).toBeUndefined();
});

it('adds a tower, names its three drawers and stows into the middle one through the assistant', async () => {
  const organizer = Array.from({ length: 3 }, () => ({ columns: 1, height: 1 }));
  const things = [{ type: 'bin', name: 'Paper tower', organizer }];
  expect(await assistant('add', { things })).toMatchObject({ added: [{ organizer }] });
  const tower = await assistant<{ added: Thing[] }>('add', { things, ...save() });
  const place = tower.added[0]!.code;
  const drawers = ['Envelopes', 'Card stock', 'Tracing paper'].map((name, i) => ({ type: 'bin', name, drawer: 'ABC'[i] + '1' }));
  const { added } = await assistant<{ added: Thing[] }>('add', { things: drawers, place, ...save() });
  expect(added).toMatchObject(drawers);
  await assistant('move', { codes: [drill.code], to: added[1]!.code, ...save() });
  expect(await assistant('look', { code: added[1]!.code })).toMatchObject({ name: 'Card stock', drawer: 'B1', contents: [{ code: drill.code }] });
});

it('previews drawer moves and shows which drawer becomes loose before removing a row', async () => {
  const organizer = [{ columns: 8, height: 1 }];
  const edits = [{ code: bin.code, patch: { organizer } }];
  expect(await assistant('edit', { edits, ...save() })).toMatchObject({ saved: true });
  const placement = { codes: [crate.code], to: bin.code, drawer: 'A3' };
  expect(await assistant('move', { ...placement, ...save() })).toMatchObject({ moved: [{ drawer: 'A3' }] });
  expect(await assistant('look', { code: bin.code })).toMatchObject({ organizer, contents: [{ drawer: 'A3' }, {}, {}] });
  const editsAgain = [{ code: bin.code, patch: { organizer: null } }];
  expect(await assistant('edit', { edits: editsAgain })).toMatchObject({ edited: [{ loose: [{ code: crate.code, drawer: 'A3' }] }] });
  expect((await app.thing(crate.id)).drawer).toBe('A3');
});

it('sets pairing codes by name, reads the exact payload and checks edits and duplicates', async () => {
  const value = 'MT:Y.K9042C00KA0648G00';
  const attribute = { name: 'MATTER CODE', type: 'text', value };
  const edit = (value: string, keepAnyway = false) => assistant('edit', {
    edits: [{ code: drill.code, patch: { attributes: [{ ...attribute, value, keepAnyway }] } }], ...save(),
  });
  expect((await edit(value)).saved).toBe(true);
  expect(await assistant('look', { code: drill.code })).toMatchObject({ attributes: [{ name: 'Matter code', value }] });
  expect((await assistant('add', { things: [{ attributes: [{ ...attribute, value: '34970112332' }] }] })).error).toContain('already');
  expect((await edit('34970112331')).error).toContain('check');
  expect((await edit('34970112331', true)).saved).toBe(true);
});

/** Previews, lets a person do something, and saves with the digest of the preview. */
async function meanwhile(tool: string, args: object, change: () => Promise<unknown>) {
  const { digest } = await assistant<Preview>(tool, args);
  expect(digest).toMatch(/^[a-f0-9]{64}$/);
  await change();
  const approved = { ...args, digest, ...save() };
  return { approved, saved: await assistant(tool, approved) };
}

it('previews a location conversion, checks the names again, and preserves every code on save and retry', async () => {
  const shelf = await app.add({ type: 'location', name: 'Window seat' });
  const children = [];
  for (let i = 1; i <= 5; i++) children.push(await app.add({ type: 'location', name: `Level ${i}`, parent: shelf.id }));
  const levels = children.map(({ code }) => code);
  const doors = [{ from: 1, to: 2 }, { from: 3, to: 5 }];
  const args = { edits: [{ code: shelf.code, patch: { look: 'built-in', levels, doors } }] };
  const stale = await meanwhile('edit', args, () => app.send('PATCH', `/api/things/${levels[4]}`, { name: 'Top shelf' }));
  expect(stale.saved.error).toContain(CHANGED);
  const preview = await assistant<Preview>('edit', args);
  expect(preview).toMatchObject({ preview: true, edited: [{
    from: { type: 'location' },
    to: { type: 'shelf', look: 'built-in', doors, levels: levels.map((code, i) => ({ number: i + 1, code })) },
  }] });
  expect((await app.thing(shelf.code)).type).toBe('location');
  const approved = { ...args, digest: preview.digest, ...save() };
  const saved = await assistant('edit', approved);
  expect(saved.saved).toBe(true);
  expect(await assistant('edit', approved)).toEqual(saved);
  expect(await assistant('look', { code: shelf.code })).toMatchObject({ doors, contents: levels.toReversed().map((code) => ({ code })) });
});

it('adds shelves and previews changes to their doors without replacing levels', async () => {
  const doors = [{ from: 1, to: 2 }, { from: 3, to: 5 }];
  const args = { place: bin.code, things: [{ type: 'shelf', name: 'Alcove', look: 'built-in', levels: 5, doors }] };
  const preview = await assistant<Preview>('add', args);
  expect(preview).toMatchObject({ preview: true, added: [{ doors, look: 'built-in', portable: false }] });
  const { added } = await assistant<{ added: { code: string; levels: { code: string }[] }[] }>('add', { ...args, ...save(), digest: preview.digest });
  const { code, levels } = added[0]!;
  expect(levels).toHaveLength(5);
  expect(await assistant('look', { code })).toMatchObject({ doors, contents: levels });
  const edits = [{ code, patch: { look: 'wire', portable: true } }];
  const stale = await meanwhile('edit', { edits }, () => app.send('PATCH', `/api/things/${code}`, { doors: [] }));
  expect(stale.saved.error).toContain(CHANGED);
  expect(await assistant('edit', { edits, ...save() })).toMatchObject({ saved: true });
  const edit = { edits: [{ code, patch: { look: 'built-in', doors } }] };
  const before = await assistant<Preview>('edit', edit);
  expect(before).toMatchObject({ edited: [{ from: { look: 'wire', portable: true }, to: { doors, portable: false } }] });
  expect((await app.thing(code)).look).toBe('wire');
  expect(await assistant('edit', { ...edit, ...save(), digest: before.digest })).toMatchObject({ saved: true });
  expect(await assistant('look', { code })).toMatchObject({ look: 'built-in', doors, contents: levels });
});

it('saves an edit only over the values that the preview showed', async () => {
  const args = { edits: [{ code: drill.code, patch: { description: 'Blue' } }] };
  const { saved } = await meanwhile('edit', args, () => app.send('PATCH', `/api/things/${drill.code}`, { description: 'Red, repaired today' }));
  expect(saved.error).toContain(CHANGED);
  expect((await app.thing(drill.code)).description).toBe('Red, repaired today');

  const other = await meanwhile('edit', args, () => app.send('PATCH', `/api/things/${drill.code}`, { name: 'Cordless drill' }));
  expect(other.saved).toMatchObject({ saved: true, edited: [{ from: { description: 'Red, repaired today' }, to: { description: 'Blue' } }] });
  expect(await app.thing(drill.code)).toMatchObject({ name: 'Cordless drill', description: 'Blue' });
  await app.send('PATCH', `/api/things/${drill.code}`, { description: 'Green' });
  expect(await assistant('edit', other.approved)).toEqual(other.saved);
  expect((await app.thing(drill.code)).description).toBe('Green');
});

it('does not clear a restock when changing a count to a level', async () => {
  const args = { edits: [{ code: clips.code, patch: { level: 'out' } }] };
  const { saved } = await meanwhile('edit', args, () => app.act(clips.code, 'restock', { add: 5 }));
  expect(await app.thing(clips.code)).toMatchObject({ quantity: 15 });
  expect(saved.error).toContain(CHANGED);
  expect(saved.error).toContain('Preview it again');
  const fresh = await meanwhile('edit', args, () => app.send('PATCH', `/api/things/${clips.code}`, { description: 'Steel' }));
  expect(fresh.saved).toMatchObject({ saved: true, edited: [{ from: { quantity: 15 }, to: { level: 'out', quantity: null } }] });
  expect(await app.thing(clips.code)).toMatchObject({ level: 'out', quantity: null, description: 'Steel' });
});

it('checks the old level before counting and the old estimate before starting lots', async () => {
  const { code } = await app.add({ type: 'consumable', name: 'Washers', level: 'plenty' });
  const edit = (patch: object, change: object) => meanwhile('edit', { edits: [{ code, patch }] }, () => app.send('PATCH', `/api/things/${code}`, change));
  expect((await edit({ quantity: 20 }, { level: 'low' })).saved.error).toContain(CHANGED);
  expect((await app.thing(code)).level).toBe('low');
  const lots = [{ number: 'B', date: '', kind: 'expires', quantity: 20 }];
  expect((await edit({ lots }, { estimate: '>25' })).saved.error).toContain(CHANGED);
  expect(await app.thing(code)).toMatchObject({ estimate: '>25', level: 'low' });
});

it('checks lots even when the total stays the same or the old edit no longer applies', async () => {
  const { code } = clips;
  const lot = { number: 'A', date: '', kind: 'expires', quantity: 10 };
  const replace = async (number: string) => app.send('PATCH', `/api/things/${code}`, {
    version: (await app.detail(code)).version, lots: [{ ...lot, number }],
  });
  const stale = await meanwhile('edit', { edits: [{ code, patch: { level: 'out' } }] }, () => replace('A'));
  expect(stale.saved.error).toContain('Preview it again');
  const remove = await meanwhile('edit', { edits: [{ code, patch: { lots: null } }] }, () => replace('B'));
  expect(remove.saved.error).toContain(CHANGED);
  expect(await app.thing(code)).toMatchObject({ lots: [{ ...lot, number: 'B' }], quantity: 10 });
});

it('checks an unknown serial and a name that a new layout would replace', async () => {
  const serial = await meanwhile('edit', { edits: [{ code: drill.code, patch: { serialNumber: 'DR-7' } }] },
    () => app.send('PATCH', `/api/things/${drill.code}`, { serialNumber: 'Unknown' }));
  expect(serial.saved.error).toContain(CHANGED);
  expect((await app.thing(drill.code)).serialUnknown).toBe(true);
  const layout = await meanwhile('edit', { edits: [{ code: crate.code, patch: { toolbox: { slots: 2 } } }] },
    () => app.send('PATCH', `/api/things/${crate.code}`, { name: 'Bin' }));
  expect(layout.saved.error).toContain(CHANGED);
  expect((await app.thing(crate.code)).name).toBe('Bin');
});

it('checks the currency of a price before saving it', async () => {
  const url = `/api/things/${drill.code}`;
  await app.send('PATCH', url, { priceCents: 1000, currency: 'USD' });
  const args = { edits: [{ code: drill.code, patch: { priceCents: 2000 } }] };
  const { saved } = await meanwhile('edit', args, () => app.send('PATCH', url, { currency: 'EUR' }));
  expect(saved.error).toContain(CHANGED);
  expect(await app.thing(drill.code)).toMatchObject({ priceCents: 1000, currency: 'EUR' });
});

it('does not clear a later sale when moving a sold item back into a bin', async () => {
  await app.act(drill.code, 'liquidate', { state: 'sold', priceCents: 1000 });
  const { saved } = await meanwhile('move', { codes: [drill.code], to: bin.code }, async () => {
    await app.move(drill.code, crate.id);
    await app.act(drill.code, 'liquidate', { state: 'sold', priceCents: 1500 });
  });
  expect(saved.error).toContain(CHANGED);
  expect(await app.thing(drill.code)).toMatchObject({ state: 'sold', soldPriceCents: 1500 });
});

it('moves, takes and splits only from the place and the amount that the preview showed', async () => {
  const bag = await app.add({ type: 'bin', name: 'Bag' });
  const moved = await meanwhile('move', { codes: [drill.code], to: crate.code }, () => app.move(drill.code, bag.id));
  expect(moved.saved.error).toContain(CHANGED);
  expect((await app.thing(drill.code)).parent).toBe(bag.id);

  const taken = await meanwhile('stock', { changes: [{ code: clips.code, take: 8 }] }, () => app.act(clips.code, 'pick', { take: 7 }));
  expect(taken.saved.error).toContain(CHANGED);
  expect((await app.thing(clips.code)).quantity).toBe(3);

  const split = { bin: bin.code, split: { axis: 'across', cuts: [3] }, move: { Left: [clips.code] } };
  const divided = await meanwhile('split', split, () => app.move(clips.code, bag.id));
  expect(divided.saved.error).toContain(CHANGED);
  expect((await app.thing(bin.code)).split).toBeUndefined();
  expect((await meanwhile('split', split, async () => {})).saved).toMatchObject({ saved: true, moved: [{ code: clips.code, from: bag.code }] });
});

it('checks which used-up supply a delivery would refill and how it is counted', async () => {
  const order = await assistant<Order>('order', { lines: [{ description: 'Clips', quantity: 5 }], ...save() });
  const args = {
    order: order.id, line: order.lines[0]!.id, place: bin.code,
    things: [{ as: 'consumable', name: 'Clips', quantity: 2 }],
  };
  const empty = () => app.act(clips.code, 'pick', { take: 10 });
  expect((await meanwhile('receive', args, empty)).saved.error).toContain(CHANGED);
  const restocked = await meanwhile('receive', args, () => app.act(clips.code, 'restock', { add: 5 }));
  expect(restocked.saved.error).toContain(CHANGED);
  expect((await app.thing(clips.code)).quantity).toBe(5);
  await empty();
  const changed = await meanwhile('receive', args, () => app.send('PATCH', `/api/things/${clips.code}`, { level: 'out' }));
  expect(changed.saved.error).toContain(CHANGED);
  expect((await app.get<Order>(`/api/orders/${order.id}`)).lines[0]!.received).toBe(0);
  const fresh = await meanwhile('receive', args, async () => {});
  expect(fresh.saved).toMatchObject({ saved: true, received: [{ code: clips.code, level: 'plenty' }] });
});

it('receives, picks and adds only as the preview showed', async () => {
  const none = { orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null, currency: null };
  const input: OrderInput = {
    ...none, seller: 'Shop', taxMinor: null, shippingMinor: null, totalMinor: null, fees: [],
    lines: [{ description: 'Fan', quantity: 5, unitMinor: null, lineMinor: null, productId: null }],
  };
  const order = await (await app.send('POST', '/api/orders', input)).json() as Order;
  const line = order.lines[0]!.id;
  const receive = (quantity: number) => ({ order: order.id, line, place: bin.code, things: [{ as: 'consumable', name: 'Fans', quantity }] });
  const received = await meanwhile('receive', receive(2), () => assistant('receive', { ...receive(1), ...save() }));
  expect(received.saved.error).toContain(CHANGED);
  expect((await app.get<Order>(`/api/orders/${order.id}`)).lines[0]!.received).toBe(1);

  const { id } = await assistant<{ id: number }>('pick', { target: { name: 'Pack' }, items: [{ code: drill.code }], ...save() });
  const more = { target: { id }, items: [{ code: clips.code, quantity: 2 }] };
  const extended = await meanwhile('pick', more, () => assistant('pick', { list: id, change: { kind: 'rename', revision: 1, name: 'Trip' }, ...save() }));
  expect(extended.saved.error).toContain(CHANGED);

  const added = await meanwhile('add', { place: bin.code, things: [{ name: 'Jigsaw' }] }, () => app.move(bin.code, crate.id));
  expect(added.saved.error).toContain(CHANGED);
  expect(await app.search('Jigsaw')).toEqual([]);
});

it('does not take the digest of another preview, and says how to save this one', async () => {
  const things = [{ name: 'Jigsaw' }];
  const preview = await assistant<Preview>('add', { place: bin.code, things });
  expect(preview.note).toContain('repeat it with save, a key and this digest');
  expect((await assistant('add', { place: crate.code, things, digest: preview.digest, ...save() })).error).toContain(CHANGED);
  expect(await assistant('add', { place: bin.code, things, digest: preview.digest, ...save() })).toMatchObject({ saved: true });
  expect(await app.search('Jigsaw')).toHaveLength(1);
});

it('leaves a description that holds an old factory login to the app', async () => {
  const description = 'Rack server. iLO factory defaults, from its label: user name demo, password invented, DNS name example.';
  const server = await app.add({ name: 'Server', parent: bin.id, description });
  const edits = [{ code: server.code, patch: { description: 'Rack server, blue' } }];
  expect(await assistant('edit', { edits })).toEqual({ error: `The description of ${server.code} can only be changed in the app.` });
  expect((await assistant('edit', { edits, ...save() })).error).toContain('in the app');
  expect((await app.thing(server.code)).description).toBe(description);
  expect(await assistant('edit', { edits: [{ code: server.code, patch: { name: 'Lab server' } }], ...save() })).toMatchObject({ saved: true });
  expect(await app.thing(server.code)).toMatchObject({ name: 'Lab server', description });
});
