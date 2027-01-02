import { expect, test } from 'vitest';
import { about, dated, difference, lastDay, long, marked, searchState, shelves, timeline, yearStep } from '../src/client/rules.js';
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

test('deadlines appear at Today on the last day of the printed period; payments stay a week', () => {
  const papers = [paper('rent', '2026-12-01', { due: '2026-12', ends: '2026' })];
  const { ahead, current, months } = timeline({ ...home, papers, today: '2026-12-31' });
  expect(ahead).toEqual([]);
  expect(current.map(event => event.kind)).toEqual(['due', 'ends']);
  expect(months.get('2026-12')).toEqual(papers);
  expect(timeline({ ...home, papers, today: '2027-01-07' }).current.map(event => event.kind)).toEqual(['due']);
  expect(timeline({ ...home, papers, today: '2027-01-08' }).current).toEqual([]);
});

test('months follow their days and years follow their months without adding a day to a label', () => {
  const { months, ahead } = timeline({ ...home, papers: [
    paper('year', '2023', { due: '2026' }), paper('month', '2023-04', { ends: '2027-02' }),
    paper('day', '2023-04-01', { due: '2026-12' }), paper('prior', '2022-12-31', { ends: '2026-11' }),
  ] });
  expect([...months.keys()]).toEqual(['2023-04', '2023', '2022-12']);
  expect(months.get('2023-04')?.map(p => p.id)).toEqual(['day', 'month']);
  expect(ahead.map(e => long(e.date))).toEqual(['February 2027', '2026', 'December 2026']);
  expect(lastDay('2024-02')).toBe('2024-02-29');
});

test('an upload day places a paper in the timeline and is never written like a date', () => {
  const upload = paper('photo', null, { added: '2026-12-02' });
  const papers = [paper('before', '2026-12-01'), upload, paper('after', '2026-12-03'), paper('month', '2026-12')];
  expect(timeline({ ...home, papers }).months.get('2026-12')?.map(p => p.id)).toEqual(['after', 'photo', 'before', 'month']);
  expect(dated(upload, long)).toBe('Added Dec 2, 2026');
  const later = { ...upload, date: '2023', added: undefined };
  expect([...timeline({ ...home, papers: [papers[0]!, later] }).months.keys()]).toEqual(['2026-12', '2023']);
  expect(dated(later, long)).toBe('2023');
});

test('the day of the email goes before the upload day and after a date, and says what it is', () => {
  const receipt = paper('receipt', null, { added: '2027-01-01', emailed: '2026-12-03' });
  expect([...timeline({ ...home, papers: [receipt] }).months.keys()]).toEqual(['2026-12']);
  expect(dated(receipt, long)).toBe('Emailed Dec 3, 2026');
  expect(dated({ ...receipt, date: '2026-11' }, long)).toBe('November 2026');
});

test('dated manuals and datasheets stay on their shelves and on the timeline', () => {
  const thing = { name: 'Pump', tag: '#ef', path: [] };
  const manual = paper('Guide', '2023-04', { thing });
  const sheet = paper('Speeds', '2023', { kind: 'Datasheet' });
  const papers = [manual, sheet, paper('Receipt', '2023-04-01', { kind: 'Receipt', thing })];
  expect(shelves(papers).map(s => [s.name, s.papers.map(p => p.id)])).toEqual([
    ['Datasheets', ['Speeds']], ['Pump', ['Guide', 'Receipt']],
  ]);
  const { months } = timeline({ ...home, papers });
  expect(months.get('2023-04')).toContainEqual(manual);
  expect(months.get('2023')).toEqual([sheet]);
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

test('references keep their dates and appear once on a library shelf', () => {
  const thing = { name: 'Pump', tag: '#ef', path: [] };
  const rates = paper('Rates', '2026-10-01', { kind: 'Reference' });
  const standard = paper('Standard', '2026-01-02', { kind: 'Reference', thing });
  const result = shelves([rates, standard, paper('A', null, { thing })]);
  expect(result.map(s => [s.name, s.papers.map(p => p.id)])).toEqual([
    ['Pump', ['Standard', 'A']], ['References', ['Rates']],
  ]);
  expect(timeline({ ...home, papers: [rates] }).months.get('2026-10')).toEqual([rates]);
});

const line = (value: string | null): Line => ({
  key: 'line:a', name: 'Apples', kind: 'item',
  amount: { value, state: value ? 'found' : 'missing', sure: 1, unsure: !value, corrected: false, place: null, choices: [] },
});
test('payments and subtotals do not fill gaps in charges', () => {
  expect(difference('USD8.00', [line('USD9.00'), { ...line('USD-1.00'), kind: 'discount' },
    { ...line('USD8.00'), kind: 'subtotal' }, { ...line('USD-3.00'), kind: 'payment' }])).toBeNull();
  expect(difference('USD8.00', [line('USD5.00'), { ...line('USD3.00'), kind: 'payment' }])).toBe('USD3.00');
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

test('an estimate has its minus before the sign, and small ones are not $0', () => {
  expect([-38.08, 172.4, 0.36, 790123.45].map(about)).toEqual(['about -$38', 'about $172', 'about $0.36', 'about $790,123']);
});

test('words are marked in Latin letters as a whole and in Japanese or Chinese inside a run', () => {
  const marks = (text: string, words: string[]) => marked(text, words).filter((_, i) => i % 2);
  expect(marks('月に一度、糸くずフィルターを掃除。Clean the filter, not filters.', ['フィルター', 'filter'])).toEqual(['フィルター', 'filter']);
  expect(marks('本期应还款额已扣款', ['还款'])).toEqual(['还款']);
  expect(marks('Halden W7-B (new)', ['w7-b', '(new)'])).toEqual(['W7-B', '(new)']);
  expect(marked('nothing to mark', [])).toEqual(['nothing to mark']);
  expect(marked('a b', ['b']).join('')).toBe('a b');
});

test('the strip names fewer years when there are many', () => {
  expect([yearStep(4, 9), yearStep(18, 9), yearStep(66, 9), yearStep(66, 24)]).toEqual([1, 2, 10, 5]);
});
