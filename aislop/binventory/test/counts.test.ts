import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { countQueue } from '../src/shared/count.js';
import type { Overview, Thing } from '../src/shared/types.js';
import { names, startApp, type TestApp } from './helpers.js';

let app: TestApp;
let shelf: Thing;
let tote: Thing;
let drawer: Thing;

beforeEach(async () => {
  app = await startApp();
  shelf = await app.add({ type: 'bin', portable: false, name: 'Shelf' });
  tote = await app.add({ type: 'bin', name: 'Tote', parent: shelf.code });
  drawer = await app.add({ type: 'bin', portable: false, name: 'Drawer' });
});
afterEach(() => app.close());

describe('counting a bin', () => {
  it('confirms what was seen', async () => {
    const tape = await app.add({ type: 'consumable', name: 'Duct tape', parent: tote.code });
    expect(await app.count(tote.code, [tape.code])).toEqual({ confirmed: 1, found: [], missed: [] });
    expect((await app.thing(tote.code)).lastCountedAt).not.toBeNull();
  });

  it('moves an item here when it was recorded elsewhere', async () => {
    const drill = await app.add({ name: 'Drill', parent: drawer.code });
    const result = await app.count(tote.code, [drill.code]);
    expect(result).toEqual({
      confirmed: 0,
      found: [{ code: drill.code, name: 'Drill', from: drawer.code }],
      missed: [],
    });
    expect(await app.thing(drill.code)).toMatchObject({ parent: tote.code, sighting: 'seen', state: 'stored' });
  });

  it('marks a first miss unverified and a second miss lost', async () => {
    const drill = await app.add({ name: 'Drill', parent: tote.code });
    const missed = async () => (await app.count(tote.code, [])).missed;

    expect(await missed()).toEqual([{ code: drill.code, name: 'Drill', sighting: 'unverified' }]);
    expect(await app.thing(drill.code)).toMatchObject({ sighting: 'unverified', parent: tote.code });
    expect(await missed()).toEqual([{ code: drill.code, name: 'Drill', sighting: 'lost' }]);
    expect(await app.thing(drill.code)).toMatchObject({ sighting: 'lost', parent: tote.code });
    expect(await missed()).toEqual([]);
  });

  it('starts over once the item is seen again', async () => {
    const drill = await app.add({ name: 'Drill', parent: tote.code });
    await app.count(tote.code, []);
    await app.count(tote.code, [drill.code]);
    expect((await app.thing(drill.code)).sighting).toBe('seen');
    expect((await app.count(tote.code, [])).missed[0]?.sighting).toBe('unverified');
  });

  it('brings a lost item back when it is found in any bin', async () => {
    const drill = await app.add({ name: 'Drill', parent: tote.code });
    await app.count(tote.code, []);
    await app.count(tote.code, []);
    await app.count(drawer.code, [drill.code]);
    expect(await app.thing(drill.code)).toMatchObject({ sighting: 'seen', parent: drawer.code });
  });

  it('does not expect items that are in use or gone', async () => {
    const drill = await app.add({ name: 'Drill', parent: tote.code });
    const lamp = await app.add({ name: 'Lamp', parent: tote.code });
    await app.act(drill.code, 'pick', { inUse: true });
    await app.act(lamp.code, 'liquidate', { state: 'given_away' });
    expect((await app.count(tote.code, [])).missed).toEqual([]);
  });

  it('puts an item marked in use back when it turns up', async () => {
    const drill = await app.add({ name: 'Drill', parent: tote.code });
    await app.act(drill.code, 'pick', { inUse: true });
    expect((await app.count(tote.code, [drill.code])).found).toHaveLength(1);
    expect(await app.thing(drill.code)).toMatchObject({ state: 'stored', parent: tote.code });
  });

  it('does not miss something stowed after the count began', async () => {
    const startedAt = Date.now() - 5000;
    const late = await app.add({ name: 'Late arrival', parent: tote.code });
    expect((await app.count(tote.code, [], startedAt)).missed).toEqual([]);
    expect((await app.thing(late.code)).sighting).toBe('seen');
  });

  it('checks bins and assets inside by their label and leaves their contents alone', async () => {
    const cable = await app.add({ name: 'Cable', parent: tote.code });
    const server = await app.add({ name: 'Server', parent: shelf.code, holdsThings: true });
    const drive = await app.add({ name: 'Drive', parent: server.code });
    const before = [await app.thing(cable.code), await app.thing(drive.code)];

    expect((await app.count(shelf.code, [tote.code, server.code])).confirmed).toBe(2);
    expect(names((await app.count(shelf.code, [])).missed)).toEqual(['Server', 'Tote']);
    expect((await app.count(shelf.code, [])).missed.map(({ sighting }) => sighting)).toEqual(['lost', 'lost']);
    expect([await app.thing(cable.code), await app.thing(drive.code)]).toMatchObject(
      before.map(({ sighting, lastSeenAt }) => ({ sighting, lastSeenAt })),
    );
  });

  it('counts what is inside an asset', async () => {
    const server = await app.add({ name: 'Server', parent: shelf.code, holdsThings: true });
    const drive = await app.add({ name: 'Drive', parent: server.code });
    const spare = await app.add({ name: 'Spare drive', parent: tote.code });
    const result = await app.count(server.code, [spare.code]);
    expect(names(result.found)).toEqual(['Spare drive']);
    expect(names(result.missed)).toEqual(['Drive']);
    expect((await app.thing(spare.code)).parent).toBe(server.code);
    expect((await app.thing(drive.code)).sighting).toBe('unverified');
  });

  it('moves a bin here with its contents when it was recorded elsewhere', async () => {
    const cable = await app.add({ name: 'Cable', parent: tote.code });
    const result = await app.count(drawer.code, [tote.code]);
    expect(result.found).toEqual([{ code: tote.code, name: 'Tote', from: shelf.code }]);
    expect(names((await app.thing(cable.code)).path)).toEqual(['Drawer', 'Tote']);
  });

  it('never misses a stationary bin or a car, but notices a car that is scanned', async () => {
    const garage = await app.add({ type: 'location', name: 'Garage' });
    await app.move(shelf.code, garage.code, { moveStationary: true });
    const car = await app.add({ type: 'location', portable: true, name: 'Car', parent: garage.code });
    expect((await app.count(garage.code, [])).missed).toEqual([]);
    expect(await app.count(garage.code, [car.code])).toEqual({ confirmed: 1, found: [], missed: [] });
    await app.move(car.code, null);
    expect(names((await app.count(garage.code, [car.code])).found)).toEqual(['Car']);
  });

  it('refuses the bin itself, a bin around it, a stationary bin and an unknown code, and saves nothing', async () => {
    const drill = await app.add({ name: 'Drill', parent: drawer.code });
    for (const [code, status] of [
      [tote.code, 409],
      [shelf.code, 409],
      [drawer.code, 409],
      ['BIN-999', 404],
    ] as const) {
      const response = await app.send('POST', `/api/things/${tote.code}/count`, {
        startedAt: Date.now(),
        seen: [drill.code, code],
      });
      expect(response.status).toBe(status);
    }
    expect((await app.thing(drill.code)).parent).toBe(drawer.code);
    expect((await app.thing(tote.code)).lastCountedAt).toBeNull();
  });

  it('writes the count and each difference to the history', async () => {
    const drill = await app.add({ name: 'Drill', parent: drawer.code });
    const lamp = await app.add({ name: 'Lamp', parent: tote.code });
    await app.count(tote.code, [drill.code]);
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
    await app.move(shelf.code, room.code, { moveStationary: true });
    const server = await app.add({ name: 'Server', parent: shelf.code, holdsThings: true });
    await app.add({ name: 'Drive', parent: server.code });
    const { places } = await app.get<Overview>('/api/overview');
    expect(names(countQueue(places))).toEqual(['Shelf']);
  });
});
