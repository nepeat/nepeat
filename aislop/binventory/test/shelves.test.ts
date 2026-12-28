import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPostgres } from '../src/server/postgres.js';
import { openSqlite } from '../src/server/sqlite.js';
import type { Queries } from '../src/server/storage.js';
import type { ShelvesInput } from '../src/shared/inputs.js';
import { chooseThing, destinationProblem, startMove } from '../src/shared/move.js';
import { fullName, MAX_NAME, nameWithShelf, numberedNames, tagged } from '../src/shared/names.js';
import { movePlaces, nestsIn, offeredTypes, type Nest } from '../src/shared/tree.js';
import { isShelf, isTier, type HistoryEvent, type Overview, type Thing } from '../src/shared/types.js';
import { createStorage, migrationsBefore, names, SERVER, startApp, type TestApp } from './helpers.js';

/** After how many new IDs there are no more. */
const supply = vi.hoisted(() => ({ left: Infinity }));
vi.mock('../src/server/ids.js', async (original) => {
  const ids = await original<typeof import('../src/server/ids.js')>();
  const randomId = () => {
    if (supply.left-- <= 0) throw new Error('No more IDs');
    return ids.randomId();
  };
  return { ...ids, randomId };
});

/** Writes only the columns that the version before the tiers knows. */
const insert = (db: Queries, code: string, type: string, parent: string | null = null) =>
  db.run(
    'INSERT INTO things (code, type, name, parent, portable, last_seen_at, created_at) VALUES (?, ?, ?, ?, 1, 1, 1)',
    code,
    type,
    code,
    parent,
  );

it('adds the tiers next to a version that does not know them', async () => {
  const storage = await createStorage();
  const [earlier, later] = ['0008', '0009'].map((next) => migrationsBefore(next)) as [string, string];
  const open = (migrations: string) =>
    SERVER ? openPostgres(storage.env['DATABASE_URL']!, migrations) : openSqlite(join(storage.directory, 'binventory.db'), migrations);

  const before = open(earlier);
  for (const code of ['BIN-001', 'BIN-002']) await insert(before, code, 'bin');
  await insert(before, 'ITM-0001', 'asset', 'BIN-001');

  const after = open(later);
  const setTier = (code: string, tier: number) => after.run('UPDATE things SET tier = ? WHERE code = ?', tier, code);
  expect(await after.all('SELECT code FROM things WHERE tier IS NOT NULL')).toEqual([]);
  await setTier('BIN-001', 0);
  for (const code of ['BIN-003', 'BIN-004']) await insert(before, code, 'bin', 'BIN-001');
  await insert(before, 'BIN-005', 'bin', 'BIN-002');

  await setTier('BIN-003', 1);
  await setTier('BIN-005', 1);
  await expect(setTier('BIN-004', 1)).rejects.toThrow();
  await expect(setTier('BIN-004', -1)).rejects.toThrow();
  await expect(setTier('ITM-0001', 1)).rejects.toThrow();
  await setTier('BIN-004', 2);

  const setLook = (code: string) => after.run("UPDATE things SET look = 'steel' WHERE code = ?", code);
  await setLook('BIN-001');
  for (const code of ['BIN-002', 'BIN-003', 'ITM-0001']) await expect(setLook(code)).rejects.toThrow();

  await Promise.all([before.close(), after.close()]);
  await storage.remove();
  for (const directory of [earlier, later]) rmSync(directory, { recursive: true });
});

