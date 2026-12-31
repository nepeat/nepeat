import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chooseThing, moveQuestion, reportProblem, startMove, unknownCode, type MoveFlow } from '../src/shared/move.js';
import { tagged } from '../src/shared/names.js';
import { movePlaces } from '../src/shared/tree.js';
import type { Thing } from '../src/shared/types.js';
import { names, NOTHING, startApp, type TestApp } from './helpers.js';

let app: TestApp;
let house: Thing;
let garage: Thing;
let shelf: Thing;
let tote: Thing;
let car: Thing;
let server: Thing;

beforeEach(async () => {
  app = await startApp();
  house = await app.add({ type: 'location', name: 'House' });
  garage = await app.add({ type: 'location', name: 'Garage', parent: house.id });
  shelf = await app.add({ type: 'bin', portable: false, name: 'Shelf', parent: garage.id, elevation: 'U20' });
  tote = await app.add({ type: 'bin', name: 'Tote', parent: shelf.id });
  car = await app.add({ type: 'location', portable: true, name: 'Car' });
  server = await app.add({ name: 'Server', parent: shelf.id, holdsThings: true });
});
afterEach(() => app.close());

const pathOf = async (code: string) => names((await app.thing(code)).path);

describe('moving several things together', () => {
  const review = ({ id, path, state, sighting, lastSeenAt }: Thing) =>
    ({ id, path: path.map((place) => place.id), state, sighting, lastSeenAt });
  const send = (things: Thing[], to: Thing, key = crypto.randomUUID()) => app.request('/api/moves', {
    method: 'POST',
    headers: { 'idempotency-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ items: things.map(review), to: review(to) }),
  });

  it('moves once, keeps children inside and records one entry per selection', async () => {
    const cable = await app.add({ name: 'Cable' });
    const lamp = await app.add({ name: 'Lamp', parent: tote.id });
    const key = crypto.randomUUID();
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await send([tote, cable], car, key)).status).toBe(204);
    }
    expect(await pathOf(lamp.id)).toEqual(['Car', 'Tote']);
    expect(await pathOf(cable.id)).toEqual(['Car']);
    expect((await app.detail(car.id)).history.map(({ type }) => type)).toEqual(['stowed', 'moved', 'added']);
  });

  it('leaves every item alone after a move, count or change of destination elsewhere', async () => {
    const cable = await app.add({ name: 'Cable', parent: garage.id });
    await app.move(cable.code, house.id);
    expect((await send([server, cable], car)).status).toBe(409);
    await app.move(cable.code, garage.id);
    expect((await send([server, cable], car)).status).toBe(409);
    await app.move(tote.id, house.id);
    expect((await send([server], tote)).status).toBe(409);
    expect(await pathOf(server.id)).toEqual(['House', 'Garage', 'Shelf']);
  });

  it('rejects duplicates, a parent and child, cycles, stationary places and items that are gone', async () => {
    const card = await app.add({ name: 'Card', parent: server.id });
    const holder = await app.add({ name: 'Sleeve', type: 'bin', parent: server.id });
    expect((await send([server, server], car)).status).toBe(400);
    for (const invalid of [[server, card], [shelf], [garage], [car]]) {
      expect((await send(invalid, house)).status).toBe(409);
    }
    expect((await send([server], holder)).status).toBe(409);
    expect((await send([tote], card)).status).toBe(409);
    const gone = await app.act(card.code, 'liquidate', { state: 'sold' });
    expect((await send([gone], car)).status).toBe(409);
  });
});

