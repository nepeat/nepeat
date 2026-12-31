import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { countQueue, difference, reviewedCount } from '../src/shared/count.js';
import type { Overview, Thing } from '../src/shared/types.js';
import { names, NOTHING, startApp, type TestApp } from './helpers.js';

let app: TestApp;
let shelf: Thing;
let tote: Thing;
let drawer: Thing;

beforeEach(async () => {
  app = await startApp();
  shelf = await app.add({ type: 'bin', portable: false, name: 'Shelf' });
  tote = await app.add({ type: 'bin', name: 'Tote', parent: shelf.id });
  drawer = await app.add({ type: 'bin', portable: false, name: 'Drawer' });
});
afterEach(() => app.close());

describe('counting a bin', () => {
  it('confirms what was seen', async () => {
    const tape = await app.add({ type: 'consumable', name: 'Duct tape', parent: tote.id });
    expect(await app.count(tote.code, [tape.id])).toEqual({ confirmed: 1, found: [], missed: [] });
    expect((await app.thing(tote.code)).lastCountedAt).not.toBeNull();
  });

  it('moves an item here when it was recorded elsewhere', async () => {
    const drill = await app.add({ name: 'Drill', parent: drawer.id });
    const result = await app.count(tote.code, [drill.id]);
    expect(result).toEqual({
      confirmed: 0,
      found: [{ id: drill.id, code: drill.code, name: 'Drill', from: drawer.id }],
      missed: [],
    });
    expect(await app.thing(drill.code)).toMatchObject({ parent: tote.id, sighting: 'seen', state: 'stored' });
  });

  it('marks a first miss unverified and a second miss lost', async () => {
    const drill = await app.add({ name: 'Drill', parent: tote.id });
    const missed = async () => (await app.count(tote.code, [])).missed;

    expect(await missed()).toEqual([{ id: drill.id, code: drill.code, name: 'Drill', sighting: 'unverified' }]);
    expect(await app.thing(drill.code)).toMatchObject({ sighting: 'unverified', parent: tote.id });
    expect(await missed()).toEqual([{ id: drill.id, code: drill.code, name: 'Drill', sighting: 'lost' }]);
    expect(await app.thing(drill.code)).toMatchObject({ sighting: 'lost', parent: tote.id });
    expect(await missed()).toEqual([]);
  });

  it('starts over once the item is seen again', async () => {
    const drill = await app.add({ name: 'Drill', parent: tote.id });
    await app.count(tote.code, []);
    await app.count(tote.code, [drill.id]);
    expect((await app.thing(drill.code)).sighting).toBe('seen');
    expect((await app.count(tote.code, [])).missed[0]?.sighting).toBe('unverified');
  });

  it('brings a lost item back when it is found in any bin', async () => {
    const drill = await app.add({ name: 'Drill', parent: tote.id });
    await app.count(tote.code, []);
    await app.count(tote.code, []);
    await app.count(drawer.code, [drill.id]);
    expect(await app.thing(drill.code)).toMatchObject({ sighting: 'seen', parent: drawer.id });
  });

  it('does not expect items that are in use or gone', async () => {
    const drill = await app.add({ name: 'Drill', parent: tote.id });
    const lamp = await app.add({ name: 'Lamp', parent: tote.id });
    await app.act(drill.code, 'pick', { inUse: true });
    await app.act(lamp.code, 'liquidate', { state: 'given_away' });
    expect((await app.count(tote.code, [])).missed).toEqual([]);
  });

  it('puts an item marked in use back when it turns up', async () => {
    const drill = await app.add({ name: 'Drill', parent: tote.id });
    await app.act(drill.code, 'pick', { inUse: true });
    expect((await app.count(tote.code, [drill.id])).found).toHaveLength(1);
    expect(await app.thing(drill.code)).toMatchObject({ state: 'stored', parent: tote.id });
  });

  it('does not miss something stowed after the count began', async () => {
    const startedAt = Date.now() - 5000;
    const late = await app.add({ name: 'Late arrival', parent: tote.id });
    expect((await app.count(tote.code, [], startedAt)).missed).toEqual([]);
    expect((await app.thing(late.code)).sighting).toBe('seen');
  });

  it('does not turn a repeated save of one count into a second miss', async () => {
    const lamp = await app.add({ name: 'Lamp', parent: tote.id });
    await app.db.run('UPDATE things SET last_seen_at = 1 WHERE id = ?', lamp.id);
    const startedAt = Date.now();
    const save = () => app.send('POST', `/api/things/${tote.code}/count`, { startedAt, seen: [] });
    expect((await save()).status).toBe(200);
    expect((await save()).status).toBe(409);
    expect((await app.thing(lamp.code)).sighting).toBe('unverified');
  });

  it('replays only the same reviewed count and still rejects a competing submission', async () => {
    const lamp = await app.add({ name: 'Lamp', parent: tote.id });
    await app.db.run('UPDATE things SET last_seen_at = 1 WHERE id = ?', lamp.id);
    const drill = await app.add({ name: 'Drill', parent: drawer.id });
    const seen = [drill.id];
    const startedAt = Date.now();
    const reviewed = reviewedCount(difference([await app.thing(lamp.id), drill], new Set(seen), tote.id, startedAt));
    const input = { startedAt, seen, reviewed };
    const key = crypto.randomUUID();
    const save = (body = input, requestId: string = key, place = tote) => app.request(`/api/things/${place.code}/count`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': requestId }, body: JSON.stringify(body),
    });
    const saved = await save();
    expect(saved.status).toBe(200);
    const result = await saved.json();
    expect(result).toMatchObject({ found: [{ id: drill.id }], missed: [{ id: lamp.id, sighting: 'unverified' }] });
    const retry = await save();
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(result);
    const changed = await save({ ...input, reviewed: {} });
    expect(changed.status).toBe(409);
    expect(await changed.text()).toContain('previous version was saved');
    expect((await save(input, key, drawer)).status).toBe(409);
    const other = await save(input, crypto.randomUUID());
    expect(other.status).toBe(409);
    expect(await other.text()).toContain('already saved since this one started');
    expect((await app.detail(tote.code)).history.filter(({ type }) => type === 'counted')).toHaveLength(1);
    expect((await app.thing(lamp.code)).sighting).toBe('unverified');
  });

  it('does not move back a ticked item that changed after the comparison', async () => {
    const lamp = await app.add({ name: 'Lamp', parent: tote.id });
    const { parent, state, sighting, lastSeenAt } = lamp;
    const count = { startedAt: Date.now(), seen: [lamp.id], reviewed: { [lamp.id]: { parent, state, sighting, lastSeenAt } } };
    await app.move(lamp.code, drawer.id);
    const response = await app.send('POST', `/api/things/${tote.code}/count`, count);
    expect(response.status).toBe(409);
    expect((await app.thing(lamp.code)).parent).toBe(drawer.id);
    expect((await app.thing(tote.code)).lastCountedAt).toBeNull();
  });

  it('preserves a later sale and accepts the revised count without the sold item', async () => {
    const lamp = await app.add({ name: 'Lamp', parent: drawer.id });
    const drill = await app.add({ name: 'Drill', parent: tote.id });
    const tape = await app.add({ name: 'Tape', parent: tote.id });
    const startedAt = Date.now() + 1000;
    const save = (seen: string[]) => app.send('POST', `/api/things/${tote.code}/count`, {
      startedAt,
      seen,
      reviewed: reviewedCount(difference([tape, drill, lamp], new Set(seen), tote.id, startedAt)),
    });
    await app.act(lamp.code, 'liquidate', { state: 'sold', priceCents: 125 });
    expect((await save([lamp.id, drill.id])).status).toBe(409);
    expect((await app.thing(tape.code)).sighting).toBe('seen');
    expect((await save([drill.id])).status).toBe(200);
    expect(await app.thing(lamp.code)).toMatchObject({ state: 'sold', soldPriceCents: 125 });
    expect((await app.thing(tape.code)).sighting).toBe('unverified');
  });

  it('never moves a portable location into a bin or an asset while counting', async () => {
    const car = await app.add({ type: 'location', portable: true, name: 'Car' });
    const box = await app.add({ name: 'Box', holdsThings: true });
    const lamp = await app.add({ name: 'Lamp', parent: drawer.id });
    for (const place of [tote, box]) {
      const response = await app.send('POST', `/api/things/${place.code}/count`, {
        startedAt: Date.now(),
        seen: [lamp.id, car.id],
      });
      expect(response.status).toBe(409);
      expect((await app.thing(place.code)).lastCountedAt).toBeNull();
      expect((await app.thing(lamp.code)).parent).toBe(drawer.id);
      expect((await app.thing(car.code)).parent).toBeNull();
    }
  });

  it('checks bins and assets inside by their label and leaves their contents alone', async () => {
    const cable = await app.add({ name: 'Cable', parent: tote.id });
    const server = await app.add({ name: 'Server', parent: shelf.id, holdsThings: true });
    const drive = await app.add({ name: 'Drive', parent: server.id });
    const before = [await app.thing(cable.code), await app.thing(drive.code)];

    expect((await app.count(shelf.code, [tote.id, server.id])).confirmed).toBe(2);
    expect(names((await app.count(shelf.code, [])).missed)).toEqual(['Server', 'Tote']);
    expect((await app.count(shelf.code, [])).missed.map(({ sighting }) => sighting)).toEqual(['lost', 'lost']);
    expect([await app.thing(cable.code), await app.thing(drive.code)]).toMatchObject(
      before.map(({ sighting, lastSeenAt }) => ({ sighting, lastSeenAt })),
    );
  });

  it('counts what is inside an asset', async () => {
    const server = await app.add({ name: 'Server', parent: shelf.id, holdsThings: true });
    const drive = await app.add({ name: 'Drive', parent: server.id });
    const spare = await app.add({ name: 'Spare drive', parent: tote.id });
    const result = await app.count(server.code, [spare.id]);
    expect(names(result.found)).toEqual(['Spare drive']);
    expect(names(result.missed)).toEqual(['Drive']);
    expect((await app.thing(spare.code)).parent).toBe(server.id);
    expect((await app.thing(drive.code)).sighting).toBe('unverified');
  });

  it('moves a bin here with its contents when it was recorded elsewhere', async () => {
    const cable = await app.add({ name: 'Cable', parent: tote.id });
    const result = await app.count(drawer.code, [tote.id]);
    expect(result.found).toEqual([{ id: tote.id, code: tote.code, name: 'Tote', from: shelf.id }]);
    expect(names((await app.thing(cable.code)).path)).toEqual(['Drawer', 'Tote']);
  });

  it('never misses a stationary bin or a car, but notices a car that is scanned', async () => {
    const garage = await app.add({ type: 'location', name: 'Garage' });
    await app.move(shelf.code, garage.id, { moveStationary: true });
    const car = await app.add({ type: 'location', portable: true, name: 'Car', parent: garage.id });
    expect((await app.count(garage.code, [])).missed).toEqual([]);
    expect(await app.count(garage.code, [car.id])).toEqual({ confirmed: 1, found: [], missed: [] });
    await app.move(car.code, null);
    expect(names((await app.count(garage.code, [car.id])).found)).toEqual(['Car']);
  });

  it('refuses the bin itself, a bin around it, a stationary bin and an unknown ID, and saves nothing', async () => {
    const drill = await app.add({ name: 'Drill', parent: drawer.id });
    for (const [id, status] of [
      [tote.id, 409],
      [shelf.id, 409],
      [drawer.id, 409],
      [NOTHING, 404],
    ] as const) {
      const response = await app.send('POST', `/api/things/${tote.code}/count`, {
        startedAt: Date.now(),
        seen: [drill.id, id],
      });
      expect(response.status).toBe(status);
    }
    expect((await app.thing(drill.code)).parent).toBe(drawer.id);
    expect((await app.thing(tote.code)).lastCountedAt).toBeNull();
  });

  it('writes the count and each difference to the history', async () => {
    const drill = await app.add({ name: 'Drill', parent: drawer.id });
    const lamp = await app.add({ name: 'Lamp', parent: tote.id });
    await app.count(tote.code, [drill.id]);
    const { history } = await app.detail(tote.code);
    expect(history.slice(0, 3)).toMatchObject([
      { type: 'counted', thing: { code: tote.code }, detail: { confirmed: 0, found: 1, missed: 1 } },
      { type: 'missed', thing: { code: lamp.code }, from: { code: tote.code }, detail: { sighting: 'unverified' } },
      { type: 'found', thing: { code: drill.code }, from: { code: drawer.code }, to: { code: tote.code } },
    ]);
  });
});