describe('several shelves at once are numbered', () => {
  it.each([
    ['Metal rack', 3, [], ['Metal rack 1', 'Metal rack 2', 'Metal rack 3']],
    ['Metal rack', 1, ['Metal rack'], ['Metal rack']],
    ['Metal rack', 2, ['metal rack 1', 'Metal rack 3'], ['Metal rack 2', 'Metal rack 4']],
    ['Metal rack 4', 3, [], ['Metal rack 4', 'Metal rack 5', 'Metal rack 6']],
    ['Rack B2', 2, [], ['Rack B2 1', 'Rack B2 2']],
    ['', 2, [], ['', '']],
  ])('%s, %i', (name, count, taken, expected) => {
    expect(numberedNames(name, count, taken)).toEqual(expected);
  });

  it('also when the name is as long as it can be', () => {
    const long = numberedNames('x'.repeat(MAX_NAME), 2, []);
    expect(new Set(long).size).toBe(2);
    for (const name of long) expect(name.length).toBeLessThanOrEqual(MAX_NAME);
  });
});

describe('a shelf', () => {
  let app: TestApp;
  let basement: Thing;
  let shelf: Thing;
  /** From the top down, as they stand there. */
  let tiers: Thing[];
  let tote: Thing;

  const addShelves = async (input: ShelvesInput): Promise<Thing[]> => {
    const response = await app.send('POST', '/api/shelves', input);
    expect(response.status).toBe(201);
    return (await response.json()) as Thing[];
  };
  const refusal = async (response: Response) => {
    expect(response.status).toBe(409);
    return ((await response.json()) as { error: string }).error;
  };
  const change = (patch: object, thing = shelf) => app.send('PATCH', `/api/things/${thing.code}`, patch);
  const count = async () => (await app.db.first<{ all: number }>('SELECT COUNT(*) AS "all" FROM things'))!.all;
  const level = (number: number) => tiers.find(({ tier }) => tier === number)!;

  beforeEach(async () => {
    app = await startApp();
    basement = await app.add({ type: 'location', name: 'Basement' });
    [shelf, ...tiers] = (await addShelves({ name: 'Metal rack 1', parent: basement.id, tiers: 4 })) as [Thing, ...Thing[]];
    tote = await app.add({ type: 'bin', name: 'Cable tote', parent: basement.id });
  });
  afterEach(() => app.close());

  it('gets an ID of its own and one for each level, with the highest on top', async () => {
    expect(shelf).toMatchObject({ type: 'bin', tier: 0, look: 'steel', portable: false, contentCount: 0 });
    expect(tiers.map(({ name, tier, look, portable }) => [name, tier, look, portable])).toEqual([
      ['Level 4', 4, null, false],
      ['Level 3', 3, null, false],
      ['Level 2', 2, null, false],
      ['Level 1', 1, null, false],
    ]);
    for (const { id, code } of [shelf, ...tiers]) expect(code).toBe(`loc-${id.slice(0, 6)}`);
    expect(names(level(2).path)).toEqual(['Basement', 'Metal rack 1']);
    expect(fullName(level(2))).toBe(tagged({ name: 'Metal rack 1, Level 2', code: level(2).code }));
    expect(names((await app.detail(shelf.code)).contents)).toEqual(['Level 4', 'Level 3', 'Level 2', 'Level 1']);
    expect(names(await app.scan(level(2).code))).toEqual(['Level 2']);
  });

  it('is added three at a time, and a second batch goes on counting', async () => {
    const wire = await addShelves({ name: 'Wire shelf', parent: basement.id, tiers: 5, count: 3, look: 'wire', portable: true });
    expect(wire).toHaveLength(18);
    expect(wire.filter(isShelf).map(({ name, look, portable }) => [name, look, portable])).toEqual(
      [1, 2, 3].map((number) => [`Wire shelf ${number}`, 'wire', true]),
    );
    expect(new Set(wire.map(({ code }) => code)).size).toBe(18);
    expect(names((await addShelves({ name: 'Wire shelf', tiers: 1, count: 2 })).filter(isShelf))).toEqual(['Wire shelf 4', 'Wire shelf 5']);
    expect(names(await addShelves({ tiers: 1 }))).toEqual(['Shelf', 'Level 1']);
  });

  it('is saved whole or not at all', async () => {
    const before = await count();
    supply.left = 8;
    expect((await app.send('POST', '/api/shelves', { name: 'Rack', tiers: 4, count: 2 })).status).toBe(500);
    supply.left = Infinity;
    expect(await count()).toBe(before);
    for (const input of [{ tiers: 0 }, { tiers: 31 }, { tiers: 2.5 }, { tiers: 2, count: 21 }, { tiers: 2, look: 'wood' }, {}]) {
      expect((await app.send('POST', '/api/shelves', { name: 'Rack', ...input })).status).toBe(400);
    }
    expect(await count()).toBe(before);
  });

  it('is added once when the answer is lost', async () => {
    const headers = { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() };
    const add = async () => {
      const response = await app.request('/api/shelves', { method: 'POST', headers, body: JSON.stringify({ name: 'Rack', tiers: 2, count: 2 }) });
      return ((await response.json()) as Thing[]).map(({ code }) => code);
    };
    const first = await add();
    const before = await count();
    expect(await add()).toEqual(first);
    expect(await count()).toBe(before);
  });

  it('does not delete a shelf whose levels changed on another device', async () => {
    const version = async () => (await app.detail(shelf.code)).deleteVersion;
    const remove = (version: string) => app.send('DELETE', `/api/things/${shelf.code}?version=${version}`);
    const before = await version();
    expect((await change({ name: 'Chargers' }, level(3))).status).toBe(200);
    expect((await remove(before)).status).toBe(409);
    const renamed = await version();
    expect((await change({ tiers: 5 })).status).toBe(200);
    expect((await remove(renamed)).status).toBe(409);
    expect((await app.detail(shelf.code)).contents).toHaveLength(5);
    expect((await remove(await version())).status).toBe(204);
  });

  it('takes nothing on itself, in any way there is', async () => {
    const drill = await app.add({ name: 'Drill', parent: basement.id });
    for (const { code } of [tote, drill]) {
      expect(await refusal(await app.move(code, shelf.id))).toBe(`Choose a level of ${tagged(shelf)}.`);
    }
    expect(await refusal(await app.send('POST', '/api/things', { type: 'bin', name: 'Box', parent: shelf.id }))).toBe(`Choose a level of ${tagged(shelf)}.`);
    expect(await refusal(await app.send('POST', '/api/shelves', { name: 'Small rack', parent: shelf.id, tiers: 2 }))).toBe(`Choose a level of ${tagged(shelf)}.`);
    const counted = await app.send('POST', `/api/things/${shelf.code}/count`, { startedAt: Date.now(), seen: [drill.id] });
    expect(await refusal(counted)).toBe(`Choose a level of ${tagged(shelf)}.`);
    expect((await app.thing(shelf.code)).contentCount).toBe(0);
  });

  it('takes things on its levels, and counts all of them as its own', async () => {
    expect((await app.move(tote.code, level(2).id)).status).toBe(200);
    await app.add({ name: 'Drill', parent: level(4).id });
    await app.add({ name: 'HDMI cable', parent: tote.id });
    expect(names((await app.thing(tote.code)).path)).toEqual(['Basement', 'Metal rack 1', 'Level 2']);
    expect((await app.thing(shelf.code)).contentCount).toBe(2);
    expect((await app.thing(level(2).code)).contentCount).toBe(1);
    expect((await app.thing(basement.code)).contentCount).toBe(1);
  });

  it('refuses a location on itself and on its levels', async () => {
    const room = await app.add({ type: 'location', name: 'Room' });
    for (const to of [shelf, level(1)]) {
      expect(await refusal(await app.move(room.code, to.id, { moveStationary: true }))).toBe(`${tagged(room)} is a location and cannot go into a shelf.`);
      expect((await app.send('POST', '/api/things', { type: 'location', name: 'Room', parent: to.id })).status).toBe(409);
    }
  });

  it('takes its levels and everything on them along when it moves, and back', async () => {
    const garage = await app.add({ type: 'location', name: 'Garage' });
    await app.move(tote.code, level(2).id);
    expect(await refusal(await app.move(shelf.code, garage.id))).toContain(`${tagged(shelf)} is stationary.`);
    const moved = (await (await app.move(shelf.code, garage.id, { moveStationary: true })).json()) as Thing;
    expect(names((await app.thing(tote.code)).path)).toEqual(['Garage', 'Metal rack 1', 'Level 2']);
    await app.act(shelf.code, 'move/undo', { movedAt: moved.lastSeenAt });
    expect(names((await app.thing(tote.code)).path)).toEqual(['Basement', 'Metal rack 1', 'Level 2']);
  });

  it('keeps its levels, whoever asks for them', async () => {
    const other = await addShelves({ name: 'Other', tiers: 1 });
    const part = `${tagged(level(2))} is a part of ${tagged(shelf)}.`;
    const problem = `${part} Move the shelf instead.`;
    for (const to of [null, basement.id, tote.id, other[1]!.id]) {
      expect(await refusal(await app.move(level(2).code, to, { moveStationary: true }))).toBe(problem);
    }
    const counted = await app.send('POST', `/api/things/${tote.code}/count`, { startedAt: Date.now(), seen: [level(2).id] });
    expect(await refusal(counted)).toBe(problem);
    expect(await refusal(await app.request(`/api/things/${level(2).code}`, { method: 'DELETE' }))).toBe(
      `${part} Change how many levels the shelf has instead.`,
    );
    expect((await change({ portable: true }, level(2))).status).toBe(200);
    expect(await app.thing(level(2).code)).toMatchObject({ parent: shelf.id, portable: false, tier: 2 });
    expect(chooseThing(startMove, level(2))).toMatchObject({ step: 'source', problem: { text: problem, open: shelf.code } });
  });

  it('stays a shelf, and nothing else becomes one', async () => {
    for (const type of ['location', 'asset']) {
      expect((await change({ type })).status).toBe(409);
      expect((await change({ type }, level(1))).status).toBe(409);
    }
    expect(await refusal(await change({ tiers: 3 }, tote))).toBe(`${tagged(tote)} is not a shelf`);
    expect(await refusal(await change({ look: 'wire' }, level(1)))).toBe(`${tagged(level(1))} is not a shelf`);
    expect((await app.thing(shelf.code)).tier).toBe(0);
  });

  it('gets more levels on top, and loses only empty ones', async () => {
    const codes = tiers.map(({ code }) => code);
    expect((await change({ tiers: 6 })).status).toBe(200);
    const taller = (await app.detail(shelf.code)).contents;
    expect(names(taller)).toEqual(['Level 6', 'Level 5', 'Level 4', 'Level 3', 'Level 2', 'Level 1']);
    expect(taller.slice(2).map(({ code }) => code)).toEqual(codes);

    await app.move(tote.code, taller[1]!.id);
    const drill = await app.add({ name: 'Drill', parent: taller[2]!.id });
    expect(await refusal(await change({ tiers: 3, name: 'Renamed' }))).toBe(`Move everything off ${tagged(taller[2]!)} and ${tagged(taller[1]!)} first.`);
    expect(await app.thing(shelf.code)).toMatchObject({ name: 'Metal rack 1', contentCount: 2 });
    expect((await app.detail(shelf.code)).contents).toHaveLength(6);

    await app.move(tote.code, taller[4]!.id);
    await app.move(drill.code, basement.id);
    expect((await change({ tiers: 3 })).status).toBe(200);
    const lower = (await app.detail(shelf.code)).contents;
    expect(lower.map(({ code }) => code)).toEqual(codes.slice(1));
    expect(await app.scan(codes[0]!)).toEqual([]);
  });

  it('gives a level that comes back the code that is still on its label', async () => {
    const top = level(4);
    await change({ name: 'Paint' }, top);
    await change({ tiers: 3 });
    await change({ tiers: 5 });
    const [fifth, fourth] = (await app.detail(shelf.code)).contents;
    expect(fourth).toMatchObject({ code: top.code, name: 'Paint', tier: 4, parent: shelf.id });
    expect(fifth!.code).not.toBe(top.code);
    const other = await addShelves({ name: 'Other', tiers: 3 });
    await change({ tiers: 4 }, other[0]);
    expect((await app.detail(other[0]!.code)).contents[0]!.code).not.toBe(top.code);
  });

  it('converts existing locations in the chosen order without replacing anything or invalidating a label', async () => {
    const place = await app.add({ type: 'location', name: 'Inset', parent: basement.id });
    const high = await app.add({ type: 'location', name: 'Art', parent: place.id });
    const low = await app.add({ type: 'location', name: 'Tools', parent: place.id, portable: true });
    await app.move(tote.code, low.id);
    const before = await app.detail(low.code);
    const total = await count();
    const doors = [{ from: 1, to: 2 }];
    const patch = { version: (await app.detail(place.code)).version, levels: [low.code, high.code], look: 'built-in', doors };
    expect((await change(patch, place)).status).toBe(200);
    expect(await count()).toBe(total);
    for (const [tier, original] of [place, low, high].entries()) {
      const { code, id, name, parent } = original;
      expect((await app.scan(code))[0]).toMatchObject({ id, code, name, parent, type: 'bin', tier, portable: false });
    }
    const { thing, contents, history } = await app.detail(low.code);
    expect(nameWithShelf(thing)).toBe('Inset, Tools');
    expect(contents.map(({ id }) => id)).toEqual([tote.id]);
    expect(history.map(({ id }) => id)).toEqual(expect.arrayContaining(before.history.map(({ id }) => id)));
    expect((await app.detail(place.code)).racks![0]!.shelf).toMatchObject({ doors, look: 'built-in' });
    expect((await change(patch, place)).status).toBe(409);
  });

  it('turns a shelf back into locations with everything on its levels, and into a shelf in another order', async () => {
    const place = await app.add({ type: 'location', name: 'Inset', parent: basement.id });
    const [art, tools] = [await app.add({ type: 'location', name: 'Art', parent: place.id }), await app.add({ type: 'location', name: 'Tools', parent: place.id })];
    await app.move(tote.code, art.id);
    const version = async () => (await app.detail(place.code)).version;
    const total = await count();
    const doors = [{ from: 1, to: 2 }];
    expect((await change({ version: await version(), levels: [art.code, tools.code], look: 'built-in', doors }, place)).status).toBe(200);
    const events = (await app.detail(art.code)).history.length;
    const stale = await version();
    await change({ doors: [] }, place);
    expect((await change({ version: stale, type: 'location' }, place)).status).toBe(409);
    expect((await change({ type: 'location' }, place)).status).toBe(409);
    expect((await change({ version: await version(), type: 'location', look: 'wire' }, place)).status).toBe(409);
    expect((await change({ version: await version(), type: 'location' }, art)).status).toBe(409);
    expect((await app.thing(art.code)).tier).toBe(1);

    expect((await change({ version: await version(), type: 'location' }, place)).status).toBe(200);
    for (const { id, code, name, parent } of [place, art, tools]) {
      expect((await app.scan(code))[0]).toMatchObject({ id, code, name, parent, type: 'location', tier: null, look: null });
    }
    expect(names((await app.thing(tote.code)).path)).toEqual(['Basement', 'Inset', 'Art']);
    expect((await app.detail(art.code)).history).toHaveLength(events + 1);
    expect((await app.move(tools.code, basement.id, { moveStationary: true })).ok).toBe(true);
    expect((await app.move(tools.code, place.id, { moveStationary: true })).ok).toBe(true);

    expect((await change({ version: await version(), levels: [tools.code, art.code] }, place)).status).toBe(200);
    expect((await app.detail(place.code)).contents.map(({ code, tier }) => [code, tier])).toEqual([[art.code, 2], [tools.code, 1]]);
    expect(await count()).toBe(total);
  });

  it('keeps a shelf that stands in a bin a shelf', async () => {
    const [inside] = await addShelves({ parent: tote.id, tiers: 2 });
    const { version } = await app.detail(inside!.code);
    expect(await refusal(await change({ version, type: 'location' }, inside))).toContain('cannot go into');
    expect((await app.detail(inside!.code)).contents.every(isTier)).toBe(true);
  });

  it('refuses stale, partial, repeated, nested or foreign locations and rolls back an invalid drawing', async () => {
    const place = await app.add({ type: 'location', name: 'Alcove' });
    const low = await app.add({ type: 'location', name: 'Lower', parent: place.id });
    const high = await app.add({ type: 'location', name: 'Upper', parent: place.id });
    const version = (await app.detail(place.code)).version;
    const levels = [low.code, high.code];
    for (const bad of [[low.code], [low.code, low.code], [low.code, basement.code], [low.id, low.code]]) {
      expect((await change({ version, levels: bad }, place)).status).toBe(409);
    }
    expect((await change({ version, levels, tiers: 4 }, place)).status).toBe(409);
    expect((await change({ version, levels, look: 'built-in', doors: [{ from: 1, to: 3 }] }, place)).status).toBe(409);
    await app.add({ type: 'location', name: 'Room', parent: high.id });
    expect((await change({ version, levels }, place)).status).toBe(409);
    await change({ name: 'Top' }, high);
    expect(await refusal(await change({ version, levels }, place))).toContain('changed while');
    expect((await app.detail(place.code)).contents.map(({ type }) => type)).toEqual(['location', 'location']);
    expect((await app.thing(place.code)).type).toBe('location');
    await app.move(tote.code, place.id);
    expect((await change({ version: (await app.detail(place.code)).version, levels }, place)).status).toBe(409);
  });

  it('keeps the levels and their contents when fitting doors, and checks edits against the saved ranges', async () => {
    const lower = { from: 1, to: 2 };
    const upper = { from: 3, to: 4 };
    await app.move(tote.code, level(3).id);
    await change({ portable: true });
    expect((await change({ look: 'built-in', doors: [upper, lower] })).status).toBe(200);
    const { thing, version, contents, racks } = await app.detail(shelf.code);
    expect(thing).toMatchObject({ code: shelf.code, look: 'built-in', portable: false, doors: [lower, upper] });
    expect(contents.map(({ code }) => code)).toEqual(tiers.map(({ code }) => code));
    expect(racks![0]!.shelf).toMatchObject({ look: 'built-in', doors: [lower, upper] });
    expect((await app.thing(tote.code)).path.slice(-2)).toMatchObject([{ doors: [lower, upper] }, { id: level(3).id }]);
    expect((await change({ doors: [upper] })).status).toBe(200);
    expect((await change({ version, doors: [] })).status).toBe(409);
    await change({ description: 'In the wall' });
    expect((await app.thing(shelf.code)).doors).toEqual([upper]);
    await change({ look: 'wire' });
    expect((await app.thing(shelf.code)).doors).toBeUndefined();
    await change({ look: 'built-in' });
    expect((await app.thing(shelf.code)).doors).toEqual([]);
  });

  it('allows open levels and rejects wheels, overlapping doors and ranges off the shelf', async () => {
    const doors = [{ from: 1, to: 1 }, { from: 3, to: 5 }];
    const [builtIn] = await addShelves({ look: 'built-in', tiers: 5, doors });
    expect(builtIn).toMatchObject({ look: 'built-in', doors });
    expect((await change({ doors }, level(1))).status).toBe(409);
    expect((await change({ doors })).status).toBe(409);
    expect((await change({ portable: true }, builtIn)).status).toBe(409);
    for (const invalid of [[{ from: 2, to: 1 }], [{ from: 4, to: 6 }], [{ from: 2, to: 4 }, { from: 4, to: 5 }]]) {
      expect((await change({ doors: invalid }, builtIn)).status).toBe(409);
      expect((await app.send('POST', '/api/shelves', { tiers: 5, look: 'built-in', doors: invalid })).status).toBe(409);
    }
    expect((await change({ doors: [{ from: 0, to: 2 }] }, builtIn)).status).toBe(400);
    expect((await app.thing(builtIn!.code)).doors).toEqual(doors);
  });

  it('refuses a form that was opened before the number of levels or the look changed', async () => {
    const { version } = await app.detail(shelf.code);
    await change({ tiers: 5 });
    expect((await change({ version, tiers: 4 })).status).toBe(409);
    const next = (await app.detail(shelf.code)).version;
    await change({ look: 'wire', portable: true });
    expect(await app.thing(shelf.code)).toMatchObject({ look: 'wire', portable: true });
    expect((await change({ version: next, look: 'steel' })).status).toBe(409);
  });

  it('is deleted with its levels once they are empty', async () => {
    await app.move(tote.code, level(2).id);
    const remove = () => app.request(`/api/things/${shelf.code}`, { method: 'DELETE' });
    expect(await refusal(await remove())).toBe(`Move everything out of ${tagged(shelf)} first`);
    await app.move(tote.code, basement.id);
    expect((await remove()).status).toBe(204);
    for (const { code } of [shelf, ...tiers]) expect(await app.scan(code)).toEqual([]);
    expect(names((await app.get<Overview>('/api/overview')).places)).toEqual(['Basement', 'Cable tote']);
  });

  it('names the shelf wherever a level stands alone', async () => {
    await app.move(tote.code, level(2).id);
    await app.count(level(2).code, [tote.id]);
    await change({ tiers: 5 });
    await change({ tiers: 4 });
    const history = await app.get<HistoryEvent[]>('/api/history');
    expect(history.map(({ type, thing, from, to, detail }) => [type, thing.name, from?.name, to?.name, detail.tier])).toEqual([
      ['removed', 'Level 5', 'Metal rack 1', undefined, 5],
      ['added', 'Level 5', undefined, 'Metal rack 1', 5],
      ['counted', 'Metal rack 1, Level 2', undefined, undefined, undefined],
      ['moved', 'Cable tote', 'Basement', 'Metal rack 1, Level 2', undefined],
      ['added', 'Cable tote', undefined, 'Basement', undefined],
      ['added', 'Metal rack 1', undefined, 'Basement', undefined],
      ['added', 'Basement', undefined, undefined, undefined],
    ]);
  });

  it('is found by its name, and a level by the name of its shelf and its own', async () => {
    await addShelves({ name: 'Metal rack 2', tiers: 2 });
    await app.add({ name: 'Spare foot', description: 'For the metal rack 1' });
    expect(names(await app.search('metal rack'))).toEqual(['Metal rack 1', 'Metal rack 2', 'Spare foot']);
    for (const query of ['metal rack 2 level 1', 'Metal rack 2, Level 1']) {
      const [first, ...others] = await app.search(query);
      expect(nameWithShelf(first!)).toBe('Metal rack 2, Level 1');
      expect(others.every(isTier)).toBe(true);
    }
    expect(nameWithShelf((await app.search('level 4'))[0]!)).toBe('Metal rack 1, Level 4');
  });

  it('says what a drawing needs: on its own page, for the place it stands in, and for what stands on it', async () => {
    await addShelves({ name: 'Metal rack 2', parent: basement.id, tiers: 1, look: 'wire' });
    await app.move(tote.code, level(2).id);
    const cable = await app.add({ name: 'HDMI cable', parent: tote.id });
    const drill = await app.add({ name: 'Drill', parent: level(2).id });
    const drawn = async ({ code }: Thing) =>
      (await app.detail(code)).racks!.map(({ shelf, levels }) => [
        shelf.name,
        shelf.look,
        levels.map(({ level, things }) => [level.tier, ...names(things)]),
      ]);
    const first = ['Metal rack 1', 'steel', [[4], [3], [2, 'Cable tote', 'Drill'], [1]]];
    expect(await drawn(basement)).toEqual([first, ['Metal rack 2', 'wire', [[1]]]]);
    for (const thing of [shelf, level(2), tote, cable, drill]) expect(await drawn(thing)).toEqual([first]);
    expect(await drawn(await app.add({ type: 'location', name: 'Garage' }))).toEqual([]);
  });

  it('is offered where a stationary bin is', () => {
    for (const parent of [null, basement, tote, level(1)]) expect(offeredTypes(parent)).toContain('shelf');
  });

  it('shows a tote that is dragged onto a level before the server knows', async () => {
    const { places } = await app.get<Overview>('/api/overview');
    const moved = movePlaces(places, new Map([[tote.id, level(3).id]]));
    const contents = (code: string) => moved.find((place) => place.code === code)!.contentCount;
    expect([contents(basement.code), contents(shelf.code), contents(level(3).code)]).toEqual([1, 1, 1]);
    expect(moved.filter(isTier).map(({ tier }) => tier)).toEqual([4, 3, 2, 1]);
    expect(destinationProblem(tote, shelf)).toEqual({ text: `Choose a level of ${tagged(shelf)}.`, tiers: shelf.code });
  });
});

