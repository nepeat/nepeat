import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Overview, Thing } from '../src/shared/types.js';
import { names, startApp, type TestApp } from './helpers.js';

let app: TestApp;
beforeEach(async () => { app = await startApp(); });
afterEach(async () => { await app.close(); });

const edit = (bin: Thing, patch: object) => app.send('PATCH', `/api/things/${bin.code}`, patch);
const rack = async () => (await (await app.send('POST', '/api/shelves', { name: 'Workshop', tiers: 1 })).json()) as [Thing, Thing];

it('finds colored bins by color and name without matching every slot or changing what a scan finds', async () => {
  const bin = await app.add({ type: 'bin', name: 'Tackle', binColor: 'yellow', split: { axis: 'across', cuts: [3] } });
  const child = await app.add({ type: 'bin', name: 'Hooks', parent: bin.id, portable: false, binColor: 'blue' });
  await app.add({ type: 'bin', name: 'Mailing box', binColor: 'brown' });
  expect(names(await app.search('YELLOW'))).toEqual(['Tackle']);
  expect(names(await app.search('yellow bin'))).toEqual(['Tackle']);
  expect(names(await app.search('hooks blue'))).toEqual(['Hooks']);
  expect(names(await app.search('brown box'))).toEqual(['Mailing box']);
  expect(await app.scan('blue')).toEqual([]);
  expect((await app.scan(child.code))[0]).toMatchObject({ binColor: 'blue', portable: false, path: [{ binColor: 'yellow' }] });
  expect((await app.detail(bin.id)).history.at(-1)).toMatchObject({ type: 'added', detail: { binColor: 'yellow' } });
});

it('takes the slot color from the parent without writing it to the slot or its contents', async () => {
  const [shelf, level] = await rack();
  const bin = await app.add({ type: 'bin', parent: level.id, binColor: 'stone', split: { axis: 'deep', cuts: [3] } });
  const [slot] = (await app.detail(bin.id)).contents as [Thing];
  const item = await app.add({ parent: slot.id, name: 'Clips' });
  expect(slot.binColor).toBe('stone');
  expect((await edit(slot, { binColor: 'black' })).status).toBe(409);
  expect((await edit(slot, { name: 'Small' })).status).toBe(200);
  expect(await app.db.first('SELECT bin_color FROM things WHERE id = ?', slot.id)).toEqual({ bin_color: null });
  const { version } = await app.detail(slot.id);
  await edit(bin, { binColor: 'clear' });
  expect((await edit(slot, { version, description: 'Spares' })).status).toBe(200);
  const overview = await app.get<Overview>('/api/overview');
  expect(overview.places.filter((thing) => thing.slot).map((thing) => thing.binColor)).toEqual(['clear', 'clear']);
  const { thing, racks } = await app.detail(item.id);
  expect(thing.binColor).toBeUndefined();
  expect(thing.path.map((each) => each.binColor)).toEqual([undefined, undefined, 'clear', 'clear']);
  expect(racks?.[0]?.levels[0]?.things[0]?.binColor).toBe('clear');
  expect((await app.detail(shelf.id)).racks).toEqual(racks);
  await edit(bin, { binColor: null });
  expect((await app.thing(slot.id)).binColor).toBeUndefined();
});

it('records only real changes, checks the edit version and does not mark a missing bin as seen', async () => {
  const room = await app.add({ type: 'location' });
  const bin = await app.add({ type: 'bin', parent: room.id });
  await app.count(room.id, []);
  const { version, thing, history } = await app.detail(bin.code);
  expect(thing.sighting).toBe('unverified');
  expect((await edit(bin, { version, binColor: 'red' })).status).toBe(200);
  expect((await edit(bin, { version, binColor: 'green' })).status).toBe(409);
  await edit(bin, { description: 'Top drawer' });
  expect((await app.thing(bin.id)).binColor).toBe('red');
  await edit(bin, { binColor: 'red' });
  await edit(bin, { binColor: 'black' });
  await edit(bin, { binColor: null });
  const after = await app.detail(bin.id);
  expect(after.thing).toEqual({ ...thing, description: 'Top drawer' });
  expect(after.history).toHaveLength(history.length + 4);
  expect(after.history.slice(0, 4)).toMatchObject([
    { type: 'bin_color', detail: { binColor: null, previousBinColor: 'black' } },
    { type: 'bin_color', detail: { binColor: 'black', previousBinColor: 'red' } },
    { type: 'edited', detail: { changes: [{ field: 'Description', before: '', after: 'Top drawer' }] } },
    { type: 'bin_color', detail: { binColor: 'red' } },
  ]);
});

it('rejects invalid colors and keeps them off shelves, levels, items and locations', async () => {
  const [shelf, level] = await rack();
  const colored = { binColor: 'blue' } as const;
  for (const type of ['asset', 'consumable', 'location'] as const) {
    expect((await app.send('POST', '/api/things', { type, ...colored })).status).toBe(409);
    expect((await edit(await app.add({ type }), colored)).status).toBe(409);
  }
  for (const place of [shelf, level]) expect((await edit(place, colored)).status).toBe(409);
  const bin = await app.add({ type: 'bin', ...colored });
  expect((await edit(bin, { binColor: '#000000' })).status).toBe(400);
  expect((await edit(bin, { type: 'location' })).status).toBe(200);
  expect((await app.thing(bin.code)).binColor).toBeUndefined();
});
