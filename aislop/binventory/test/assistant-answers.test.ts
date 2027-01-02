import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Thing, ThingDetail } from '../src/shared/types.js';
import { save, startAssistant, type Assistant } from './assistant.js';
import type { TestApp } from './helpers.js';

let app: TestApp;
let assistant: Assistant;
let connect: (access?: string) => Promise<Assistant>;
let close: () => Promise<void>;
let room: Thing;
let bin: Thing;
beforeEach(async () => {
  ({ app, assistant, connect, close } = await startAssistant());
  room = await app.add({ type: 'location', name: 'Workshop' });
  bin = await app.add({ type: 'bin', name: 'Box', parent: room.id });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await close();
});

// IDs have no i, l or o, so a name with one of them never matches an ID by chance.
const found = async (query: string) => (await assistant<{ things: object[] }>('find', { query })).things;
const refusal = async (tool: string, args: object) => (await assistant(tool, args)).error;

it('marks close words in find and leaves ordinary matches alone', async () => {
  const item = await app.add({ name: 'The Hobbit' });
  expect(await found('hobit')).toMatchObject([{ code: item.code, closeMatch: 'hobbit' }]);
  expect((await found('hobbit'))[0]).not.toHaveProperty('closeMatch');
});

it('previews product and piece numbers separately, finds both, and receives by an unambiguous product code', async () => {
  const link = `https://www.amazon.com/dp/b0testas02?ref=${'a'.repeat(250)}`;
  const identifiers = ['AZ:TESTUNIT0123456789ABCDEFGH'];
  const product = { name: 'Quiet fan', partNumbers: ['087654321095', 'B0TESTAS01', 'B0TESTAS02'] };
  const args = { place: bin.code, things: [{ product: { ...product, partNumbers: ['087654321095', 'b0testas01', link] }, identifiers }] };
  const preview = await assistant<{ digest: string }>('add', args);
  expect(preview).toMatchObject({ preview: true, added: [{ product, identifiers }] });
  expect(await found(link)).toEqual([]);
  const { added: [fan] } = await assistant<{ added: Thing[] }>('add', { ...args, digest: preview.digest, ...save() });
  expect(await found(link)).toMatchObject([{ code: fan!.code }]);
  expect(await found(identifiers[0]!)).toMatchObject([{ code: fan!.code }]);
  expect(await refusal('add', args)).toContain(`same piece as ${fan!.code}`);
  expect(await refusal('add', { things: [{ name: 'Fan', serialNumber: 'X00TEST123' }] })).toContain('FNSKU');
  for (const field of ['serialNumber', 'barcode']) {
    expect(await refusal('add', { things: [{ name: 'Fan', [field]: 'AZ:TESTUNIT0123456789ABCDEFGJ' }] })).toBeTruthy();
  }

  const lines = [{ description: 'Cable', quantity: 1 }, { description: 'Fan', quantity: 4, productId: fan!.product!.id }];
  const { id } = await assistant<{ id: number }>('order', { lines, ...save() });
  const receive = { place: bin.code, order: id, productCode: link, things: [{ serialNumber: 'FAN-1' }] };
  expect(await assistant('receive', receive)).toMatchObject({ preview: true, received: [{ product, serialNumber: 'FAN-1' }] });
  const other = ['AZ:TESTUNIT0123456789ABCDEFGJ'];
  expect(await assistant('receive', { ...receive, things: [{ as: 'scan', identifiers: other }] }))
    .toMatchObject({ preview: true, received: [{ product, identifiers: other }] });
  expect(await refusal('receive', { ...receive, productCode: 'B0TESTAS03' })).toContain('one line');
  const gs1 = '(01)00087654321095(21)TESTUNIT89';
  const piece = { order: id, place: bin.code, things: [{ as: 'scan', identifiers: [gs1] }] };
  expect(await assistant('receive', { ...piece, ...save() })).toMatchObject({ arrived: 1, received: [{ product, identifiers: [gs1] }] });
  expect(await refusal('receive', piece)).toContain('same piece');
  expect(await found('010008765432109521TESTUNIT89')).toMatchObject([{ name: 'Quiet fan' }]);
});

it('matches product links in order descriptions and asks for a line ID when two fit', async () => {
  const lines = [{ description: 'Lamp https://www.amazon.com/dp/b0testas02', quantity: 1 }, { description: 'Second lamp B0TESTAS02', quantity: 1 }];
  const { id } = await assistant<{ id: number }>('order', { lines, ...save() });
  expect(await assistant('orders', { order: id })).toMatchObject({ lines: [{ description: 'Lamp B0TESTAS02' }, lines[1]] });
  const args = { order: id, place: bin.code, productCode: 'B0TESTAS02', things: [{ serialNumber: 'LAMP-1' }] };
  expect(await refusal('receive', args)).toContain('Give the line ID instead');
});

