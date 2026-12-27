// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { fit } from '../../src/client/rack.js';
import type { OnLevel, Standing, ThingType } from '../../src/shared/types.js';

const standing = (name: string, type: ThingType): Standing => ({
  id: name,
  code: name,
  type,
  name,
  elevation: '',
  portable: true,
  sighting: 'seen',
  tier: null,
  state: 'stored',
  contentCount: 0,
});
const totes = (count: number) => Array.from({ length: count }, (_, index) => standing(`tote ${index + 1}`, 'bin'));
const jars = (count: number) => Array.from({ length: count }, (_, index) => standing(`jar ${index + 1}`, 'consumable'));
const shown = (things: Standing[], room: number, marked?: string) => {
  const { columns, more } = fit(things, room, marked);
  return [...columns.map((column) => column.map(({ name }) => name).join(' on ')), ...(more ? [more] : [])];
};

it('puts bins beside each other and loose things on top of each other', () => {
  expect(shown([...jars(3), ...totes(2)], 4)).toEqual(['tote 1', 'tote 2', 'jar 1 on jar 2', 'jar 3']);
});

it('says how many things there is no room for', () => {
  expect(shown(totes(4), 3)).toEqual(['tote 1', 'tote 2', 2]);
  expect(shown([...totes(1), ...jars(12)], 3)).toEqual(['tote 1', 'jar 1 on jar 2', 10]);
  expect(shown(totes(2), 1)).toEqual([2]);
});

it('never leaves out what is marked', () => {
  expect(shown(totes(7), 3, 'tote 6')).toEqual(['tote 6', 'tote 2', 5]);
  expect(shown(totes(7), 3, 'tote 2')).toEqual(['tote 1', 'tote 2', 5]);
});

const shelves = (count: number, on: OnLevel[] = []) =>
  Array.from({ length: count }, (_, index): OnLevel => {
    const shelf = { ...standing(`shelf ${index + 1}`, 'bin'), tier: 0 };
    return { ...shelf, rack: { shelf: { ...shelf, look: 'steel' }, levels: [{ level: standing('level', 'bin'), things: on }] } };
  });

it('gives a shelf the room that the others leave to it', () => {
  const width = (things: OnLevel[], room: number) => fit(things, room, undefined, [1, 2]).shelf;
  expect(width(shelves(1), 5)).toBe(2);
  expect(width([...totes(2), ...shelves(1)], 3.5)).toBe(1.5);
  expect(width([...totes(9), ...shelves(1)], 3)).toBe(1);
  expect(width(shelves(2), 3)).toBe(1.5);
});

it('puts shelves first, so that they are the last to be left out', () => {
  expect(shown([...totes(5), ...shelves(1)], 3)).toEqual(['shelf 1', 'tote 1', 4]);
  expect(shown([...totes(5), ...shelves(2)], 3, 'tote 5')).toEqual(['shelf 1', 'tote 5', 5]);
  expect(shown([...shelves(1), ...totes(5)], 3, 'tote 5')).toEqual(['shelf 1', 'tote 5', 4]);
});

it('never leaves out the shelf with what is marked on it', () => {
  const [hidden] = shelves(1, shelves(1, totes(1)));
  expect(shown([...shelves(4), { ...hidden!, name: 'full shelf' }], 3, 'tote 1')).toEqual(['shelf 1', 'full shelf', 3]);
});
