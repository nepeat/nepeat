// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { mergeAttributes, mergeEdit } from '../../src/client/edit-changes.js';
import type { Draft } from '../../src/client/thing-draft.js';

it('reapplies tag additions and removals without dropping another edit, and keeps a price with its currency', () => {
  const before = { price: '12', currency: 'USD', version: 'first' } as Draft;
  const mine = { ...before, price: '13', originalTags: ['Red', 'Green'], tags: ['Green', 'Blue'] };
  const latest = { ...before, version: 'second', currency: 'EUR' };
  const tags = ['Red', 'Orange'];
  expect(mergeEdit(before, mine, latest, tags)).toEqual({
    draft: { ...mine, version: 'second', originalTags: tags, tags: ['Orange', 'Blue'] },
    conflicts: ['Price'],
  });
});

it('keeps a local removal and matches a newly defined attribute by name when loading the latest', () => {
  const size = { id: 3, name: 'Size', value: 'Large', type: 'text' as const };
  const material = { name: 'Material', value: 'Steel', type: 'text' as const };
  const conflicts: string[] = [];
  expect(mergeAttributes([size], [material], [
    { ...size, value: 'Small' }, { ...material, id: 4, name: 'material', value: 'Plastic' },
  ], conflicts)).toEqual([{ ...material, id: 4, name: 'material' }]);
  expect(conflicts).toEqual(['Size', 'Material']);
});
