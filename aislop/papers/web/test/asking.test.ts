import { expect, test } from 'vitest';
import { answer, coverResults, coverWords, everything, finder, fromAddress, nextSort, sift, sorted, spelled, toAddress, type Ask } from '../src/client/asking.js';
import { compile } from '../src/client/matches.js';
import { shelves } from '../src/client/rules.js';
import type { Card } from '../src/shared/types.js';

const card = (id: string, more: Partial<Card> = {}): Card =>
  ({ id, title: id, kind: 'Bill', date: null, unsure: [], pages: 1, ready: 1, plain: false, ...more });
const pump = { name: 'Pump', tag: 'BV-7', path: [] };
const papers = [
  card('a', { sender: 'Tall Heron', date: '2026-03-04', amount: 'USD12.50' }),
  card('b', { sender: 'Tall Heron', date: '2025', amount: 'EUR40.00', estimate: { usd: 43, rate: 1.08, day: '2025-12-31' } }),
  card('c', { kind: 'Manual', maker: 'Corbel', thing: pump }),
  card('d', { kind: 'Letter', sender: 'Mira Test', date: '2026-07', unsure: ['date'], original: pump, amount: 'JPY900' }),
];
const ask = (more: Partial<Ask> = {}): Ask => ({ ...everything('list'), ...more });
const ids = (docs: Card[]) => docs.map(doc => doc.id).join('');
const open = () => false;

test('an address gives back what it was made from', () => {
  const full = ask({ q: 'rent & water #2', kind: ['Bill', 'A&B'], sender: ['Tall Heron'], thing: ['BV-7'], year: ['2026', 'none'],
    from: '2026-01-02', to: '2026-12-31', min: 1.5, max: 300, look: true, sort: '-amount' });
  expect(fromAddress(toAddress(full, open), papers, 'shelves')).toEqual(full);
  expect(fromAddress('', papers, 'list')).toEqual(everything('list'));
  expect(fromAddress('view=grid&sort=size&from=soon&min=x&look=2', papers, 'shelves')).toEqual(everything('shelves'));
});

test('an address does not show what redaction covers, and still finds a filter again', () => {
  const covered = (text: string) => /mira/i.test(text);
  const text = toAddress(ask({ q: 'letter from Mira', sender: ['Mira Test', 'Tall Heron'] }), covered);
  expect(decodeURIComponent(text)).not.toMatch(/mira/i);
  const back = fromAddress(text, papers, 'list');
  expect(back.sender).toEqual(['Mira Test', 'Tall Heron']);
  expect(back.q).toBe('');
});

test('filters of one kind add up and different ones narrow down', () => {
  expect(ids(sift(papers, ask({ kind: ['Bill', 'Manual'] })).shown)).toBe('abc');
  expect(ids(sift(papers, ask({ kind: ['Bill', 'Manual'], sender: ['Corbel'] })).shown)).toBe('c');
  expect(ids(sift(papers, ask({ thing: ['BV-7'] })).shown)).toBe('cd');
  expect(ids(sift(papers, ask({ year: ['none'] })).shown)).toBe('c');
  expect(ids(sift(papers, ask({ look: true })).shown)).toBe('d');
  expect(ids(sift(papers, ask({ min: 40 })).shown)).toBe('b');
  expect(ids(sift(papers, ask({ max: 40 })).shown)).toBe('a');
});

test('a date that is only a month or a year is in a range that touches it', () => {
  expect(ids(sift(papers, ask({ from: '2026-07-15' })).shown)).toBe('d');
  expect(ids(sift(papers, ask({ from: '2025-06-01', to: '2026-03-04' })).shown)).toBe('ab');
});

test('a choice counts the papers with it and everything else that is set', () => {
  const { counts } = sift(papers, ask({ kind: ['Bill'], year: ['2026'] }));
  expect([...counts.kind]).toEqual([['Bill', 1], ['Letter', 1]]);
  expect([...counts.year]).toEqual([['2026', 1], ['2025', 1]]);
  expect([...counts.sender]).toEqual([['Tall Heron', 1]]);
  expect(counts.look).toBe(0);
});

test('papers without the value come last both ways', () => {
  expect(ids(sorted(papers, 'date'))).toBe('badc');
  expect(ids(sorted(papers, '-date'))).toBe('dabc');
  expect(ids(sorted(papers, 'amount'))).toBe('abcd');
  expect(ids(sorted(papers, '-amount'))).toBe('bacd');
  expect(ids(sorted(papers, 'sender'))).toBe('cdab');
});

