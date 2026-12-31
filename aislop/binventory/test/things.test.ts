import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seed } from '../dev/seed.js';
import { randomId } from '../src/server/ids.js';
import { listPlaces } from '../src/server/things.js';
import { createFirstUser } from '../src/server/users.js';
import { isShortId } from '../src/shared/codes.js';
import { OUTDATED } from '../src/shared/inputs.js';
import { offeredTypes } from '../src/shared/tree.js';
import { isUnitNumberOf, unitKey } from '../src/shared/units.js';
import type { Thing } from '../src/shared/types.js';
import { createStorage, EMAIL, MAIN, names, startApp, type TestApp } from './helpers.js';
import { JPEG } from './photos.js';

/** IDs that come up next instead of random ones. */
const planned = vi.hoisted((): string[] => []);
vi.mock('../src/server/ids.js', async (original) => {
  const ids = await original<typeof import('../src/server/ids.js')>();
  return { ...ids, randomId: () => planned.shift() ?? ids.randomId() };
});

let app: TestApp;
let basement: Thing;
let tote: Thing;

beforeEach(async () => {
  app = await startApp();
  const house = await app.add({ type: 'location', name: 'House' });
  basement = await app.add({ type: 'location', name: 'Basement', parent: house.id });
  tote = await app.add({ type: 'bin', name: 'Hardware tote', parent: basement.id });
});
afterEach(() => app.close());

it('checks for nested places through assets without loading the household tree', async () => {
  const cart = await app.add({ name: 'Cart', parent: tote.id, holdsThings: true });
  const caseOnCart = await app.add({ name: 'Case', parent: cart.id, holdsThings: true });
  const box = await app.add({ type: 'bin', name: 'Small box', parent: caseOnCart.id, hideWhenEmpty: true });
  expect((await app.detail(tote.code)).hasPlaces).toBe(false);
  await app.add({ name: 'Bolts', parent: box.id });
  const all = vi.spyOn(app.db, 'all');
  expect((await app.detail(tote.code)).hasPlaces).toBe(true);
  expect(all.mock.calls.some(([sql]) => sql.includes('AND li.thing_id IS NULL'))).toBe(false);
});

