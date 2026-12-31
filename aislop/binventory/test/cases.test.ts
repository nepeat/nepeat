import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import * as ids from '../src/server/ids.js';
import { compartmentAt, compartmentsOf, DEFAULT_GRID, dividersOf, isGrid, resizeGrid, type Grid } from '../src/shared/cases.js';
import { labelOf } from '../src/shared/picture.js';
import type { Thing } from '../src/shared/types.js';
import { save, startAssistant, type Assistant } from './assistant.js';
import { startApp, type TestApp } from './helpers.js';

const names = (grid: Grid) => compartmentsOf(grid).map(({ name }) => name);
const turn = (grid: Grid, first: string, second: string) =>
  dividersOf(grid).find(({ between }) => between.join() === [first, second].join())?.next;

describe('the compartments of a case', () => {
  it('has 18 of them, joins neighbors and separates them again', () => {
    expect(names(DEFAULT_GRID)).toHaveLength(18);
    expect(names(DEFAULT_GRID).at(-1)).toBe('C6');
    const wide = turn(DEFAULT_GRID, 'A1', 'A2')!;
    expect(wide).toEqual({ rows: 3, columns: 6, joined: ['A1:A2'] });
    expect(names(wide).slice(0, 3)).toEqual(['A1', 'A3', 'A4']);
    expect([compartmentAt(wide, 'A2'), compartmentAt(wide, 'A3'), compartmentAt(wide, 'D1'), compartmentAt(null, 'A1')]).toEqual(['A1', 'A3', undefined, undefined]);
    expect(turn(wide, 'A1', 'A2')).toEqual(DEFAULT_GRID);
    expect(turn(wide, 'A1', 'B1')).toBeUndefined();
    const square = turn(turn(wide, 'B1', 'B2')!, 'A1', 'B1')!;
    expect(square.joined).toEqual(['A1:B2']);
    expect(turn(square, 'A1', 'B1')!.joined).toEqual(['A1:A2', 'B1:B2']);
    expect(turn(square, 'A1', 'A2')!.joined).toEqual(['A1:B1', 'A2:B2']);
  });

  it('keeps what is joined where there is still room, and knows a wrong case', () => {
    const grid = { rows: 3, columns: 6, joined: ['A1:A2', 'C5:C6'] };
    expect(resizeGrid(grid, { rows: 3, columns: 5 })).toEqual({ rows: 3, columns: 5, joined: ['A1:A2'] });
    for (const joined of [['A1:A7'], ['A2:A1'], ['A1:A1'], ['A1:A2', 'A2:A3'], ['A1:D1'], ['A1']]) expect(isGrid({ ...DEFAULT_GRID, joined })).toBe(false);
  });
});