describe('portable and stationary', () => {
  it('makes locations stationary and bins portable unless told otherwise', () => {
    expect([house, shelf, tote, car].map((thing) => thing.portable)).toEqual([false, false, true, true]);
  });

  it('moves a portable bin with everything inside it', async () => {
    const pouch = await app.add({ type: 'bin', name: 'Pouch', parent: tote.id });
    const cable = await app.add({ name: 'Cable', parent: pouch.id });
    expect(await pathOf(cable.code)).toEqual(['House', 'Garage', 'Shelf', 'Tote', 'Pouch']);
    expect((await app.move(tote.code, house.id)).status).toBe(200);
    expect(await pathOf(cable.code)).toEqual(['House', 'Tote', 'Pouch']);
  });

  it('refuses a stationary bin unless it is moved on purpose', async () => {
    const refused = await app.move(shelf.code, house.id);
    expect(refused.status).toBe(409);
    expect(await pathOf(shelf.code)).toEqual(['House', 'Garage']);
    expect((await app.move(shelf.code, house.id, { moveStationary: true })).status).toBe(200);
    expect(await pathOf(tote.code)).toEqual(['House', 'Shelf']);
  });

  it('moves a car with its contents into the garage and back to the top level', async () => {
    const roadside = await app.add({ type: 'bin', name: 'Roadside tote', parent: car.id });
    const flares = await app.add({ type: 'consumable', name: 'Flares', parent: roadside.id });
    expect(await pathOf(flares.code)).toEqual(['Car', 'Roadside tote']);

    expect((await app.move(car.code, garage.id)).status).toBe(200);
    expect(await pathOf(flares.code)).toEqual(['House', 'Garage', 'Car', 'Roadside tote']);

    expect((await app.move(car.code, null)).status).toBe(200);
    expect(await pathOf(flares.code)).toEqual(['Car', 'Roadside tote']);
  });

  it('accepts a car as the destination', async () => {
    expect((await app.move(tote.code, car.id)).status).toBe(200);
    expect(await pathOf(tote.code)).toEqual(['Car']);
  });
});

describe('assets that hold things', () => {
  it('holds an asset and a portable bin, and takes them along', async () => {
    const drive = await app.add({ name: 'Drive', parent: tote.id, serialNumber: 'ZX8-000451' });
    expect((await app.move(drive.code, server.id)).status).toBe(200);
    expect((await app.move(tote.code, server.id)).status).toBe(200);
    expect(await pathOf(drive.code)).toEqual(['House', 'Garage', 'Shelf', 'Server']);

    await app.move(server.code, car.id);
    expect(await pathOf(drive.code)).toEqual(['Car', 'Server']);
    expect(names((await app.search('000451'))[0]!.path)).toEqual(['Car', 'Server']);
  });

  it('refuses a consumable or something sold as the destination', async () => {
    const tape = await app.add({ type: 'consumable', name: 'Tape', parent: tote.id });
    expect((await app.move(server.code, tape.id)).status).toBe(409);
    const lamp = await app.add({ name: 'Lamp' });
    await app.act(lamp.code, 'liquidate', { state: 'sold' });
    expect((await app.move(tote.code, lamp.id)).status).toBe(409);
  });

  it('refuses to sell or remove an asset while something is inside', async () => {
    const drive = await app.add({ name: 'Drive', parent: server.id });
    expect((await app.send('POST', `/api/things/${server.code}/liquidate`, { state: 'sold' })).status).toBe(409);
    expect((await app.send('DELETE', `/api/things/${server.code}`)).status).toBe(409);
    expect((await app.thing(drive.code)).parent).toBe(server.id);
  });
});

