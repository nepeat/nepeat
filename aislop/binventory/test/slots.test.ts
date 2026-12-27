import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as ids from '../src/server/ids.js';
import { fullName, tagged } from '../src/shared/names.js';
import { slotsOf, splitPlan, type Split } from '../src/shared/slots.js';
import { movePlaces, nestsIn } from '../src/shared/tree.js';
import type { Overview, Thing } from '../src/shared/types.js';
import { names, startApp, type TestApp } from './helpers.js';

const halves: Split = { axis: 'across', cuts: [3] };
const thirds: Split = { axis: 'across', cuts: [2, 4] };
const deep: Split = { axis: 'deep', cuts: [2] };
const seven: Split = { axis: 'deep', steps: 7, cuts: [1, 2, 3, 4, 5, 6] };

it('places dividers from the left or the front without rounding the remaining spaces', () => {
  const sizes = (split: Split) => slotsOf(split).map(({ span }) => span);
  expect(sizes(halves)).toEqual([3, 3]);
  expect(sizes(thirds)).toEqual([2, 2, 2]);
  expect(sizes(deep)).toEqual([2, 4]);
  expect(sizes({ ...halves, cuts: [4] })).toEqual([4, 2]);
  expect(sizes({ ...halves, cuts: [2, 3, 4] })).toEqual([2, 1, 1, 2]);
  expect(sizes({ ...seven, cuts: [1, 4, 6] })).toEqual([1, 3, 2, 1]);
});

it('keeps the place of a numbered slot whichever dividers come or go', () => {
  const layouts = Array.from({ length: 63 }, (_, index) => ({ ...seven, cuts: seven.cuts.filter((cut) => (index + 1) & (1 << (cut - 1))) }));
  const placesOf = (split: Split) => {
    let end = 0;
    return slotsOf(split).map(({ position, span }) => ({ position, start: end, end: (end += span) }));
  };
  const wrong: unknown[] = [];
  for (const before of layouts) {
    const slots = placesOf(before);
    for (const after of layouts) {
      const { keeping } = splitPlan({ split: before }, slots.map(({ position }) => ({ slot: position }) as Thing), after);
      const next = new Map(keeping.map(({ slot, position }) => [slot.slot, position]));
      const places = placesOf(after);
      const isRight = slots.every(({ position, start, end }) => {
        if (!Number(position)) return true;
        const same = places.find((place) => Number(place.position) && place.start === start && place.end === end);
        const place = places.find((place) => place.position === next.get(position));
        return same ? place === same : !place || (place.start < end && start < place.end);
      });
      if (!isRight || new Set(next.values()).size < next.size) wrong.push([before.cuts, after.cuts]);
    }
  }
  expect(wrong).toEqual([]);
});