describe('a toolbox and its cases', () => {
  let app: TestApp;
  let room: Thing;
  let box: Thing;
  let cases: Thing[];
  const contents = async (thing: Thing) => (await app.detail(thing.id)).contents;
  const arrange = async (thing: Thing, layout: object) =>
    app.send('POST', `/api/things/${thing.id}/organizer`, { version: (await app.detail(thing.id)).splitVersion, ...layout });
  const undo = (moved: Thing) => app.act(moved.id, 'move/undo', { movedAt: moved.lastSeenAt });

  beforeEach(async () => {
    app = await startApp();
    room = await app.add({ type: 'location', name: 'Studio' });
    box = await app.add({ type: 'bin', name: 'Fasteners', parent: room.id, binColor: 'yellow', toolbox: { slots: 4, cases: [{ name: '' }, null, { name: 'Fuses' }, { name: '', grid: { rows: 2, columns: 4 } }] } });
    cases = await contents(box);
  });
  afterEach(() => app.close());

  it('comes with a case in each slot, each with a code of its own', async () => {
    expect(box).toMatchObject({ toolbox: { slots: 4 }, portable: true, contentCount: 3 });
    expect(cases.map(({ name, drawer, grid }) => [name, drawer, grid])).toEqual([
      ['Case', '1', DEFAULT_GRID], ['Fuses', '3', DEFAULT_GRID], ['Case', '4', { rows: 2, columns: 4 }],
    ]);
    expect(new Set(cases.map(({ code }) => code)).size).toBe(3);
    const whole = await app.add({ type: 'bin', toolbox: { slots: 2 } });
    expect(whole.name).toBe('Toolbox');
    expect((await contents(whole)).map(({ drawer }) => drawer)).toEqual(['1', '2']);
    expect(labelOf(cases[1]!)).toMatchObject({ name: 'Fuses', code: cases[1]!.code });
    expect(labelOf(cases[0]!)).toMatchObject({ name: 'Fasteners\nCase', code: cases[0]!.code });
  });

  it('keeps an empty slot, trades cases and takes both back', async () => {
    const [first, fuses] = cases as [Thing, Thing];
    const bench = await app.act(fuses.id, 'move', { to: room.id });
    expect(bench.drawer).toBeUndefined();
    expect(bench.grid).toEqual(DEFAULT_GRID);
    expect((await app.detail(first.id)).nearbyDrawers).toHaveLength(2);
    expect((await undo(bench)).drawer).toBe('3');
    const traded = await app.act(fuses.id, 'move', { to: box.id, drawer: '1', swap: first.id, fromDrawer: '3' });
    expect([traded.drawer, (await app.thing(first.id)).drawer]).toEqual(['1', '3']);
    expect((await undo(traded)).drawer).toBe('3');
    expect((await app.thing(first.id)).drawer).toBe('1');
    const loose = await app.add({ type: 'bin', name: 'Pouch', parent: box.id });
    expect((await app.move(loose.id, box.id, { drawer: '2' })).status).toBe(409);
    expect((await app.move(fuses.id, box.id, { drawer: '5' })).status).toBe(409);
    expect((await app.move(fuses.id, box.id, { drawer: '4' })).status).toBe(409);
    expect((await arrange(box, { toolbox: { slots: 2 } })).status).toBe(204);
    expect((await contents(box)).filter(({ drawer }) => drawer).map(({ id }) => id)).toEqual([first.id]);
  });

  it('says where something lies down to the compartment, and finds it there', async () => {
    const fuses = cases[1]!;
    const nextId = vi.spyOn(ids, 'randomId').mockReturnValueOnce('k7f3qx'.padEnd(26, 'z'));
    onTestFinished(() => nextId.mockRestore());
    const thing = await app.add({ type: 'consumable', name: 'Glass fuse', quantity: 8, parent: fuses.id, compartment: 'B4' });
    expect(thing.compartment).toBe('B4');
    expect(thing.path.map(({ name, drawer }) => [name, drawer])).toEqual([['Studio', undefined], ['Fasteners', undefined], ['Fuses', '3']]);
    for (const query of ['b4', 'fasteners b4', 'case 3 b4', 'glass b4']) expect((await app.search(query)).map(({ id }) => id)).toContain(thing.id);
    for (const query of ['b5', 'case 1 b4']) expect((await app.search(query)).map(({ id }) => id)).not.toContain(thing.id);
    const moved = await app.act(thing.id, 'move', { to: fuses.id, compartment: 'C2' });
    expect(moved.compartment).toBe('C2');
    const [event] = (await app.detail(thing.id)).history;
    expect(event).toMatchObject({ to: { name: 'Fasteners, Case 3: Fuses' }, detail: { fromCompartment: 'B4', toCompartment: 'C2' } });
    expect((await app.move(thing.id, fuses.id, { fromCompartment: 'B4', compartment: 'A1' })).status).toBe(409);
    expect((await app.act(thing.id, 'move', { to: fuses.id, compartment: null })).compartment).toBeUndefined();
  });

  it('joins two full compartments without losing anything, and separates them as they were', async () => {
    const fuses = cases[1]!;
    const lay = (name: string, compartment: string) => app.add({ name, parent: fuses.id, compartment });
    const [glass, blade] = [await lay('Glass', 'A1'), await lay('Blade', 'A2')];
    const where = async () => (await contents(fuses)).map(({ name, compartment }) => [name, compartment]);
    expect((await arrange(fuses, { grid: { ...DEFAULT_GRID, joined: ['A1:A2'] } })).status).toBe(204);
    expect(await where()).toEqual([['Blade', 'A1'], ['Glass', 'A1']]);
    expect((await app.search('a2 fuses')).map(({ id }) => id).sort()).toEqual([glass.id, blade.id].sort());
    await arrange(fuses, { grid: DEFAULT_GRID });
    expect(await where()).toEqual([['Glass', 'A1'], ['Blade', 'A2']]);
    await arrange(fuses, { grid: { rows: 3, columns: 1 } });
    expect(await where()).toEqual([['Glass', 'A1'], ['Blade', undefined]]);
    await arrange(fuses, { grid: DEFAULT_GRID });
    expect(await where()).toEqual([['Glass', 'A1'], ['Blade', 'A2']]);
    expect((await arrange(fuses, { grid: null })).status).toBe(409);
    await app.act(fuses.id, 'move', { to: room.id });
    expect((await arrange(fuses, { grid: null })).status).toBe(204);
    expect(await where()).toEqual([['Blade', undefined], ['Glass', undefined]]);
  });

  it('keeps the compartment through use, a count and a loan, and forgets it on a move', async () => {
    const fuses = cases[1]!;
    const tester = await app.add({ name: 'Tester', parent: fuses.id, compartment: 'C6' });
    const at = async () => (await app.thing(tester.id)).compartment;
    await app.act(tester.id, 'pick', { inUse: true });
    await app.act(tester.id, 'move', { to: fuses.id });
    expect(await at()).toBe('C6');
    await app.count(fuses.code, []);
    await app.count(fuses.code, []);
    await app.count(fuses.code, [tester.id]);
    expect(await app.thing(tester.id)).toMatchObject({ compartment: 'C6', sighting: 'seen' });
    const { lendVersion } = await app.detail(tester.id);
    const { id } = await (await app.send('POST', `/api/loans/${tester.id}`, { borrower: 'Robin', version: lendVersion })).json() as { id: number };
    expect(await at()).toBeUndefined();
    await app.send('POST', `/api/loans/${tester.id}/return`, { loan: id, to: fuses.id });
    expect(await at()).toBe('C6');
    await app.act(tester.id, 'move', { to: cases[0]!.id });
    expect(await at()).toBeUndefined();
    await app.act(tester.id, 'move', { to: fuses.id });
    expect(await at()).toBeUndefined();
  });

  it('puts a small bin back into its compartment, and moves several things into one', async () => {
    const [first, fuses] = cases as [Thing, Thing];
    const pouch = await app.add({ type: 'bin', name: 'Pouch', parent: fuses.id, compartment: 'A3' });
    const inside = await app.add({ name: 'Needle', parent: pouch.id });
    expect(inside.path.at(-1)).toMatchObject({ name: 'Pouch', compartment: 'A3' });
    const away = await app.act(pouch.id, 'move', { to: first.id, compartment: 'B1' });
    expect(away.compartment).toBe('B1');
    expect((await undo(away)).compartment).toBe('A3');
    const placed = ({ id, path, state, sighting, lastSeenAt }: Thing) => ({ id, path: path.map((node) => node.id), state, sighting, lastSeenAt });
    const items = [placed(await app.thing(pouch.id)), placed(await app.add({ name: 'Thread', parent: fuses.id, compartment: 'A3' }))];
    const to = { id: fuses.id, path: fuses.path.map(({ id }) => id) };
    expect((await app.send('POST', '/api/moves', { items, to })).status).toBe(409);
    expect((await app.send('POST', '/api/moves', { items, to, compartment: 'C1' })).status).toBe(204);
    expect((await contents(fuses)).map(({ compartment }) => compartment)).toEqual(['C1', 'C1']);
  });

  it('refuses what is not a case, and what a case cannot be', async () => {
    const crate = await app.add({ type: 'bin', name: 'Crate' });
    const status = async (input: object) => (await app.send('POST', '/api/things', input)).status;
    expect(await status({ name: 'Nut', parent: crate.id, compartment: 'A1' })).toBe(409);
    expect(await status({ name: 'Nut', parent: cases[0]!.id, compartment: 'D1' })).toBe(409);
    expect(await status({ name: 'Nut', compartment: 'A1' })).toBe(409);
    expect(await status({ type: 'asset', grid: DEFAULT_GRID })).toBe(409);
    expect(await status({ type: 'bin', grid: DEFAULT_GRID, toolbox: { slots: 4 } })).toBe(409);
    expect(await status({ type: 'bin', grid: { ...DEFAULT_GRID, joined: ['A1:C7'] } })).toBe(400);
    expect(await status({ type: 'bin', toolbox: { slots: 1, cases: [null, null] } })).toBe(400);
    expect((await arrange(box, { grid: DEFAULT_GRID })).status).toBe(409);
    expect((await arrange(crate, {})).status).toBe(400);
    expect((await app.send('POST', `/api/things/${box.id}/split`, { version: (await app.detail(box.id)).splitVersion, split: { axis: 'across', cuts: [3] } })).status).toBe(409);
    const bin = await app.add({ type: 'bin' });
    await arrange(bin, { grid: { rows: 1, columns: 2 } });
    expect(await app.thing(bin.id)).toMatchObject({ name: 'Case', grid: { rows: 1, columns: 2 } });
  });
});