describe('choosing the next bin to count', () => {
  const place = (values: Partial<Thing>) =>
    ({ type: 'bin', countableCount: 1, lastCountedAt: null, createdAt: 0, name: '', ...values }) as Thing;

  it('puts bins that were never counted first, then the longest wait', () => {
    const queue = countQueue([
      place({ name: 'recent', lastCountedAt: 300 }),
      place({ name: 'longest', lastCountedAt: 100 }),
      place({ name: 'never' }),
    ]);
    expect(names(queue)).toEqual(['never', 'longest', 'recent']);
  });

  it('suggests only places that hold something that can go missing', async () => {
    const room = await app.add({ type: 'location', name: 'Room' });
    await app.move(shelf.code, room.id, { moveStationary: true });
    const server = await app.add({ name: 'Server', parent: shelf.id, holdsThings: true });
    await app.add({ name: 'Drive', parent: server.id });
    const { places } = await app.get<Overview>('/api/overview');
    expect(names(countQueue(places))).toEqual(['Shelf']);
  });

  it('sends Home only the first of them, in the same order and with how many there are', async () => {
    type Home = Overview & { home: { toCount: number; hasPlaces: boolean } };
    const both = async () => [await app.get<Overview>('/api/overview'), await app.get<Home>('/api/overview?home')] as const;
    const [, before] = await both();
    expect([names(before.places), before.home]).toEqual([['Shelf'], { toCount: 1, hasPlaces: true }]);

    const shelves = await app.request('/api/shelves', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Rack', parent: null, tiers: 5, count: 3 }),
    });
    expect(shelves.status).toBe(201);
    const { places: added } = await app.get<Overview>('/api/overview');
    for (const level of added.filter(({ tier }) => tier)) await app.add({ name: 'Drill', parent: level.id });
    for (let index = 1; index <= 8; index++) await app.add({ type: 'consumable', food: true, name: 'Beans', parent: (await app.add({ type: 'bin', name: `Crate ${index}` })).id, lots: [{ number: 'L1', date: '2030-01-02', kind: 'best_by', quantity: 1 }] });
    const last = await app.add({ type: 'bin', name: 'Empty crate' });
    await app.count((await both())[0].places.find(({ name }) => name === 'Crate 1')!.code, []);

    const [all, home] = await both();
    const queue = countQueue(all.places);
    expect(home.home).toEqual({ toCount: 24, hasPlaces: true });
    expect(queue).toHaveLength(24);
    expect(home.places).toHaveLength(18);
    expect(home.places).toEqual(queue.slice(0, 18));
    expect(countQueue(home.places)).toEqual(home.places);
    expect(queue.some(({ id }) => id === last.id)).toBe(false);
    expect({ ...home, places: null, home: undefined }).toEqual({ ...all, places: null, home: undefined });
  });

  it('tells Home when there is no place at all', async () => {
    const empty = await startApp();
    try {
      expect(await empty.get('/api/overview?home')).toMatchObject({ empty: true, places: [], home: { toCount: 0, hasPlaces: false } });
    } finally {
      await empty.close();
    }
  });
});