test('a column goes one way, the other way and back', () => {
  const ways = (start: Ask, column: 'title' | 'date') => {
    const seen = [];
    let sort = start.sort;
    for (let i = 0; i < 3; i++) seen.push(sort = nextSort({ ...start, sort }, column));
    return seen;
  };
  expect(ways(ask(), 'title')).toEqual(['title', '-title', undefined]);
  expect(ways(ask(), 'date')).toEqual(['date', undefined, 'date']);
  expect(ways(ask({ q: 'x' }), 'date')).toEqual(['-date', 'date', undefined]);
});

test('a search keeps its order until a column is chosen, and filters also reach the papers after the best hundred', () => {
  const hit = (id: string) => ({ id, passages: [], lines: [] });
  const results = { understood: '', words: [], found: [hit('b'), hit('a')], rest: ['d', 'gone'], almost: [hit('c')] };
  const show = (more: Partial<Ask>) => {
    const { shown, almost } = answer(papers, ask({ q: 'x', ...more }), results);
    return `${ids(shown)}|${ids(almost)}`;
  };
  expect(show({})).toBe('bad|c');
  expect(show({ sort: '-date' })).toBe('dab|c');
  expect(show({ kind: ['Letter'] })).toBe('d|');
});

test('a name that comes back word by word is covered as it was typed', () => {
  const name = compile([{ kind: 'name', text: 'Morgan Example' }]);
  const typed = 'the letter to Morgan Example from spring 2026';
  expect(coverWords(['letter', 'morgan', 'example', 'Spring 2026'], typed, name)).toEqual(['letter', 'Redacted', 'Spring 2026']);
  expect(coverWords(['example', 'letter'], typed, name)).toEqual(['Redacted', 'letter']);
  expect(coverWords(['example', 'letter'], 'example letter', name)).toEqual(['example', 'letter']);
  expect(coverWords(['morgan', 'example'], 'Morgan Example', undefined)).toEqual(['morgan', 'example']);
  const card = compile([{ kind: 'pattern', text: String.raw`\b\d{4}( \d{4}){3}\b`, replacement: 'Card' }]);
  expect(coverWords(['paid', '4111', '1111'], 'paid 4111 1111 1111 1111', card)).toEqual(['paid', 'Card']);
  expect(coverWords(['4111', 'march 1111'], '4111 1111 1111 1111', card)).toEqual(['Card']);
  const part = compile([{ kind: 'text', text: 'gan ex' }]);
  expect(coverWords(['morgan', 'example'], 'Morgan Example', part)).toEqual(['Redacted']);
});

test('the reason for a near miss does not name what redaction covers', () => {
  const name = compile([{ kind: 'name', text: 'Morgan Example' }]);
  const hit = (off: string) => ({ id: 'a', passages: [], lines: [], off });
  const results = { understood: 'morgan, example, boat', words: ['morgan'], found: [], almost: [hit('Missing: example, boat'), hit('Dated May 2025'), hit('kind')] };
  const covered = coverResults(results, 'Morgan Example boat', name);
  expect(covered.understood).toBe('Redacted, boat');
  expect(covered.almost.map(hit => hit.off)).toEqual(['Missing: Redacted, boat', 'Dated May 2025', 'kind']);
});

test('names that differ only in case, punctuation and spaces are one choice under the most frequent spelling', () => {
  const docs = [
    card('a', { sender: 'Tall Heron LLC' }), card('b', { sender: 'Tall Heron, LLC' }), card('c', { sender: 'TALL HERON, LLC.' }),
    card('d', { sender: 'Tall Heron, LLC', maker: 'TALL HERON LLC' }), card('e', { sender: 'Tall Heron' }),
    card('f', { sender: 'Unit 1-2' }), card('g', { sender: 'Unit 12' }), card('h', { sender: '???' }), card('i', { sender: '!' }),
    card('j', { sender: 'Caf\u00e9' }), card('k', { sender: 'Cafe' }),
  ];
  expect([...sift(docs, everything('list')).counts.sender]).toEqual([['Tall Heron, LLC', 4], ['Tall Heron', 1],
    ['Unit 1-2', 1], ['Unit 12', 1], ['???', 1], ['!', 1], ['Caf\u00e9', 1], ['Cafe', 1]]);
  const old = fromAddress('view=list&sender=Tall+Heron+LLC&sender=tall+heron%2C+llc', docs, 'list');
  expect(old.sender).toEqual(['Tall Heron, LLC']);
  expect(ids(sift(docs, old).shown)).toBe('abcd');
  expect(ids(sift(docs, ask({ sender: ['Tall Heron LLC'] })).shown)).toBe('abcd');
  const results = { understood: '', words: [], found: [{ id: 'a', passages: [], lines: [] }], almost: [] };
  expect([...answer(docs, ask({ q: 'x' }), results).counts.sender]).toEqual([['Tall Heron, LLC', 1]]);
});