describe('codes', () => {
  it('are the same long random kind of ID for everything, with a prefix that says what it is', async () => {
    const shelves = (await (await app.send('POST', '/api/shelves', { name: 'Rack', parent: basement.id, tiers: 1 })).json()) as Thing[];
    const items = [await app.add({ name: 'Drill' }), await app.add({ type: 'consumable', name: 'Tape' })];
    const things = [basement, ...shelves, tote, ...items];
    expect(things.map(({ code }) => code.slice(0, 4))).toEqual(['loc-', 'loc-', 'loc-', 'bin-', 'itm-', 'itm-']);
    for (const { id, code, oldCode } of things) {
      expect(id).toMatch(/^[a-hjkmnp-z2-9]{26}$/);
      expect([code.slice(4), oldCode]).toEqual([id.slice(0, 6), null]);
    }
  });

  it('keep the ID when the kind changes, and the old prefix still finds it', async () => {
    const { id, code } = await app.add({ type: 'bin', name: 'Corner' });
    const turned = (await (await app.send('PATCH', `/api/things/${code}`, { type: 'location' })).json()) as Thing;
    expect(turned).toMatchObject({ id, code: `loc-${id.slice(0, 6)}` });
    expect((await app.thing(code)).id).toBe(id);
    expect(names(await app.scan(code))).toEqual(['Corner']);
  });

  it('never start like one that was given out before, also not after a deletion', async () => {
    const { id, code } = await app.add({ type: 'bin', name: 'Crate' });
    expect((await app.send('DELETE', `/api/things/${code}`)).status).toBe(204);
    expect((await app.request(`/api/things/${code}`)).status).toBe(404);
    const [taken, free] = [id.slice(0, 6), 'k7f3qx'].map((start) => start.padEnd(26, 'z')) as [string, string];
    planned.push(taken, taken, free);
    expect((await app.add({ type: 'bin', name: 'New crate' })).id).toBe(free);
    expect(planned).toEqual([]);
  });

  it('never read like a word, a number or an old short code', () => {
    for (const start of ['walrus', '234567', 'b23456', 'k7f3q', 'k7f3qxy', 'k0f3qx', 'kif3qx']) expect([start, isShortId(start)]).toEqual([start, false]);
    for (let index = 0; index < 2000; index++) expect(isShortId(randomId().slice(0, 6))).toBe(true);
  });

  it('refuse to delete what still holds something', async () => {
    const drill = await app.add({ name: 'Drill', parent: tote.id });
    expect((await app.send('DELETE', `/api/things/${tote.code}`)).status).toBe(409);
    await app.move(drill.code, basement.id);
    expect((await app.send('DELETE', `/api/things/${tote.code}`)).status).toBe(204);
  });

  it('open labels printed from any address, with any prefix or the whole ID', async () => {
    const { id, code } = await app.add({ name: 'Drill' });
    const short = id.slice(0, 6);
    for (const label of [
      `https://binventory.example.com/${code}`,
      `http://127.0.0.1:8791/${code}`,
      `HTTPS://OLD-HOST.TAILNET.TS.NET:8443/${code.toUpperCase()}/`,
      `HTTPS://BINVENTORY.EXAMPLE.COM/BIN-${short.toUpperCase()}`,
      `https://binventory.example.com/${id}`,
      code,
      ` ${code.toUpperCase()} `,
      `loc-${short}`,
      `bin-${id}`,
      short,
      short.toUpperCase(),
      id,
    ]) {
      expect([label, (await app.scan(label)).map((thing) => thing.code)]).toEqual([label, [code]]);
    }
  });

  it('open labels from before the IDs for good', async () => {
    const drill = await app.addOld('ITM-0001', 'Drill');
    expect(drill).toMatchObject({ oldCode: 'ITM-0001', code: `itm-${drill.id.slice(0, 6)}` });
    for (const label of [
      'https://binventory.example.com/ITM-0001',
      'http://127.0.0.1:8791/ITM-0001',
      'HTTPS://OLD-HOST.TAILNET.TS.NET:8443/itm-0001/',
      'HTTPS://BINVENTORY.EXAMPLE.COM/I1',
      'itm-1',
      ' ITM0001 ',
    ]) {
      expect((await app.scan(label)).map((thing) => thing.code)).toEqual([drill.code]);
    }
  });

  it.each([
    ['/{old}', '/{code}'],
    ['/i7', '/{code}'],
    ['/itm-7', '/{code}'],
    ['/{CODE}', '/{code}'],
    ['/loc-{short}', '/{code}'],
    ['/{short}', '/{code}'],
    ['/{id}', '/{code}'],
    ['/i7/edit?list=low', '/{code}/edit?list=low'],
    ['/labels?codes={old},{tote}', '/labels?codes={code}%2C{tote}'],
    ['/count/b999', null],
    ['/{code}', null],
    ['/?q={old}', null],
    ['/list/low', null],
  ])('in the address %s lead to %s', async (asked, expected) => {
    const drill = await app.addOld('ITM-0007', 'Drill');
    const values: Record<string, string> = {
      old: 'ITM-0007', code: drill.code, CODE: drill.code.toUpperCase(), short: drill.id.slice(0, 6), id: drill.id, tote: tote.code,
    };
    const fill = (text: string) => text.replace(/\{(\w+)\}/g, (_, name: string) => values[name]!);
    const response = await app.request(fill(asked), { headers: { accept: 'text/html' } });
    expect(response.headers.get('location')).toBe(expected && fill(expected));
    expect(response.status).toBe(expected ? 302 : 200);
  });

  it('that a page from before the IDs still sends change nothing, and it is told to reload', async () => {
    await app.addOld('ITM-0001', 'Drill');
    const response = await app.send('POST', '/api/things', { name: 'Saw', parent: 'BIN-001' });
    expect([response.status, await response.json()]).toEqual([409, { error: OUTDATED }]);
    expect((await app.move('ITM-0001', 'BIN-001')).status).toBe(409);
    expect((await app.thing('ITM-0001')).parent).toBeNull();
  });

  it('matches a whole serial number, asset tag or barcode', async () => {
    const food = await app.add({ type: 'consumable', name: 'Cat food', barcode: '012345678905' });
    expect((await app.scan('012345678905')).map((thing) => thing.code)).toEqual([food.code]);
    expect(await app.scan('01234')).toEqual([]);
  });
});