it('says what is lent, and to whom', async () => {
  const drill = await app.add({ name: 'Drill', parent: bin.id });
  const pouch = await app.add({ type: 'bin', name: 'Pouch', parent: room.id });
  await app.add({ name: 'Awl', parent: pouch.id });
  const bolts = await app.add({ type: 'consumable', name: 'Bolts', parent: bin.id, quantity: 10 });
  for (const [{ code }, more] of [[drill, { due: '2027-02-01' }], [pouch, {}], [bolts, { quantity: 4 }]] as const) {
    const { lendVersion: version } = await app.get<ThingDetail>(`/api/things/${code}`);
    expect((await app.send('POST', `/api/loans/${code}`, { version, borrower: 'Pat', ...more })).status).toBe(200);
  }
  const lent = { to: 'Pat', since: new Date().toISOString().slice(0, 10) };
  expect(await found('Drill')).toMatchObject([{ place: null, lent: { ...lent, due: '2027-02-01', home: bin.code } }]);
  expect(await assistant('look', { code: drill.code })).toMatchObject({ lent });
  expect(await found('Awl')).toMatchObject([{ lent: { ...lent, with: pouch.code } }]);
  expect(await found('Bolts')).toMatchObject([{ place: bin.code, quantity: 6, lent: { ...lent, count: 4 } }]);
  expect((await found('Box'))[0]).not.toHaveProperty('lent');
});

it('says what counts did not see where it should be', async () => {
  const lamp = await app.add({ name: 'Lamp', parent: bin.id });
  expect((await found('Lamp'))[0]).not.toHaveProperty('missing');
  await app.count(bin.code, []);
  expect(await found('Lamp')).toMatchObject([{ place: bin.code, missing: 'unverified' }]);
  await app.count(bin.code, [], Date.now() + 2000);
  expect(await assistant('look', { code: lamp.code })).toMatchObject({ missing: 'lost' });
  expect(await assistant('look', { code: bin.code })).toMatchObject({ contents: [{ code: lamp.code, missing: 'lost' }] });

  const split = { bin: bin.code, split: { axis: 'across', cuts: [3] }, move: { Left: [lamp.code] } };
  expect(await assistant('split', split)).toMatchObject({ moved: [{ code: lamp.code, wasMissing: 'lost' }] });
  expect(await assistant('stock', { changes: [{ code: lamp.code, inUse: true }] })).toMatchObject({ changed: [{ wasMissing: 'lost' }] });
  const crate = await app.add({ type: 'bin', name: 'Crate', parent: room.id });
  const { moved: [moved] } = await assistant<{ moved: object[] }>('move', { codes: [lamp.code], to: crate.code, ...save() });
  expect(moved).toMatchObject({ code: lamp.code, wasMissing: 'lost' });
  expect(moved).not.toHaveProperty('missing');
});

it('starts a new lot, and explains how when the call does not', async () => {
  const lot = (date: string, quantity: number) => ({ number: '', date, kind: 'best_by', quantity });
  const milk = await app.add({ type: 'consumable', name: 'Oat drink', parent: bin.id, food: true, lots: [lot('2027-03-01', 4)] as never });
  const change = (more: object) => ({ changes: [{ code: milk.code, ...more }] });
  expect(await refusal('stock', change({ add: 3, lot: lot('2027-06-20', 3) }))).toContain('To start one, give quantity 0 in the lot and the amount in add.');
  expect(await refusal('stock', change({ take: 1, lot: lot('2027-06-20', 3) }))).toContain('See its lots with look.');
  expect(await refusal('stock', change({ take: 1 }))).toBe(`${milk.code} is counted by lot. Give the lot too, as look shows it.`);
  expect(await refusal('stock', change({ take: 1, lot: { number: '', kind: 'best_by', quantity: 4 } }))).toContain('changes.0.lot.date: Give a month or a day');
  const saved = await assistant('stock', { ...change({ add: 3, lot: lot('2027-06-20', 0) }), ...save() });
  expect(saved).toMatchObject({ changed: [{ quantity: 7, lots: [lot('2027-03-01', 4), lot('2027-06-20', 3)] }] });
});

