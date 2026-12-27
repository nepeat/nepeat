import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seed } from '../dev/seed.js';
import { listPlaces } from '../src/server/things.js';
import { createFirstUser } from '../src/server/users.js';
import { offeredTypes } from '../src/shared/tree.js';
import type { Thing } from '../src/shared/types.js';
import { createStorage, EMAIL, MAIN, names, startApp, type TestApp } from './helpers.js';

let app: TestApp;
let basement: Thing;
let tote: Thing;

beforeEach(async () => {
  app = await startApp();
  const house = await app.add({ type: 'location', name: 'House' });
  basement = await app.add({ type: 'location', name: 'Basement', parent: house.code });
  tote = await app.add({ type: 'bin', name: 'Hardware tote', parent: basement.code });
});
afterEach(() => app.close());

describe('codes', () => {
  it('numbers places and items separately and never reuses a code', async () => {
    const drill = await app.add({ name: 'Drill', parent: tote.code });
    expect([tote.code, drill.code]).toEqual(['BIN-003', 'ITM-0001']);

    expect((await app.send('DELETE', `/api/things/${tote.code}`)).status).toBe(409);
    await app.move(drill.code, basement.code);
    expect((await app.send('DELETE', `/api/things/${tote.code}`)).status).toBe(204);
    expect((await app.request(`/api/things/${tote.code}`)).status).toBe(404);
    expect((await app.add({ type: 'bin', name: 'New tote' })).code).toBe('BIN-004');
  });

  it('says which codes come next without reserving them', async () => {
    const next = { place: 'BIN-004', item: 'ITM-0001' };
    expect(await app.get('/api/next-codes')).toEqual(next);
    expect(await app.get('/api/next-codes')).toEqual(next);
    expect((await app.add({ type: 'location', name: 'Attic' })).code).toBe(next.place);
    expect((await app.add({ type: 'consumable', name: 'Tape' })).code).toBe(next.item);
    expect(await app.get('/api/next-codes')).toEqual({ place: 'BIN-005', item: 'ITM-0002' });
  });

  it('tells every name in use, also of what is gone, but not of what was deleted', async () => {
    const drill = await app.add({ name: 'Drill' });
    await app.add({ type: 'consumable', name: 'Drill' });
    const saw = await app.add({ name: 'Saw' });
    const sold = await app.send('POST', `/api/things/${drill.code}/liquidate`, { state: 'thrown_out' });
    expect(sold.ok).toBe(true);
    expect((await app.send('DELETE', `/api/things/${saw.code}`)).status).toBe(204);
    expect(await app.get('/api/names')).toEqual(['Basement', 'Drill', 'Hardware tote', 'House']);
  });

  it('opens labels printed from any address', async () => {
    const drill = await app.add({ name: 'Drill' });
    for (const label of [
      'https://binventory.example.com/ITM-0001',
      'http://127.0.0.1:8791/ITM-0001',
      'HTTPS://OLD-HOST.TAILNET.TS.NET:8443/itm-0001/',
      'itm-1',
      ' ITM0001 ',
    ]) {
      expect((await app.scan(label)).map((thing) => thing.code)).toEqual([drill.code]);
    }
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
    expect(await app.add({ name: ' ' })).toMatchObject({ type: 'asset', parent: null, name: 'Asset ITM-0002' });
    expect((await app.send('POST', '/api/things', { name: 'x'.repeat(201) })).status).toBe(400);
  });

  it.each([
    ['a serial number', '123-456-789'],
    ['a serial number without its dashes', '123456789'],
    ['part of a serial number', '34567'],
    ['an asset tag', 'tag-77'],
    ['words from the description', 'cordless brushless'],
    ['words in another order', 'drill cordless'],
    ['a quoted phrase', '"impact drill"'],
    ['the item code', 'itm-0001'],
  ])('finds an item by %s and shows the full path', async (_, query) => {
    await app.add({
      name: 'Impact drill',
      description: 'Brushless, cordless',
      serialNumber: '123-456-789',
      assetTag: 'TAG-77',
      parent: tote.code,
    });
    await app.add({ type: 'consumable', name: 'Cat food', parent: basement.code });
    const results = await app.search(query);
    expect(names(results)).toEqual(['Impact drill']);
    expect(names(results[0]!.path)).toEqual(['House', 'Basement', 'Hardware tote']);
  });

  it('finds bins by code and name', async () => {
    expect(names(await app.search('BIN-003'))).toEqual(['Hardware tote']);
    expect(names(await app.search('hardware'))).toEqual(['Hardware tote']);
  });

  it('treats wildcard characters as ordinary text', async () => {
    await app.add({ name: 'Drill' });
    expect(await app.search('%')).toEqual([]);
    expect(await app.search('_')).toEqual([]);
  });

  it('puts an exact serial number first', async () => {
    await app.add({ name: '555 timer' });
    await app.add({ name: 'Switch', serialNumber: '555' });
    expect(names(await app.search('555'))).toEqual(['Switch', '555 timer']);
  });
});