describe('moves that are refused', () => {
  it('keeps a location out of a bin or asset when adding or changing a type', async () => {
    const changeType = (thing: Thing, type: string) => app.send('PATCH', `/api/things/${thing.code}`, { type });
    for (const parent of [tote, server]) {
      const response = await app.send('POST', '/api/things', { type: 'location', name: 'Room', parent: parent.id });
      expect(response.status).toBe(409);
      const bin = await app.add({ type: 'bin', name: 'Crate', parent: parent.id });
      expect((await changeType(bin, 'location')).status).toBe(409);
      expect((await app.thing(bin.code)).type).toBe('bin');
    }
    expect((await changeType(house, 'bin')).status).toBe(409);
    expect((await changeType(garage, 'bin')).status).toBe(200);
    expect((await changeType(garage, 'location')).status).toBe(200);
  });

  it('does not move a place from a different parent than the one shown', async () => {
    await app.move(tote.code, car.id);
    expect((await app.move(tote.code, garage.id, { from: shelf.id })).status).toBe(409);
    expect(await pathOf(tote.code)).toEqual(['Car']);
    expect((await app.move(tote.code, null, { from: car.id })).status).toBe(200);
    expect((await app.move(tote.code, house.id, { from: null })).status).toBe(200);
  });

  it('refuses a move into itself or its own contents', async () => {
    const pouch = await app.add({ type: 'bin', name: 'Pouch', parent: tote.id });
    const drive = await app.add({ name: 'Drive', parent: server.id });
    for (const [source, target] of [
      [tote, tote],
      [tote, pouch],
      [server, drive],
      [car, car],
    ] as const) {
      expect((await app.move(source.code, target.id)).status).toBe(409);
    }
    expect((await app.move(house.code, pouch.id, { moveStationary: true })).status).toBe(409);
    expect(await pathOf(pouch.code)).toEqual(['House', 'Garage', 'Shelf', 'Tote']);
  });

  it('keeps a location out of a bin and an asset, also when it is moved on purpose', async () => {
    const crate = await app.add({ type: 'bin', name: 'Crate' });
    const rack = await app.add({ name: 'Rack', holdsThings: true });
    for (const [source, target, kind] of [
      [garage, crate, 'a bin'],
      [garage, rack, 'an asset'],
      [car, crate, 'a bin'],
      [car, rack, 'an asset'],
    ] as const) {
      const response = await app.move(source.code, target.id, { moveStationary: true });
      expect([response.status, await response.json()]).toEqual([409, { error: `${tagged(source)} is a location and cannot go into ${kind}.` }]);
    }
    expect([await pathOf(garage.code), await pathOf(car.code)]).toEqual([['House'], []]);
    expect((await app.move(garage.code, car.id, { moveStationary: true })).status).toBe(200);
  });

  it('says so and changes nothing when it is already there', async () => {
    const before = await app.detail(tote.code);
    const response = await app.move(tote.code, shelf.id);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: `${tagged(tote)} is already in ${tagged(shelf)}.` });
    const after = await app.detail(tote.code);
    expect(after.thing).toEqual(before.thing);
    expect(after.history).toEqual(before.history);
    expect((await app.move(car.code, null)).status).toBe(409);
  });

  it('confirms a bin that was missing when it is moved to its recorded place', async () => {
    await app.count(shelf.code, [server.id]);
    expect((await app.thing(tote.code)).sighting).toBe('unverified');
    expect((await app.move(tote.code, shelf.id)).status).toBe(200);
    expect((await app.thing(tote.code)).sighting).toBe('seen');
  });

  it('keeps items off the top level', async () => {
    expect((await app.move(server.code, null)).status).toBe(409);
  });

  it('refuses codes that do not exist', async () => {
    for (const code of ['BIN-999', NOTHING, 'bin-n4th2n']) expect((await app.move(code, house.id)).status).toBe(404);
    expect((await app.move(tote.code, NOTHING)).status).toBe(404);
    expect((await app.thing(tote.code)).parent).toBe(shelf.id);
  });

  it('records where it came from and where it went', async () => {
    await app.move(tote.code, car.id);
    expect((await app.detail(tote.code)).history[0]).toMatchObject({
      type: 'moved',
      actor: 'demo',
      from: { code: shelf.code, name: 'Shelf' },
      to: { code: car.code, name: 'Car' },
    });
  });
});