describe('a split bin', () => {
  let app: TestApp;
  let bin: Thing;
  let left: Thing;
  let right: Thing;
  const split = async (thing: Thing, next: Split | null, into?: string) => {
    const { splitVersion } = await app.detail(thing.code);
    return app.send('POST', `/api/things/${thing.code}/split`, { version: splitVersion ?? 'x'.repeat(64), split: next, into });
  };
  const change = (thing: Thing, input: object) => app.send('PATCH', `/api/things/${thing.code}`, input);
  const remove = (thing: Thing) => app.send('DELETE', `/api/things/${thing.code}`);
  const places = async () => (await app.get<Overview>('/api/overview')).places;
  const inside = async (thing: Thing) => (await app.detail(thing.code)).contents;

  beforeEach(async () => {
    app = await startApp();
    bin = await app.add({ type: 'bin', name: 'Fasteners', split: halves });
    [left, right] = await inside(bin) as [Thing, Thing];
  });
  afterEach(async () => { await app.close(); });

  it('has separate scannable places, optional labels and no print jobs', async () => {
    expect(names([left, right])).toEqual(['Left', 'Right']);
    expect(left).toMatchObject({ type: 'bin', tier: null, portable: false, parent: bin.id, slot: 'Left' });
    expect(right.code).toMatch(/^bin-/);
    expect((await app.scan(left.code.toUpperCase()))[0]?.id).toBe(left.id);
    expect((await app.search('fasteners right'))[0]?.id).toBe(right.id);
    expect(fullName(left)).toBe(`Fasteners, ${tagged(left)}`);
    expect(await app.db.all('SELECT id FROM print_jobs')).toEqual([]);
    expect((await app.detail(bin.code)).hasPlaces).toBe(true);
  });

  it('stows, counts and takes in the slot, separately from anything loose', async () => {
    const clips = await app.add({ type: 'consumable', name: 'Clips', quantity: 12, parent: left.id });
    const tape = await app.add({ name: 'Tape', parent: bin.id });
    expect((await app.act(clips.code, 'pick', { take: 3 })).quantity).toBe(9);
    expect((await app.act(clips.code, 'restock', { add: 2 })).quantity).toBe(11);
    expect((await app.detail(clips.code)).history[0]?.to?.name).toBe('Fasteners, Left');
    expect(await app.thing(bin.id)).toMatchObject({ contentCount: 2, countableCount: 1 });
    expect((await app.count(bin.code, [tape.id])).missed).toEqual([]);
    expect((await app.count(left.code, [clips.id])).confirmed).toBe(1);
    expect((await app.move(clips.code, right.id)).status).toBe(200);
    expect((await app.detail(bin.code)).slotContents).toMatchObject([{ id: clips.id, parent: right.id, quantity: 11 }]);
    expect((await app.count(left.code, [clips.id])).found).toMatchObject([{ id: clips.id, from: right.id }]);
  });

  it('offers a consumable with its slot for a shared label, not the bin around it', async () => {
    const stock = await app.add({ type: 'consumable', name: 'Clips', quantity: 12, parent: left.id });
    expect(await app.get('/api/print/pairs')).toMatchObject([
      { bin: { id: left.id, code: left.code, name: 'Fasteners, Left' }, consumable: { id: stock.id } },
    ]);
    await split(bin, null);
    expect(await app.get('/api/print/pairs')).toMatchObject([{ bin: { id: bin.id }, consumable: { id: stock.id } }]);
  });

  it('moves as a unit, including other bins and the rack drawing', async () => {
    const nested = await app.add({ type: 'bin', parent: right.id, split: thirds });
    const last = (await inside(nested)).at(-1)!;
    const tool = await app.add({ name: 'Drill', parent: last.id });
    const [shelf, level] = await (await app.send('POST', '/api/shelves', { name: 'Rack', tiers: 1 })).json() as [Thing, Thing];
    expect((await app.move(bin.code, level.id)).status).toBe(200);
    expect(names((await app.thing(tool.code)).path)).toEqual(['Rack', 'Level 1', 'Fasteners', 'Right', 'Bin', 'Right']);
    expect((await app.detail(shelf.code)).racks?.[0]?.levels[0]?.things).toMatchObject([{ id: bin.id, split: halves }]);
    expect((await app.move(bin.code, last.id)).status).toBe(409);
    const moved = movePlaces(await places(), new Map([[nested.id, level.id]]));
    expect(moved.find(({ id }) => id === bin.id)?.contentCount).toBe(0);
    expect((await remove(bin)).status).toBe(409);
  });

  it('keeps names, physical order and printed IDs, including after removing and restoring a position', async () => {
    await change(left, { name: 'Zinc' });
    await split(bin, thirds);
    const middle = (await inside(bin))[1]!;
    await change(middle, { name: 'Aluminum' });
    expect(nestsIn(await places(), bin.id).map(({ place }) => place.name)).toEqual(['Zinc', 'Aluminum', 'Right']);
    expect((await app.search('Fasteners left'))[0]?.id).toBe(left.id);
    const nut = await app.add({ name: 'Nut', parent: middle.id });
    const bolt = await app.add({ name: 'Bolt', parent: left.id });
    await app.act(nut.code, 'pick', { inUse: true });
    await app.count(left.code, []);
    await split(bin, halves);
    expect(await app.scan(middle.code)).toEqual([]);
    expect(await app.thing(nut.code)).toMatchObject({ parent: bin.id, state: 'in_use' });
    expect(await app.thing(bolt.code)).toMatchObject({ parent: left.id, sighting: 'unverified' });
    await split(bin, null);
    expect(await app.scan(left.code)).toEqual([]);
    expect(await app.thing(bolt.code)).toMatchObject({ parent: bin.id, sighting: 'unverified' });
    await split(bin, thirds);
    expect((await inside(bin)).filter((thing) => thing.slot).map(({ code }) => code)).toEqual([left.code, middle.code, right.code]);
    expect((await app.thing(middle.code)).name).toBe('Aluminum');
    await change(middle, { name: '' });
    expect((await app.thing(middle.code)).name).toBe('Middle');
    expect((await app.thing(bin.code)).contentCount).toBe(2);
  });

  it('can leave things loose or put them in a new slot in one save, even on a bin with a legacy code', async () => {
    const old = await app.addOld('BIN-704', 'Paints');
    const brush = await app.add({ name: 'Brush', parent: old.id });
    expect((await split(old, deep)).status).toBe(204);
    expect((await app.thing(brush.id)).parent).toBe(old.id);
    await split(old, null);
    expect((await split(old, deep, 'Back')).status).toBe(204);
    expect((await app.scan('BIN-704'))[0]?.id).toBe(old.id);
    expect(names((await app.thing(brush.code)).path)).toEqual(['Paints', 'Back']);
    await split(old, seven);
    expect((await inside(old)).map(({ slot }) => slot)).toEqual(['Front', '2', '3', '4', '5', '6', 'Back']);
    await split(old, halves);
    expect((await app.thing(brush.code)).parent).toBe(old.id);
  });

  it('gives a slot its new number when a divider before it goes, and leaves its code, name and contents alone', async () => {
    const drawer = await app.add({ type: 'bin', name: 'Drawer', split: seven });
    const slots = await inside(drawer);
    const [, , third, fourth, fifth] = slots as [Thing, Thing, Thing, Thing, Thing];
    await change(fifth, { name: 'Brass' });
    const merged = await app.add({ name: 'Washer', parent: third.id });
    const kept = await app.add({ type: 'consumable', name: 'Clips', quantity: 5, parent: fourth.id });
    const { history } = await app.detail(kept.id);
    expect((await split(drawer, { ...seven, cuts: [1, 3, 4, 5, 6] })).status).toBe(204);
    const after = (await inside(drawer)).filter((thing) => thing.slot);
    expect(after.map(({ slot, name }) => [slot, name])).toEqual([['Front', 'Front'], ['2', '2'], ['3', '3'], ['4', 'Brass'], ['5', '5'], ['Back', 'Back']]);
    expect(after.map(({ code }) => code)).toEqual(slots.filter((slot) => slot !== third).map(({ code }) => code));
    expect(await app.detail(kept.id)).toMatchObject({ thing: { parent: fourth.id, quantity: 5 }, history: [{ to: { name: 'Drawer, 3' } }] });
    expect((await app.detail(kept.id)).history).toHaveLength(history.length);
    expect((await app.thing(merged.id)).parent).toBe(drawer.id);
    expect(await app.scan(third.code)).toEqual([]);
    await split(drawer, seven);
    expect((await inside(drawer)).filter((thing) => thing.slot).map(({ code, name }) => [code, name])).toEqual(
      slots.map(({ code, name }) => [code, code === fifth.code ? 'Brass' : name]),
    );
    expect((await app.thing(kept.id)).parent).toBe(fourth.id);
  });

  it('rejects an out-of-date preview and an impossible destination without moving anything', async () => {
    const { splitVersion } = await app.detail(bin.id);
    const first = await app.add({ name: 'Washer', parent: left.id });
    const path = `/api/things/${bin.id}/split`;
    expect((await app.send('POST', path, { version: splitVersion, split: null })).status).toBe(409);
    expect((await split(bin, deep, 'Left')).status).toBe(400);
    expect(await app.thing(first.id)).toMatchObject({ parent: left.id });
    expect(await inside(bin)).toMatchObject([{ id: left.id }, { id: right.id }]);
  });

  it('brings back only its own slots, and says in the history where loose things went', async () => {
    const other = await app.add({ type: 'bin', name: 'Paints', split: halves });
    const [otherLeft] = await inside(other) as [Thing];
    await split(bin, null);
    await split(other, null);
    const nut = await app.add({ name: 'Nut', parent: bin.id });
    expect((await split(bin, halves, 'Left')).status).toBe(204);
    expect((await inside(bin)).map(({ code }) => code)).toEqual([left.code, right.code]);
    expect(await app.scan(otherLeft.code)).toEqual([]);
    expect((await app.detail(nut.id)).history[0]).toMatchObject({ type: 'moved', from: { id: bin.id }, to: { id: left.id } });
  });

  it('rejects a preview from before the dividers were moved, although the slots are the same', async () => {
    const { splitVersion: version } = await app.detail(bin.id);
    expect((await split(bin, { ...halves, cuts: [2] })).status).toBe(204);
    expect((await app.send('POST', `/api/things/${bin.id}/split`, { version, split: thirds })).status).toBe(409);
    expect((await app.thing(bin.id)).split).toEqual({ ...halves, cuts: [2] });
  });

  it('saves only one of two competing previews and answers a retry without moving things again', async () => {
    const { splitVersion: version } = await app.detail(bin.id);
    const path = `/api/things/${bin.id}/split`;
    const key = crypto.randomUUID();
    const save = () => app.request(path, {
      method: 'POST',
      headers: { 'idempotency-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ version, split: thirds }),
    });
    expect((await save()).status).toBe(204);
    const current = await app.detail(bin.id);
    expect((await app.send('POST', path, { version, split: deep })).status).toBe(409);
    expect((await save()).status).toBe(204);
    expect((await app.detail(bin.id)).history).toEqual(current.history);
    expect(names(await inside(bin))).toEqual(['Left', 'Middle', 'Right']);
  });

  it('rolls back a partially created split, including its history', async () => {
    const before = await app.detail(bin.id);
    const next = ids.randomId;
    const makeId = vi.spyOn(ids, 'randomId').mockImplementationOnce(next).mockImplementationOnce(() => { throw new Error('No more IDs'); });
    try {
      expect((await split(bin, deep)).status).toBe(500);
      expect(makeId).toHaveBeenCalledTimes(2);
    } finally {
      makeId.mockRestore();
    }
    const after = await app.detail(bin.id);
    expect(after.contents).toEqual(before.contents);
    expect(after.history).toEqual(before.history);
    expect(after.splitVersion).toBe(before.splitVersion);
  });

  it('does not move, split, convert, or delete a slot independently', async () => {
    const location = await app.add({ type: 'location', name: 'Studio' });
    const rack = await (await app.send('POST', '/api/shelves', { tiers: 1 })).json() as Thing[];
    for (const place of [location, left, ...rack]) {
      const refused = await split(place, thirds);
      expect([refused.status, await refused.json()]).toEqual([409, { error: 'Only a bin can be split.' }]);
    }
    expect((await app.move(left.code, location.id, { moveStationary: true })).status).toBe(409);
    expect((await app.move(location.code, left.id, { moveStationary: true })).status).toBe(409);
    for (const thing of [bin, right]) expect((await change(thing, { type: 'location' })).status).toBe(409);
    await change(left, { portable: true });
    expect((await app.thing(left.id)).portable).toBe(false);
    expect((await remove(left)).status).toBe(409);
    expect((await remove(bin)).status).toBe(204);
    for (const thing of [bin, left, right]) expect(await app.scan(thing.code)).toEqual([]);
  });

  it('refuses invalid layouts and cannot attach a split to another kind of thing', async () => {
    for (const cuts of [[], [0], [1], [5], [3, 3], [4, 2], [2.5]]) {
      expect((await split(bin, { axis: 'across', cuts })).status).toBe(400);
    }
    expect((await split(bin, { ...seven, axis: 'across' })).status).toBe(400);
    for (const type of ['location', 'asset', 'consumable']) {
      expect((await app.send('POST', '/api/things', { type, split: halves })).status).toBe(409);
    }
  });
});