describe('the assistant', () => {
  let app: TestApp;
  let assistant: Assistant;
  let close: () => Promise<void>;
  beforeEach(async () => ({ app, assistant, close } = await startAssistant()));
  afterEach(() => close());

  it('adds a box with its cases in one call, fills compartments and takes out a divider', async () => {
    const { added: [box] } = await assistant<{ added: [{ code: string; cases: { code: string; drawer: string }[] }] }>('add', {
      things: [{ type: 'bin', name: 'Fasteners', binColor: 'yellow', toolbox: { slots: 4 } }], ...save(),
    });
    expect(box.cases.map(({ drawer }) => drawer)).toEqual(['1', '2', '3', '4']);
    const third = box.cases[2]!.code;
    await assistant('add', { place: third, things: [{ name: 'Nuts', compartment: 'B4' }, { name: 'Bolts', compartment: 'B5' }], ...save() });
    const found = await assistant<{ things: { code: string; path: string[]; compartment: string }[] }>('find', { query: 'Nuts' });
    expect(found.things).toMatchObject([{ path: ['Fasteners', 'Case 3', 'B4'], compartment: 'B4' }]);
    const grid = { ...DEFAULT_GRID, joined: ['B4:B5'] };
    await assistant('edit', { edits: [{ code: third, patch: { grid } }], ...save() });
    expect(await assistant('look', { code: third })).toMatchObject({ grid, contents: [{ compartment: 'B4' }, { compartment: 'B4' }] });
    expect(await assistant('edit', { edits: [{ code: third, patch: { grid: { rows: 1, columns: 6 } } }] })).toMatchObject({ edited: [{ loose: [{}, {}] }] });
    const codes = (await app.detail(third)).contents.map(({ code }) => code);
    expect(await assistant('move', { codes, to: third, compartment: 'A1', ...save() })).toMatchObject({ moved: [{ compartment: 'A1' }, { compartment: 'A1' }] });
    expect(await assistant('move', { codes: [third], to: box.code, drawer: '1', swap: box.cases[0]!.code, ...save() })).toMatchObject({ moved: [{ drawer: '1' }, { drawer: '3' }] });
  });
});