it('names every wrong argument and what is wrong with it, but not its value', async () => {
  const wrong = { things: [{ name: 'Desk lamp', colour: 'red' }, { name: 'Router', factoryLogin: { username: 'demo', password: 'inven\nted', hostname: '' } }] };
  const error = await refusal('add', wrong);
  expect(error).toBe('Check the arguments. things.0: Unrecognized key: "colour". things.1.factoryLogin.password: Use a single line');
  expect(await refusal('look', { code: 'the red box' })).toContain('code: That is not a code. Give one such as bin-k7f3qx');
  expect(await refusal('edit', { edits: [{ code: bin.code, patch: {} }] })).toContain('edits.0.patch: Give at least one field to change');
  expect(await refusal('stock', { changes: [{ code: bin.code, take: 0 }] })).toContain('changes.0.take: Too small');
  expect(await refusal('labels', { length: 'small', labels: [{ code: bin.code, pole: true }] })).toBe('Pole and paired labels are big only.');
  expect(await refusal('labels', { length: 75, labels: [{ code: bin.code }] })).toBe('Check the arguments. length: Give small or big');
  expect(await refusal('find', { places: true, q: 'box' })).toBe('Check the arguments. Unrecognized key: "q"');
  expect(await refusal('delete', {})).toBe('There is no such tool.');
  const looking = await connect('look');
  expect((await looking('edit', { edits: [{ code: bin.code, patch: { name: 'Case' } }] })).error).toBe('This connection is set to Read only. A person can reconnect it with Read/Write.');
});

it('says what to do about a move that does not work as asked', async () => {
  const closet = await app.add({ type: 'location', name: 'Closet', parent: room.id });
  const crate = await app.add({ type: 'bin', name: 'Crate', parent: room.id });
  const garage = await app.add({ type: 'location', name: 'Garage' });
  expect(await refusal('move', { codes: [closet.code, crate.code], to: garage.code })).toContain(`cannot move in a group. Move ${closet.code} on its own.`);
  expect(await refusal('move', { codes: [crate.code, crate.code.slice(4)], to: garage.code })).toContain('Choose each item once.');
  expect(await refusal('move', { codes: [closet.code], to: garage.code })).toContain('is stationary. Set moveStationary');
  expect(await assistant('move', { codes: [closet.code], to: garage.code, moveStationary: true })).toMatchObject({ preview: true });
});

it('names what arrives like the page for receiving, and shows what was entered', async () => {
  type Entered = { id: number; lines: { id: number }[] };
  const lines = [{ description: 'Fan 120 mm', quantity: 3 }, { description: 'Mounting clips', quantity: 8 }];
  const { id, lines: [fans, clips] } = await assistant<Entered>('order', { lines, ...save() });
  const receive = (line: number, thing: object) => assistant('receive', { order: id, line, place: bin.code, things: [thing] });
  expect(await receive(clips!.id, { as: 'consumable', quantity: 8 })).toMatchObject({ received: [{ name: 'Mounting clips', quantity: 8 }] });
  expect(await receive(fans!.id, { serialNumber: 'F-1', identifiers: ['02:00:5E:10:00:01'] }))
    .toMatchObject({ received: [{ name: 'Fan 120 mm', serialNumber: 'F-1', identifiers: ['02:00:5E:10:00:01'] }] });
  expect(await receive(fans!.id, { name: 'Quiet fan' })).toMatchObject({ received: [{ name: 'Quiet fan' }] });
  const product = { vendor: 'Example', name: 'Fan', model: 'F120' };
  expect(await receive(fans!.id, { product })).toMatchObject({ received: [{ name: 'Example Fan', product }] });
  expect(await assistant('add', { place: bin.code, things: [{ product, assetTag: 'T-9' }] })).toMatchObject({ added: [{ product, assetTag: 'T-9' }] });
});

it('shows every amount of an order, and no address', async () => {
  const amounts = { currency: 'USD', taxMinor: 210, shippingMinor: 400, fees: [{ name: 'Coupon', amountMinor: -100 }], totalMinor: 3110 };
  const order = { ...amounts, shippingAddress: '1 Invented Street', lines: [{ description: 'USB cable', quantity: 4, unitMinor: 650 }] };
  const { id, ...entered } = await assistant<{ id: number }>('order', { ...order, ...save() });
  const opened = await assistant('orders', { order: id });
  expect(entered).toMatchObject(amounts);
  expect(opened).toMatchObject(amounts);
  expect(JSON.stringify([entered, opened])).not.toContain('Invented Street');
});

it('logs what went wrong inside, without the details', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await app.db.run('ALTER TABLE pick_lists RENAME TO away');
  try {
    expect(await refusal('picks', {})).toBe('Something went wrong in binventory. Try again, and a save with the same key.');
  } finally {
    await app.db.run('ALTER TABLE away RENAME TO pick_lists');
  }
  expect(log.mock.calls).toEqual([[expect.stringContaining('The call of an assistant failed:'), expect.objectContaining({
    method: 'POST', route: '/mcp', error: expect.stringMatching(/^\w*Error$/),
    code: app.db.kind === 'postgres' ? '42P01' : 'ERR_SQLITE_ERROR',
    stack: expect.arrayContaining([expect.stringMatching(/\.[jt]s:\d+:\d+$/)]),
  })]]);
  expect(JSON.stringify(log.mock.calls)).not.toContain('pick_lists');
});