describe('putting a place back after a move', () => {
  const undo = (code: string, movedAt: number) => app.send('POST', `/api/things/${code}/move/undo`, { movedAt });
  const moveAt = async (code: string, to: string | null) => ((await (await app.move(code, to)).json()) as Thing).lastSeenAt;

  it('puts it back with everything in it, as unverified as it was, and tells the history', async () => {
    const pouch = await app.add({ type: 'bin', name: 'Pouch', parent: tote.id });
    await app.count(shelf.code, [server.id]);
    const before = await app.thing(tote.code);
    expect(before.sighting).toBe('unverified');

    const movedAt = await moveAt(tote.code, null);
    expect(await app.thing(tote.code)).toMatchObject({ parent: null, sighting: 'seen' });
    expect((await undo(tote.code, movedAt)).status).toBe(200);
    expect(await app.thing(tote.code)).toEqual(before);
    expect(await pathOf(pouch.code)).toEqual(['House', 'Garage', 'Shelf', 'Tote']);
    expect((await app.detail(tote.code)).history.slice(0, 2)).toMatchObject([
      { type: 'moved', from: null, to: { name: 'Shelf' } },
      { type: 'moved', from: { name: 'Shelf' }, to: null },
    ]);
  });

  it('puts a stationary place back, which stays stationary', async () => {
    const before = await app.thing(shelf.code);
    const moved = (await (await app.move(shelf.code, null, { moveStationary: true })).json()) as Thing;
    expect(moved).toMatchObject({ parent: null, portable: false });
    expect((await undo(shelf.code, moved.lastSeenAt)).status).toBe(200);
    expect(await app.thing(shelf.code)).toEqual(before);
  });

  it('puts a place back at the top level', async () => {
    const movedAt = await moveAt(car.code, garage.id);
    expect((await undo(car.code, movedAt)).status).toBe(200);
    expect((await app.thing(car.code)).parent).toBeNull();
  });

  it('undoes a sighting in the same place, but never over a later confirmation', async () => {
    await app.count(shelf.code, [server.id]);
    const before = await app.thing(tote.code);
    const confirmed = await moveAt(tote.code, shelf.id);
    expect((await undo(tote.code, confirmed)).status).toBe(200);
    expect(await app.thing(tote.code)).toEqual(before);

    const moved = await moveAt(tote.code, car.id);
    await app.count(car.code, [tote.id]);
    expect((await undo(tote.code, moved)).status).toBe(409);
    expect(await pathOf(tote.code)).toEqual(['Car']);
  });

  it('distinguishes moves and confirmations made in the same millisecond', async () => {
    const time = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      const first = await moveAt(tote.code, car.id);
      const second = await moveAt(tote.code, garage.id);
      expect((await undo(tote.code, first)).status).toBe(409);
      await app.count(garage.code, [tote.id]);
      expect((await undo(tote.code, second)).status).toBe(409);
    } finally {
      time.mockRestore();
    }
  });

  it('puts a place back into an asset that allows nothing new', async () => {
    await app.db.run('UPDATE things SET parent_id = ? WHERE id = ?', server.id, tote.id);
    await app.db.run('UPDATE things SET holds_things = 0 WHERE id = ?', server.id);
    const movedAt = await moveAt(tote.code, car.id);
    expect((await app.move(tote.code, server.id)).status).toBe(409);
    expect((await undo(tote.code, movedAt)).status).toBe(200);
    expect(await pathOf(tote.code)).toEqual(['House', 'Garage', 'Shelf', 'Server']);
  });

  it('is refused a second time, for another move and after a count', async () => {
    const first = await moveAt(tote.code, car.id);
    expect((await undo(tote.code, first + 1)).status).toBe(409);
    expect((await undo(tote.code, first)).status).toBe(200);
    expect((await undo(tote.code, first)).status).toBe(409);

    const second = await moveAt(tote.code, car.id);
    await app.count(car.code, []);
    const refused = await undo(tote.code, second);
    expect(await refused.json()).toEqual({ error: `${tagged(tote)} was moved or counted again since then.` });
    expect(await pathOf(tote.code)).toEqual(['Car']);
  });

  it('is refused when its old place is gone, or inside of it by now', async () => {
    const crate = await app.add({ type: 'bin', name: 'Crate', parent: garage.id });
    const pouch = await app.add({ type: 'bin', name: 'Pouch', parent: crate.id });
    const movedAt = await moveAt(pouch.code, car.id);
    await app.move(crate.code, pouch.id);
    expect((await undo(pouch.code, movedAt)).status).toBe(409);
    await app.move(crate.code, garage.id);
    await app.request(`/api/things/${crate.code}`, { method: 'DELETE' });
    expect((await undo(pouch.code, movedAt)).status).toBe(404);
    expect(await pathOf(pouch.code)).toEqual(['Car']);
  });

  describe('with legacy history lacking item state', () => {
    it('is only for locations and bins', async () => {
      const movedAt = await moveAt(server.code, car.id);
      await app.db.run("UPDATE events SET detail = '{}' WHERE thing_id = ? AND type = 'moved'", server.id);
      expect((await undo(server.code, movedAt)).status).toBe(409);
    });
  });

  it('takes an item back to its compartment and previous state, but not over a new move', async () => {
    const box = await app.add({ type: 'bin', name: 'Parts tray', grid: { columns: 2, rows: 2 } });
    const item = await app.add({ name: 'Meter', parent: box.id, compartment: 'B2' });
    const before = await app.act(item.id, 'pick', { inUse: true });
    const first = await moveAt(item.code, car.id);
    expect((await undo(item.code, first)).status).toBe(200);
    expect(await app.thing(item.code)).toEqual(before);
    const next = await moveAt(item.code, car.id);
    await app.move(item.id, tote.id);
    expect((await undo(item.code, next)).status).toBe(409);
    expect((await app.thing(item.code)).parent).toBe(tote.id);
  });

  it('can undo stowing an unplaced or sold item without losing the sale details', async () => {
    const item = await app.add({ name: 'Adapter' });
    const first = await moveAt(item.id, car.id);
    expect((await undo(item.id, first)).status).toBe(200);
    expect(await app.thing(item.id)).toEqual(item);
    const sold = await app.act(item.id, 'liquidate', { state: 'sold', priceCents: 2500, currency: 'EUR' });
    const next = await moveAt(item.id, car.id);
    expect((await undo(item.id, next)).status).toBe(200);
    expect(await app.thing(item.id)).toEqual(sold);
  });

  it('only undoes the latest disposal and rechecks the old place', async () => {
    const box = await app.add({ type: 'bin', name: 'Parts tray', grid: { columns: 2, rows: 2 } });
    const item = await app.add({ name: 'Meter', parent: box.id, compartment: 'B2' });
    const before = await app.act(item.id, 'liquidate', { state: 'for_sale' });
    const give = async () => {
      await app.act(item.id, 'liquidate', { state: 'given_away' });
      return (await app.detail(item.id)).history[0]!.id;
    };
    const takeBack = (event: number) => app.send('POST', `/api/things/${item.id}/liquidate/undo`, { event });
    const first = await give();
    expect((await takeBack(first)).status).toBe(204);
    expect(await app.thing(item.id)).toEqual(before);
    const next = await give();
    expect((await takeBack(first)).status).toBe(409);
    expect((await app.send('DELETE', `/api/things/${box.id}`)).status).toBe(204);
    expect((await takeBack(next)).status).toBe(404);
    expect(await app.thing(item.id)).toMatchObject({ parent: null, state: 'given_away' });
  });
});

