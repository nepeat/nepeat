import { expect, test } from 'vitest';
import { difference, searchState, shelves, timeline } from '../src/client/rules.js';
import type { Card, Catalog, Line, Results } from '../src/shared/types.js';

const paper = (id: string, date: string | null, overrides: Partial<Card> = {}): Card => ({
  id, date, title: id, kind: 'Manual', pages: 1, ready: 1, plain: true, unsure: [], ...overrides,
});
const home: Catalog = {
  today: '2026-12-30', queue: [], through: 'a', unseen: false,
  papers: [
    paper('old', '2024-12-01', { due: '2027-01-01', ends: '2027-06-02' }),
    paper('new', '2026-12-30', { due: '2026-12-30', ends: '2027-07-01' }),
    paper('middle', '2026-12-02', { ends: '2026-12-31' }),
    paper('manual', null),
  ],
};

test('months and days descend, only the next six months appear above today', () => {
  const { months, ahead } = timeline(home);
  expect([...months.keys()]).toEqual(['2026-12', '2024-12']);
  expect(months.get('2026-12')?.map(p => p.id)).toEqual(['new', 'middle']);
  expect(ahead.map(x => x.date)).toEqual(['2027-06-02', '2027-01-01', '2026-12-31']);
  expect(ahead.slice(-2).map(x => x.kind)).toEqual(['due', 'ends']);
});

test('an undated paper is shelved by thing, repeated maker or kind; a receipt shares its thing', () => {
  const thing = { name: 'Pump', tag: '#ef', path: [] };
  const result = shelves([
    paper('A', null, { thing }), paper('B', '2025-10-01', { thing: { ...thing }, kind: 'Receipt' }),
    paper('C', null, { maker: 'Index' }), paper('D', null, { maker: 'Index' }),
    paper('E', null, { maker: 'Other' }),
  ]);
  expect(result.map(s => [s.name, s.papers.map(p => p.id)])).toEqual([
    ['Index', ['C', 'D']], ['Manuals', ['E']], ['Pump', ['A', 'B']],
  ]);
});

const line = (value: string | null): Line => ({
  key: 'line:a', name: 'Apples', kind: 'item',
  amount: { value, state: value ? 'found' : 'missing', sure: 1, unsure: !value, corrected: false, place: null, choices: [] },
});
test('bills reconcile in the original currency without floating point or double-counted discounts', () => {
  expect(difference('USD0.30', [line('USD0.1'), line('USD0.20')])).toBeNull();
  expect(difference('EUR312.00', [line('EUR306.00'), line('EUR-2.00')])).toBe('EUR8.00');
  expect(difference('JPY10', [line('JPY11')])).toBe('JPY-1');
  expect(difference('USD1.00', [line('USD1.01')])).toBe('USD-0.01');
  for (const lines of [[], [line(null)], [line('CAD1.00')]]) expect(difference('USD2.00', lines)).toBeNull();
});

test('empty results only apply after settling and to the current query', () => {
  const empty: Results = { understood: 'filter', words: [], found: [], almost: [] };
  expect(searchState('  ', 'filter', empty)).toBe('idle');
  expect(searchState('filter', 'filt', empty)).toBe('typing');
  expect(searchState('filter', 'filter')).toBe('typing');
  expect(searchState('filter', 'filter', empty)).toBe('empty');
  expect(searchState('filter', 'filter', { ...empty, found: [{ id: 'a', lines: [], passages: [] }] })).toBe('found');
});