describe('search', () => {
  it('does not even need a name to add an item', async () => {
    expect(await app.add({ name: 'Mystery box' })).toMatchObject({ type: 'asset', parent: null });
    expect(await app.add({ name: ' ' })).toMatchObject({ type: 'asset', parent: null, name: 'Asset' });
    expect((await app.send('POST', '/api/things', { name: 'x'.repeat(201) })).status).toBe(400);
  });

  it.each([
    ['a serial number', '123-406-789'],
    ['a serial number without its dashes', '123406789'],
    ['part of a serial number', '34067'],
    ['an asset tag', 'tag-77'],
    ['words from the description', 'cordless brushless'],
    ['words in another order', 'drill cordless'],
    ['a quoted phrase', '"impact drill"'],
  ])('finds an item by %s and shows the full path', async (_, query) => {
    await app.add({
      name: 'Impact drill',
      description: 'Brushless, cordless',
      serialNumber: '123-406-789',
      assetTag: 'TAG-77',
      parent: tote.id,
    });
    await app.add({ type: 'consumable', name: 'Cat food', parent: basement.id });
    const results = await app.search(query);
    expect(names(results)).toEqual(['Impact drill']);
    expect(names(results[0]!.path)).toEqual(['House', 'Basement', 'Hardware tote']);
  });

  it('finds bins by code and name', async () => {
    for (const query of [tote.code, tote.code.toUpperCase(), tote.id, `Hardware tote#${tote.id.slice(0, 6)}`]) {
      expect(names(await app.search(query))).toEqual(['Hardware tote']);
    }
    expect(names(await app.search('hardware'))).toEqual(['Hardware tote']);
  });

  it('treats wildcard characters as ordinary text', async () => {
    await app.add({ name: 'Drill' });
    expect(await app.search('%')).toEqual([]);
    expect(await app.search('_')).toEqual([]);
  });

  it('puts an exact serial number first', async () => {
    await app.add({ name: '501 timer' });
    await app.add({ name: 'Switch', serialNumber: '501' });
    expect(names(await app.search('501'))).toEqual(['Switch', '501 timer']);
  });
});

describe('a serial number that nobody can find out', () => {
  const unknown = { serialNumber: '', serialUnknown: true };

  it('is something else than one that was never filled in, also where the word was typed before', async () => {
    const [typed, old, empty] = [await app.add({ name: 'Saw', serialNumber: ' unknown' }), await app.add({ name: 'Vise' }), await app.add({ name: 'Drill' })];
    await app.db.run("UPDATE things SET serial_number = 'UNKNOWN' WHERE id = ?", old.id);
    for (const { code } of [typed, old]) {
      expect(await app.thing(code)).toMatchObject(unknown);
      await app.send('PATCH', `/api/things/${code}`, { version: (await app.detail(code)).version, description: 'Blue' });
      expect(await app.thing(code)).toMatchObject({ ...unknown, description: 'Blue' });
    }
    expect(empty).toMatchObject({ serialNumber: '', serialUnknown: false });

    await app.send('PATCH', `/api/things/${typed.code}`, { serialNumber: 'SN-9' });
    expect(await app.thing(typed.code)).toMatchObject({ serialNumber: 'SN-9', serialUnknown: false });
    await app.send('PATCH', `/api/things/${old.code}`, { serialNumber: '' });
    expect(await app.thing(old.code)).toMatchObject({ serialNumber: '', serialUnknown: false });
  });

  it('is no number, so nothing finds it and nothing else has the same one', async () => {
    const saw = await app.add({ name: 'Saw', serialNumber: 'Unknown', identifiers: ['unknown', 'MAC-1'] });
    expect(saw).toMatchObject({ ...unknown, identifiers: ['MAC-1'] });
    for (const query of ['Unknown', 'unknown', 'unkn']) {
      expect([await app.scan(query), await app.search(query)]).toEqual([[], []]);
    }
    expect(names(await app.scan('mac1'))).toEqual(['Saw']);
    expect([isUnitNumberOf('unknown', { serialNumber: 'Unknown', identifiers: ['Unknown'] }), unitKey('UNKNOWN')]).toEqual([false, '']);
    const lamp = await app.add({ name: 'Unknown lamp' });
    expect(names(await app.search('unknown'))).toEqual([lamp.name]);
  });
});