describe('a list of places after a move that is not saved yet', () => {
  it('is the list that the server gives after it', async () => {
    await app.add({ type: 'bin', name: 'Pouch', parent: tote.id });
    const places = async () => (await app.get<{ places: Thing[] }>('/api/overview')).places;
    for (const [thing, to] of [[tote, car.id], [car, garage.id], [tote, null]] as const) {
      const expected = movePlaces(await places(), new Map([[thing.id, to]]));
      await app.move(thing.code, to);
      const shown = (list: Thing[]) => list.map(({ code, path, contentCount }) => [code, names(path), contentCount]);
      expect(shown(expected)).toEqual(shown(await places()));
    }
  });
});

describe('the Move flow', () => {
  const scan = async (flow: MoveFlow, code: string): Promise<MoveFlow> => {
    const [match] = await app.scan(code);
    return match ? chooseThing(flow, match) : reportProblem(flow, unknownCode(code));
  };

  it('goes from source to destination', async () => {
    const chosen = await scan(startMove, tote.code);
    expect(chosen).toMatchObject({ step: 'destination', source: { code: tote.code }, problem: null });
    const ready = await scan(chosen, 'https://old-host.example.com/' + server.code);
    expect(ready).toMatchObject({ step: 'ready', destination: { code: server.code } });
  });

  it('stays on the source step after an unknown code', async () => {
    const flow = await scan(startMove, 'BIN-999');
    expect(flow).toEqual({ step: 'source', problem: { text: 'Nothing has the code BIN-999. Scan again.' } });
    expect(await scan(flow, tote.code)).toMatchObject({ step: 'destination', problem: null });
  });

  it('keeps the source after an unknown destination', async () => {
    const flow = await scan(await scan(startMove, tote.code), 'nonsense');
    expect(flow).toMatchObject({ step: 'destination', source: { code: tote.code } });
    expect(flow).toHaveProperty('problem.text', 'Nothing has the code nonsense. Scan again.');
    expect(await scan(flow, car.code)).toMatchObject({ step: 'ready' });
  });

  it('takes a stationary source, and has a question for it before it moves', async () => {
    const flow = await scan(await scan(startMove, shelf.code), house.code);
    expect(flow).toMatchObject({ step: 'ready', source: { code: shelf.code }, destination: { code: house.code } });
    expect(moveQuestion(garage, car)).toBe(`${tagged(garage)} is stationary. Move it to ${tagged(car)}?`);
    expect(moveQuestion(garage, null)).toBe(`${tagged(garage)} is stationary. Move it out of ${tagged(house)}?`);
    expect(moveQuestion(shelf, house)).toBeNull();
    expect(moveQuestion(shelf, null)).toBeNull();
    expect(moveQuestion(car, garage)).toBeNull();
    expect(moveQuestion(tote, house)).toBeNull();
  });

  it('keeps the source when the destination is itself or already its place', async () => {
    const chosen = await scan(startMove, tote.code);
    for (const code of [tote.code, shelf.code]) {
      const flow = await scan(chosen, code);
      expect(flow).toMatchObject({ step: 'destination', source: { code: tote.code } });
      expect(flow).toHaveProperty('problem.text');
    }
  });

  it('lets a car go to the top level but not a loose item', async () => {
    await app.move(car.code, garage.id);
    expect(chooseThing(await scan(startMove, car.code), null)).toMatchObject({ step: 'ready', destination: null });
    expect(chooseThing(await scan(startMove, server.code), null)).toMatchObject({ step: 'destination' });
  });
});