describe('consumables', () => {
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
    const { code } = await app.add({ type: 'consumable', name: 'Batteries', quantity: 8, parent: tote.code });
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

  it('can switch between a quantity and a level', async () => {
    const { code } = await app.add({ type: 'consumable', name: 'Duct tape' });
    await app.send('PATCH', `/api/things/${code}`, { quantity: 4 });
    expect(await app.thing(code)).toMatchObject({ quantity: 4, level: null });
    await app.send('PATCH', `/api/things/${code}`, { level: 'low' });
    expect(await app.thing(code)).toMatchObject({ quantity: null, level: 'low' });
  });
});

describe('stow, pick and liquidate', () => {
  it('does not overwrite a completed sale with a stale action', async () => {
    const { code } = await app.add({ name: 'Lamp' });
    await app.act(code, 'liquidate', { state: 'sold', priceCents: 1200 });
    for (const state of ['for_sale', 'sold', 'thrown_out']) {
      expect((await app.send('POST', `/api/things/${code}/liquidate`, { state })).status).toBe(409);
    }
    expect(await app.thing(code)).toMatchObject({ state: 'sold', soldPriceCents: 1200 });
  });

  it('sells an item for a price and takes it out of its bin', async () => {
    const { code } = await app.add({ name: 'Lamp', parent: tote.code });
    const offered = await app.act(code, 'liquidate', { state: 'for_sale' });
    expect(offered).toMatchObject({ state: 'for_sale', parent: tote.code });
    const sold = await app.act(code, 'liquidate', { state: 'sold', priceCents: 1500, on: '2026-12-20' });
    expect(sold).toMatchObject({ state: 'sold', parent: null, soldPriceCents: 1500, disposedOn: '2026-12-20' });
    const back = await app.act(code, 'move', { to: tote.code });
    expect(back).toMatchObject({ state: 'stored', soldPriceCents: null, disposedOn: null });
  });

  it('keeps a history of every step', async () => {
    const { code } = await app.add({ name: 'Lamp' });
    await app.act(code, 'move', { to: tote.code });
    await app.act(code, 'move', { to: basement.code });
    await app.act(code, 'pick', { inUse: true });
    await app.act(code, 'move', { to: tote.code });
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
    await app.upload(code, 'image/jpeg', 'fake image');
    const remove = (version: string) => app.send('DELETE', `/api/things/${code}?version=${version}`);
    expect((await remove(deleteVersion)).status).toBe(409);
    expect((await app.detail(code)).files).toHaveLength(1);
    expect(stored()).toHaveLength(1);
    expect((await remove((await app.detail(code)).deleteVersion)).status).toBe(204);
    expect(stored()).toEqual([]);
  });

  it('deletes the files together with the item', async () => {
    const { code } = await app.add({ name: 'Drill' });
    expect((await app.upload(code, 'image/jpeg', 'fake image')).status).toBe(201);
    expect(stored()).toHaveLength(1);
    expect((await app.send('DELETE', `/api/things/${code}`)).status).toBe(204);
    expect(stored()).toEqual([]);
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
  it('offers only portable bins and items inside a portable location', async () => {
    const car = await app.add({ type: 'location', portable: true, name: 'Car' });
    expect(offeredTypes(car)).toEqual(['portable bin', 'asset', 'consumable']);
    expect(offeredTypes(basement)).toContain('stationary bin');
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
      { name: 'Roadside tote', type: 'bin', portable: true, parent: car.code },
    ]);
    await db.close();
    await storage.remove();
  });
});