describe('the places in a place', () => {
  const drawn = (nests: Nest[]): unknown[] => nests.map(({ place, inside }) => (inside.length > 0 ? [place.name, drawn(inside)] : place.name));

  it('are listed at any depth with the highest level first, and without what is not a place', async () => {
    const running = await startApp();
    const basement = await running.add({ type: 'location', name: 'Basement' });
    const cellar = await running.add({ type: 'location', name: 'Cellar', parent: basement.id });
    const response = await running.send('POST', '/api/shelves', { name: 'Rack', parent: basement.id, tiers: 2, count: 2 });
    const [first, second] = ((await response.json()) as Thing[]).filter(isTier) as [Thing, Thing];
    await running.add({ type: 'bin', name: 'Tote', parent: second.id });
    const cart = await running.add({ name: 'Cart', parent: cellar.id, holdsThings: true });
    const drawer = await running.add({ type: 'bin', name: 'Drawer', parent: cart.id });
    const drill = await running.add({ name: 'Drill', parent: drawer.id });

    const { places } = await running.get<Overview>('/api/overview');
    expect(drawn(nestsIn(places, basement.id))).toEqual([
      ['Cellar', ['Drawer']],
      ['Rack 1', ['Level 2', ['Level 1', ['Tote']]]],
      ['Rack 2', ['Level 2', 'Level 1']],
    ]);
    const having = [basement, cellar, second, first, cart, drawer, drill];
    expect(await Promise.all(having.map(async ({ code }) => (await running.detail(code)).hasPlaces))).toEqual([
      true, true, true, false, false, false, false,
    ]);
    await running.close();
  });

  it('keep the levels in their order, whatever they and other places are called', async () => {
    const running = await startApp();
    const garage = await running.add({ type: 'location', name: 'Garage' });
    const response = await running.send('POST', '/api/shelves', { name: 'Rack', parent: garage.id, tiers: 8, count: 3 });
    const levels = ((await response.json()) as Thing[]).filter(isTier);
    for (const { code, tier, id } of levels) {
      await running.send('PATCH', `/api/things/${code}`, { name: 'MBXDRAZK'[tier! - 1]! });
      for (const name of ['C', 'L', 'S', 'Y']) await running.add({ type: 'bin', name, parent: id });
    }
    const { places } = await running.get<Overview>('/api/overview');
    expect(nestsIn(places, garage.id).map(({ inside }) => inside.map(({ place }) => place.tier))).toEqual(
      Array.from({ length: 3 }, () => [8, 7, 6, 5, 4, 3, 2, 1]),
    );
    await running.close();
  });
});
