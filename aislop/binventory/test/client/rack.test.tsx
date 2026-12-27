// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { fit } from '../../src/client/rack.js';
import type { Standing, ThingType } from '../../src/shared/types.js';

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