describe('consumables', () => {
  it('allows editing a total larger than one delivery', async () => {
    const { code } = await app.add({ type: 'consumable', quantity: 1_000_000 });
    const { quantity } = await app.act(code, 'restock', { add: 1 });
    expect(quantity).toBe(1_000_001);
    expect((await app.send('PATCH', `/api/things/${code}`, { quantity, name: 'Screws' })).status).toBe(200);
    expect(await app.thing(code)).toMatchObject({ quantity, name: 'Screws' });
  });

  it('refuses an open edit form that would overwrite a later pick', async () => {
    const { code } = await app.add({ type: 'consumable', name: 'Tape', quantity: 4 });
    const { version } = await app.detail(code);
    await app.act(code, 'pick', { take: 1 });
    const edit = (version: string) => app.send('PATCH', `/api/things/${code}`, { version, name: 'Rolls', quantity: 4 });
    expect((await edit(version)).status).toBe(409);
    expect(await app.thing(code)).toMatchObject({ name: 'Tape', quantity: 3 });
    expect((await edit((await app.detail(code)).version)).status).toBe(200);
  });

  it('starts as plenty unless a quantity is given', async () => {
    const zipTies = await app.add({ type: 'consumable', name: 'Zip ties' });
    const batteries = await app.add({ type: 'consumable', name: 'Batteries', quantity: 8 });
    expect(zipTies).toMatchObject({ level: 'plenty', quantity: null });
    expect(batteries).toMatchObject({ level: null, quantity: 8 });
  });

  it('takes some, never goes below zero, and can be restocked', async () => {
    const { code } = await app.add({ type: 'consumable', name: 'Batteries', quantity: 8, parent: tote.id });
    expect((await app.act(code, 'pick', { take: 3 })).quantity).toBe(5);
    expect((await app.act(code, 'pick', { take: 9 })).quantity).toBe(0);
    expect(names(await app.get<Thing[]>('/api/things?list=low'))).toEqual(['Batteries']);
    expect((await app.act(code, 'restock', { add: 12 })).quantity).toBe(12);
    const { history } = await app.detail(code);
    expect(history.map(({ type, detail }) => [type, detail])).toEqual([
      ['restocked', { add: 12, left: 12 }],
      ['picked', { take: 9, left: 0 }],
      ['picked', { take: 3, left: 5 }],
      ['added', {}],
    ]);
  });

  it('gives every change of stock a later time, so that a list knows which answer is newer', async () => {
    const { code, lastSeenAt } = await app.add({ type: 'consumable', name: 'Batteries', quantity: 8 });
    vi.spyOn(Date, 'now').mockReturnValue(lastSeenAt);
    try {
      const taken = await app.act(code, 'pick', { take: 1 });
      const added = await app.act(code, 'restock', { add: 1 });
      expect(taken.lastSeenAt).toBeGreaterThan(lastSeenAt);
      expect(added.lastSeenAt).toBeGreaterThan(taken.lastSeenAt);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('can switch between a quantity and a level', async () => {
    const { code } = await app.add({ type: 'consumable', name: 'Duct tape' });
    await app.send('PATCH', `/api/things/${code}`, { quantity: 4 });
    expect(await app.thing(code)).toMatchObject({ quantity: 4, level: null });
    await app.send('PATCH', `/api/things/${code}`, { level: 'low' });
    expect(await app.thing(code)).toMatchObject({ quantity: null, level: 'low' });
  });
});

describe('stow, pick and liquidate', () => {
  it('refuses Mark in use from a page opened before the asset became a consumable', async () => {
    const { code } = await app.add({ name: 'Tape', parent: tote.id });
    const path = `/api/things/${code}`;
    expect((await app.send('PATCH', path, { type: 'consumable', quantity: 2 })).status).toBe(200);
    expect((await app.send('POST', `${path}/pick`, { inUse: true })).status).toBe(409);
    const { thing, history } = await app.detail(code);
    expect(thing).toMatchObject({ type: 'consumable', state: 'stored', quantity: 2, parent: tote.id });
    expect(history.map((event) => event.type)).toEqual(['edited', 'added']);
    expect(history[0]?.detail.changes).toEqual([{ field: 'Kind', before: 'asset', after: 'consumable' }]);
  });

  it('requires putting an asset back before changing it to a consumable', async () => {
    const { code } = await app.add({ name: 'Tape', parent: tote.id });
    const convert = () => app.send('PATCH', `/api/things/${code}`, { type: 'consumable', level: 'low' });
    await app.act(code, 'pick', { inUse: true });
    expect((await convert()).status).toBe(409);
    expect(await app.thing(code)).toMatchObject({ type: 'asset', state: 'in_use' });
    await app.act(code, 'move', { to: tote.id });
    expect((await convert()).status).toBe(200);
    expect(await app.thing(code)).toMatchObject({ type: 'consumable', state: 'stored', level: 'low' });
  });

  it('does not undo a sale from a stale move even if there was no place before the sale', async () => {
    const unplaced = await app.add({ name: 'Lamp' });
    const sold = await app.act(unplaced.id, 'liquidate', { state: 'sold', priceCents: 1200 });
    const move = (source: Thing) => app.move(source.id, tote.id, { from: source.parent, fromState: source.state });
    expect((await move(unplaced)).status).toBe(409);
    expect(await app.thing(unplaced.id)).toMatchObject({ state: 'sold', soldPriceCents: 1200, parent: null });
    expect((await move(sold)).status).toBe(200);
  });

  it('does not overwrite a completed sale with a stale action', async () => {
    const { code } = await app.add({ name: 'Lamp' });
    await app.act(code, 'liquidate', { state: 'sold', priceCents: 1200 });
    for (const state of ['for_sale', 'sold', 'thrown_out']) {
      expect((await app.send('POST', `/api/things/${code}/liquidate`, { state })).status).toBe(409);
    }
    expect(await app.thing(code)).toMatchObject({ state: 'sold', soldPriceCents: 1200 });
  });

  it('sells an item for a price and takes it out of its bin', async () => {
    const { code } = await app.add({ name: 'Lamp', parent: tote.id });
    const offered = await app.act(code, 'liquidate', { state: 'for_sale' });
    expect(offered).toMatchObject({ state: 'for_sale', parent: tote.id });
    const sold = await app.act(code, 'liquidate', { state: 'sold', priceCents: 1500, on: '2026-12-20' });
    expect(sold).toMatchObject({ state: 'sold', parent: null, soldPriceCents: 1500, disposedOn: '2026-12-20' });
    const back = await app.act(code, 'move', { to: tote.id });
    expect(back).toMatchObject({ state: 'stored', soldPriceCents: null, disposedOn: null });
  });

  it('keeps a history of every step', async () => {
    const { code } = await app.add({ name: 'Lamp' });
    await app.act(code, 'move', { to: tote.id });
    await app.act(code, 'move', { to: basement.id });
    await app.act(code, 'pick', { inUse: true });
    await app.act(code, 'move', { to: tote.id });
    await app.act(code, 'liquidate', { state: 'thrown_out' });
    const { history } = await app.detail(code);
    expect(history.map((event) => event.type)).toEqual([
      'liquidated',
      'stowed',
      'picked',
      'moved',
      'stowed',
      'added',
    ]);
  });

  it('refuses an asset tag that is already used', async () => {
    const drill = await app.add({ name: 'Drill', assetTag: 'A-1' });
    expect((await app.send('POST', '/api/things', { name: 'Saw', assetTag: 'a-1' })).status).toBe(409);
    expect((await app.send('PATCH', `/api/things/${drill.code}`, { name: 'Big drill' })).status).toBe(200);
  });

  it('keeps places and items apart', async () => {
    const drill = await app.add({ name: 'Drill' });
    expect((await app.send('PATCH', `/api/things/${drill.code}`, { type: 'bin' })).status).toBe(409);
    expect((await app.send('POST', `/api/things/${tote.code}/pick`, { inUse: true })).status).toBe(409);
    expect((await app.send('POST', `/api/things/${tote.code}/liquidate`, { state: 'sold' })).status).toBe(409);
  });
});

describe('files', () => {
  const stored = () => {
    const directory = join(app.directory, 'files');
    return existsSync(directory) ? readdirSync(directory) : [];
  };

  it('refuses content that a browser could run and files that are too big', async () => {
    const { code } = await app.add({ name: 'Drill' });
    expect((await app.upload(code, 'text/html', '<script>alert(1)</script>')).status).toBe(415);
    expect((await app.upload(code, 'image/svg+xml', '<svg/>')).status).toBe(415);
    expect((await app.upload(code, 'image/jpeg', new Uint8Array(15 * 1024 * 1024 + 1))).status).toBe(413);
    expect(stored()).toEqual([]);
  });

  it('does not remove a new attachment from an old delete confirmation', async () => {
    const { code } = await app.add({ name: 'Lamp' });
    const { deleteVersion } = await app.detail(code);
    await app.upload(code, 'image/jpeg', JPEG);
    const remove = (version: string) => app.send('DELETE', `/api/things/${code}?version=${version}`);
    expect((await remove(deleteVersion)).status).toBe(409);
    expect((await app.detail(code)).files).toHaveLength(1);
    expect(stored()).toHaveLength(1);
    expect((await remove((await app.detail(code)).deleteVersion)).status).toBe(204);
    expect(await app.db.all('SELECT id FROM files')).toEqual([]);
    expect(stored()).toHaveLength(1);
  });

  it('deletes the files together with the item', async () => {
    const { code } = await app.add({ name: 'Drill' });
    expect((await app.upload(code, 'image/jpeg', JPEG)).status).toBe(201);
    expect((await app.upload(code, 'image/jpeg', JPEG, 'receipt')).status).toBe(201);
    const { files } = await app.detail(code);
    expect(files).toHaveLength(2);
    expect((await app.send('DELETE', `/api/things/${code}`)).status).toBe(204);
    expect((await app.request(`/api/things/${code}`)).status).toBe(404);
    for (const { id } of files) expect((await app.request(`/files/${id}`)).status).toBe(404);
    expect(stored()).toHaveLength(2);
  });

  it('needs to know the size before it accepts a file and keeps nothing when it is wrong', async () => {
    const { code } = await app.add({ name: 'Drill' });
    const send = (headers: Record<string, string>) =>
      app.request(`/api/things/${code}/files?kind=photo`, {
        method: 'POST',
        headers: { 'content-type': 'image/jpeg', ...headers },
        body: 'fake image',
      });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await send({})).status).toBe(411);
    expect((await send({ 'content-length': '4000' })).status).toBe(500);
    vi.restoreAllMocks();
    expect(stored()).toEqual([]);
    expect((await app.detail(code)).files).toEqual([]);
  });

  it('does not reach outside its directory', async () => {
    expect((await app.request('/files/..%2Fbinventory.db')).status).toBe(404);
  });
});

describe('storage', () => {
  it('undoes everything when a transaction fails', async () => {
    const failing = app.db.transaction(async (db) => {
      await db.run("UPDATE things SET name = 'changed'");
      throw new Error('stop');
    });
    await expect(failing).rejects.toThrow('stop');
    expect(names(await listPlaces(app.db))).not.toContain('changed');
  });

  it('keeps its data when it is opened again', async () => {
    const again = app.connect();
    expect(names(await listPlaces(again))).toContain('Hardware tote');
    await again.close();
  });
});

describe('vehicles', () => {
  it('offers only bins and items inside a portable location', async () => {
    const car = await app.add({ type: 'location', portable: true, name: 'Car' });
    expect(offeredTypes(car)).toEqual(['bin', 'asset', 'one-off', 'consumable', 'food']);
    expect(offeredTypes(basement)).toEqual(['location', 'shelf', 'organizer', 'bin', 'asset', 'one-off', 'consumable', 'food']);
  });

  it('keeps the car in the fake data flat', async () => {
    const storage = await createStorage();
    const db = storage.connect();
    await createFirstUser(db, { name: 'demo', emails: [EMAIL] }, MAIN.key);
    await seed(db);
    const places = await listPlaces(db);
    const car = places.find((place) => place.name === 'Car')!;
    expect(car).toMatchObject({ type: 'location', portable: true, parent: null });
    const inside = places.filter((place) => place.path.some((node) => node.code === car.code));
    expect(inside.map(({ name, type, portable, parent }) => ({ name, type, portable, parent }))).toEqual([
      { name: 'Roadside tote', type: 'bin', portable: true, parent: car.id },
    ]);
    await db.close();
    await storage.remove();
  });
});
