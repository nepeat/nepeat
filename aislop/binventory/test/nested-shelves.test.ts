import { afterEach, beforeEach, expect, it } from 'vitest';
import { isShelf, type RackView, type Thing } from '../src/shared/types.js';
import { names, startApp, type TestApp } from './helpers.js';

let app: TestApp;
let basement: Thing;
let rack: Shelf;
let tower: Shelf;

/** A shelf with its levels from the lowest up. */
type Shelf = [Thing, ...Thing[]];

async function addShelf(name: string, parent: Thing, tiers: number, more = {}): Promise<Shelf> {
  const response = await app.send('POST', '/api/shelves', { name, parent: parent.id, tiers, ...more });
  const [shelf, ...levels] = (await response.json()) as Shelf;
  return [shelf, ...levels.reverse()];
}
const racksOf = async ({ code }: Thing) => (await app.detail(code)).racks!;

/** The names of what is drawn, with the levels of each shelf from the top down. */
const drawn = ({ shelf, levels }: RackView): unknown => ({
  [shelf.name]: levels.map(({ things }) => things.map((thing) => (thing.rack ? drawn(thing.rack) : thing.name))),
});

beforeEach(async () => {
  app = await startApp();
  basement = await app.add({ type: 'location', name: 'Basement' });
  rack = await addShelf('Rack', basement, 2);
  tower = await addShelf('Tower', rack[2]!, 3, { look: 'wire', portable: true });
});
afterEach(() => app.close());

it('sends a shelf with every shelf that stands on it, and what is on those', async () => {
  const doll = await addShelf('Doll shelf', tower[2]!, 1);
  await app.add({ name: 'Teacup', parent: doll[1]!.id });
  const tote = await app.add({ type: 'bin', name: 'Tote', parent: tower[3]!.id });
  await app.add({ name: 'Cable', parent: tote.id });
  await app.add({ name: 'Drill', parent: rack[1]!.id });
  const racks = await racksOf(rack[0]);
  expect(racks.map(drawn)).toEqual([{ Rack: [[{ Tower: [['Tote'], [{ 'Doll shelf': [['Teacup']] }], []] }], ['Drill']] }]);
  expect(racks[0]!.levels[0]!.things[0]!.rack!.shelf).toMatchObject({ look: 'wire', portable: true, contentCount: 2 });
  expect(await racksOf(tower[0])).toEqual([racks[0]!.levels[0]!.things[0]!.rack]);
  expect(await racksOf(basement)).toEqual(racks);
  expect((await racksOf(rack[2]!)).map(({ shelf }) => shelf.name)).toEqual(['Tower']);
});

it('sends the shelf on the floor for something on a shelf that stands on it', async () => {
  const doll = await addShelf('Doll shelf', tower[2]!, 1);
  const teacup = await app.add({ name: 'Teacup', parent: doll[1]!.id });
  const tote = await app.add({ type: 'bin', name: 'Tote', parent: tower[3]!.id });
  const cable = await app.add({ name: 'Cable', parent: tote.id });
  const racks = await racksOf(rack[0]);
  for (const thing of [teacup, tote, cable, tower[1]!, doll[1]!]) expect(await racksOf(thing)).toEqual(racks);
});

it('sends a shelf in a bin alone, because the drawing ends at the bin', async () => {
  const crate = await app.add({ type: 'bin', name: 'Crate', portable: false, parent: rack[1]!.id });
  const packed = await addShelf('Packed shelf', crate, 1);
  const cup = await app.add({ name: 'Cup', parent: packed[1]!.id });
  expect((await racksOf(cup)).map(drawn)).toEqual([{ 'Packed shelf': [['Cup']] }]);
  expect((await racksOf(rack[0])).map(drawn)).toEqual([{ Rack: [[{ Tower: [[], [], []] }], ['Crate']] }]);
});

it('leaves out a shelf that was moved away, and draws it where it went', async () => {
  const garage = await app.add({ type: 'location', name: 'Garage' });
  await app.move(tower[0].code, garage.id);
  expect((await racksOf(rack[0])).map(drawn)).toEqual([{ Rack: [[], []] }]);
  expect(names((await app.detail(garage.code)).contents.filter(isShelf))).toEqual(['Tower']);
  expect((await racksOf(garage)).map(drawn)).toEqual([{ Tower: [[], [], []] }]);
});

it('keeps the levels in their order, whatever they and the things on them are called', async () => {
  const [tall, ...levels] = await addShelf('Tall shelf', rack[1]!, 8);
  for (const [index, name] of ['M', 'B', 'X', 'D', 'R', 'A', 'Z', 'K'].entries()) {
    await app.send('PATCH', `/api/things/${levels[index]!.code}`, { name });
    for (const thing of ['C', 'L', 'S', 'Y']) await app.add({ type: 'bin', name: `${thing}${index}`, parent: levels[index]!.id });
  }
  const [{ levels: drawnLevels }] = (await racksOf(rack[0]))[0]!.levels[1]!.things.map(({ rack }) => rack!) as [RackView];
  expect(drawnLevels.map(({ level }) => level.tier)).toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
  expect(names(drawnLevels[0]!.things)).toEqual(['C7', 'L7', 'S7', 'Y7']);
  expect((await racksOf(tall))[0]!.levels).toEqual(drawnLevels);
});