test('typing finds a name without a look at case, accents and punctuation', () => {
  const fits = (typed: string, name: string) => finder(typed)!(name);
  expect(fits('okafor d', 'Dr. In\u00e9s Okafor, Dentist')).toBe(true);
  expect(fits('INES', 'Dr. In\u00e9s Okafor, Dentist')).toBe(true);
  expect(fits("o'brien", 'OBrien & Sons')).toBe(true);
  expect(fits('wifi', 'Wi-Fi')).toBe(true);
  expect(fits('a-b', 'AB')).toBe(true);
  expect(fits('so', 'Ines Okafor')).toBe(false);
  expect(finder(' ., ')).toBeUndefined();
});

test('two spellings are covered as one when a rule covers only the rare one', () => {
  const docs = [card('a', { sender: 'Tall-Heron' }), card('b', { sender: 'Tall-Heron' }), card('c', { sender: 'Tall Heron' })];
  const match = compile([{ kind: 'text', text: 'Tall Heron' }]);
  expect([...sift(docs, everything('list')).counts.sender]).toEqual([['Tall-Heron', 3]]);
  expect([...sift(docs, everything('list'), match).counts.sender]).toEqual([['Tall Heron', 3]]);
  const now = spelled(ask({ sender: ['Tall-Heron'] }), docs, match);
  expect(now.sender).toEqual(['Tall Heron']);
  const text = toAddress(now, text => match(text).length > 0);
  expect(decodeURIComponent(text)).not.toMatch(/heron/i);
  expect(ids(answer(docs, fromAddress(text, docs, 'list'), undefined, match).shown)).toBe('abc');
});

test('a paper without a date stands by its upload day until it gets one', () => {
  const upload = card('up', { added: '2026-04-10' });
  const docs = [card('june', { date: '2026-06-01' }), card('year', { date: '2026' }), upload, card('april', { date: '2026-04-09' }), card('month', { date: '2026-04' }), card('old', { date: '2025-12-31' })];
  const order = (sort: '-date' | 'date', papers = docs) => sorted(papers, sort).map(doc => doc.id);
  expect(order('-date')).toEqual(['june', 'up', 'april', 'month', 'year', 'old']);
  expect(order('date')).toEqual(['old', 'year', 'month', 'april', 'up', 'june']);
  const counts = (papers: Card[]) => Object.fromEntries(sift(papers, everything('list')).counts.year);
  expect(counts(docs)).toEqual({ 2026: 5, 2025: 1 });
  expect(sift(docs, ask({ year: ['2026'], from: '2026-04-10', to: '2026-05-31' })).shown.map(doc => doc.id)).toEqual(['year', 'up', 'month']);
  expect(sift(docs, ask({ to: '2026-04-09' })).shown).not.toContain(upload);

  const later = docs.map(doc => doc === upload ? card('up', { date: '2025-02' }) : doc);
  expect(order('-date', later).at(-1)).toBe('up');
  expect(counts(later)).toEqual({ 2026: 4, 2025: 2 });
  expect(sift(later, ask({ from: '2026-04-10' })).shown.map(doc => doc.id)).toEqual(['june', 'year', 'month']);
});

test('an order chosen in the list does not go with the shelves', () => {
  const docs = [card('b', { date: '2024-01-01' }), card('a', { date: '2025-01-01' }), card('c', { added: '2026-01-01' })];
  const order = (own: Partial<Ask>) => ids(answer(docs, { ...ask(own), sort: 'title' }, own.q ? results : undefined).shown);
  const results = { understood: '', words: [], found: ['b', 'c', 'a'].map(id => ({ id, passages: [], lines: [] })), almost: [] };
  expect([order({ view: 'list' }), order({ view: 'shelves' })]).toEqual(['abc', 'cab']);
  expect([order({ view: 'list', q: 'x' }), order({ view: 'shelves', q: 'x' })]).toEqual(['abc', 'bca']);
});

test('shelves of the same name are not the same shelf', () => {
  const rows = shelves([card('a', { sender: 'Notes' }), card('b', { sender: 'Notes' }), card('c', { kind: 'Note' })]);
  expect(rows.map(row => [row.name, ids(row.papers)])).toEqual([['Notes', 'ab'], ['Notes', 'c']]);
  expect(new Set(rows.map(row => row.key)).size).toBe(2);
});
