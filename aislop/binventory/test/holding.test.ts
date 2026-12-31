import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openPostgres } from '../src/server/postgres.js';
import { openSqlite } from '../src/server/sqlite.js';
import type { Queries } from '../src/server/storage.js';
import { chooseThing, startMove } from '../src/shared/move.js';
import { tagged } from '../src/shared/names.js';
import type { Order } from '../src/shared/orders.js';
import type { Thing } from '../src/shared/types.js';
import { createStorage, migrationsBefore, names, SERVER, startApp, type TestApp } from './helpers.js';

/** Writes only the columns that the version before the setting knows. */
const insert = (db: Queries, code: string, type: string, parent: string | null = null) =>
  db.run(
    'INSERT INTO things (code, type, name, parent, portable, last_seen_at, created_at, quantity) VALUES (?, ?, ?, ?, 1, 1, 1, ?)',
    code,
    type,
    code,
    parent,
    type === 'consumable' ? 1 : null,
  );

it('lets the assets that already hold something keep doing so, and no others', async () => {
  const storage = await createStorage();
  const [earlier, later] = ['0006', '0007'].map((next) => migrationsBefore(next)) as [string, string];
  const open = (migrations: string) =>
    SERVER ? openPostgres(storage.env['DATABASE_URL']!, migrations) : openSqlite(join(storage.directory, 'binventory.db'), migrations);

  const before = open(earlier);
  await insert(before, 'BIN-001', 'bin');
  await insert(before, 'ITM-0001', 'asset', 'BIN-001');
  await insert(before, 'ITM-0002', 'asset', 'ITM-0001');
  await insert(before, 'ITM-0003', 'asset', 'BIN-001');
  await insert(before, 'ITM-0004', 'consumable', 'ITM-0003');

  const after = open(later);
  const holding = async () =>
    (await after.all<{ code: string }>('SELECT code FROM things WHERE holds_things = 1 ORDER BY code')).map(({ code }) => code);
  expect(await holding()).toEqual(['ITM-0001', 'ITM-0003']);

  await insert(before, 'ITM-0005', 'asset', 'BIN-001');
  expect(await holding()).toEqual(['ITM-0001', 'ITM-0003']);

  await Promise.all([before.close(), after.close()]);
  await storage.remove();
  for (const directory of [earlier, later]) rmSync(directory, { recursive: true });
});

describe('an asset', () => {
  let app: TestApp;
  let shelf: Thing;
  let server: Thing;
  let card: Thing;
  let line: string;

  beforeEach(async () => {
    app = await startApp();
    shelf = await app.add({ type: 'bin', name: 'Shelf' });
    server = await app.add({ name: 'Server', parent: shelf.id });
    card = await app.add({ name: 'Card', parent: shelf.id });
    const response = await app.send('POST', '/api/orders', {
      seller: null,
      orderNumber: null,
      purchaseDate: null,
      paymentDate: null,
      billingAddress: null,
      shippingAddress: null,
      currency: null,
      taxMinor: null,
      shippingMinor: null,
      totalMinor: null,
      fees: [],
      lines: [{ description: 'Cards', quantity: 9, unitMinor: null, lineMinor: null, productId: null }],
    });
    const order = (await response.json()) as Order;
    line = `/api/orders/${order.id}/lines/${order.lines[0]!.id}`;
  });
  afterEach(() => app.close());

  const set = (holdsThings: boolean) => app.send('PATCH', `/api/things/${server.code}`, { holdsThings });
  const inside = async () => names((await app.detail(server.code)).contents);
  const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error;

  /** Every request that can put something into the server. */
  const WAYS: Record<string, () => Promise<Response>> = {
    adding: () => app.send('POST', '/api/things', { name: 'New card', parent: server.id }),
    moving: () => app.move(card.code, server.id),
    counting: () => app.send('POST', `/api/things/${server.code}/count`, { startedAt: Date.now(), seen: [card.id] }),
    'receiving an asset': () => app.send('POST', `${line}/receive`, { as: 'asset', name: 'Ordered card', parent: server.id }),
    'receiving a consumable': () =>
      app.send('POST', `${line}/receive`, { as: 'consumable', name: 'Screws', parent: server.id, quantity: 2 }),
  };

  it('holds nothing unless that is turned on, unlike a place, and a consumable never does', async () => {
    expect(server.holdsThings).toBe(false);
    expect(shelf.holdsThings).toBe(true);
    expect((await app.add({ type: 'location', name: 'House' })).holdsThings).toBe(true);
    expect((await app.add({ name: 'Toolbox', holdsThings: true })).holdsThings).toBe(true);
    expect((await app.add({ type: 'consumable', name: 'Tape', holdsThings: true })).holdsThings).toBe(false);
  });

  it.each(Object.keys(WAYS))('refuses %s, saves nothing, and takes it once that is allowed', async (way) => {
    const refused = await WAYS[way]!();
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toBe(`Nothing goes into ${tagged(server)} unless you allow it.`);
    expect(await inside()).toEqual([]);
    expect((await app.thing(card.code)).parent).toBe(shelf.id);
    expect((await app.get<Order>(line.split('/lines/')[0]!)).lines[0]!.received).toBe(0);

    expect((await set(true)).status).toBe(200);
    expect((await WAYS[way]!()).ok).toBe(true);
    expect(await inside()).toHaveLength(1);
  });

  it('stays allowed while something is inside, and can be closed after that', async () => {
    await set(true);
    await app.move(card.code, server.id);
    const refused = await set(false);
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toBe(
      `Something is inside ${tagged(server)}. Move everything out before you turn off that things can go in it.`,
    );
    expect(await app.thing(server.code)).toMatchObject({ holdsThings: true, contentCount: 1 });

    await app.move(card.code, shelf.id);
    expect((await app.thing(server.code)).holdsThings).toBe(true);
    expect((await set(false)).status).toBe(200);
    expect((await app.move(card.code, server.id)).status).toBe(409);
  });

  it('keeps the setting when something else about it is changed', async () => {
    await set(true);
    await app.send('PATCH', `/api/things/${server.code}`, { name: 'Rack server' });
    expect(await app.thing(server.code)).toMatchObject({ name: 'Rack server', holdsThings: true });
  });

  it('checks the setting before converting an asset but keeps it on an unrelated edit', async () => {
    const { version } = await app.detail(server.code);
    await set(true);
    const edit = (patch: object) => app.send('PATCH', `/api/things/${server.code}`, { version, ...patch });
    expect((await edit({ type: 'consumable', quantity: 1 })).status).toBe(409);
    expect((await edit({ type: 'asset', name: 'Rack server' })).status).toBe(200);
    expect(await app.thing(server.code)).toMatchObject({ name: 'Rack server', holdsThings: true });
  });

  it('counts as allowed when something was put in without asking', async () => {
    await app.addOld('ITM-0900', 'Card', { parent_id: server.id });
    expect((await app.thing(server.code)).holdsThings).toBe(true);
    expect((await app.move(card.code, server.id)).status).toBe(200);
    expect((await set(false)).status).toBe(409);
  });

  it('can convert a formerly full asset after the last thing moves out', async () => {
    await app.addOld('ITM-0900', 'Card', { parent_id: server.id });
    const { version } = await app.detail(server.code);
    await app.move('ITM-0900', shelf.id);
    expect((await app.send('PATCH', `/api/things/${server.code}`, { version, type: 'consumable', quantity: 1 })).status).toBe(200);
  });

  it('is found by searching and scanning either way', async () => {
    for (const holdsThings of [false, true]) {
      await set(holdsThings);
      expect(names(await app.search('server'))).toEqual(['Server']);
      expect(names(await app.scan(server.code))).toEqual(['Server']);
    }
  });

  it('is offered as a destination in the Move flow only once it is allowed', async () => {
    const chosen = chooseThing(startMove, card);
    expect(chooseThing(chosen, server)).toMatchObject({ step: 'destination', source: { code: card.code }, problem: { allow: server.code } });
    await set(true);
    expect(chooseThing(chosen, await app.thing(server.code))).toMatchObject({ step: 'ready' });
  });
});
