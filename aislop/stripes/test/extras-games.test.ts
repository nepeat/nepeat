import { expect, test } from 'vitest';
import { change, csvRows, emptyStock, fromCsv, scanned, toCsv, undo } from '../src/extras/count.js';
import { achievements, emptyDex, parseDex, record, streaks } from '../src/extras/dex.js';
import { SPECIES } from '../src/extras/dex-types.js';
import { addBest, scaleOf, total, words } from '../src/extras/race.js';

const at = new Date(2026, 4, 1, 12).getTime();

test('every symbology has one entry and others none', () => {
  expect(new Set(SPECIES.map(one => one.type)).size).toBe(SPECIES.length);
  expect(SPECIES.every(one => !one.name.startsWith('Code type'))).toBe(true);
  expect(SPECIES.some(one => one.type === 105 || one.type === 55)).toBe(false);
});

test('a first catch is fresh, a second is not', () => {
  const first = record(emptyDex(), { at, codeType: 28, text: 'hello' });
  const second = record(first.dex, { at: at + 1000, codeType: 28, text: 'hi' });
  expect([first.fresh, second.fresh]).toEqual([true, false]);
  expect(second.dex).toMatchObject({ scans: 2, longest: 5, bestMinute: 2, caught: { 28: { first: at, count: 2 } } });
  expect(record(second.dex, { at: at + 120_000, codeType: 105, text: '' })).toMatchObject({ fresh: false, dex: { bestMinute: 2, scans: 3 } });
  expect(achievements(second.dex).find(one => one.name === 'Square eyes')!.done).toBe(true);
});

test('streaks count days in a row across months', () => {
  expect(streaks(['2026-01-30', '2026-01-31', '2026-02-01', '2026-02-05'], '2026-02-06')).toEqual({ best: 3, current: 1 });
  expect(streaks(['2026-01-30'], '2026-02-06')).toEqual({ best: 1, current: 0 });
});

test('an export of the collection is read back and other files are refused', () => {
  const { dex } = record(emptyDex(), { at, codeType: 3, text: 'x' });
  expect(parseDex(JSON.stringify(dex))).toEqual({ ...dex, recent: [] });
  expect(() => parseDex('{"a":1}')).toThrow('Not a Stripedex file');
});

test('words differ and the bars shrink', () => {
  const four = words(4, 'otter');
  expect(new Set(four).size).toBe(4);
  expect(four).not.toContain('otter');
  expect(scaleOf('endurance', 5)).toBeLessThan(scaleOf('endurance', 0));
});

test('the best list ranks time with penalties, or hits', () => {
  const slow = { at, player: 1, times: [900, 900], misses: 0 };
  const sloppy = { at, player: 2, times: [100], misses: 2 };
  expect(total(sloppy)).toBe(4100);
  expect(addBest('sprint', [sloppy], slow)).toEqual([slow, sloppy]);
  expect(addBest('endurance', [sloppy], slow)).toEqual([slow, sloppy]);
});

test('counting, duplicates and undo', () => {
  let { lists: [list] } = emptyStock();
  list = scanned(list!, 'a', {}).list;
  const again = scanned(list, 'a', { a: 'Apple' });
  expect(again.outcome).toBe('known');
  expect(again.list.items).toEqual([{ code: 'a', count: 2 }]);
  expect(undo(again.list).items).toEqual([{ code: 'a', count: 1 }]);
  expect(undo(undo(again.list)).items).toEqual([]);
  expect(scanned({ ...list, unique: true }, 'a', {}).outcome).toBe('duplicate');
  const removed = change(scanned(list, 'b', {}).list, 'a', undefined);
  expect(undo(removed).items.map(item => item.code)).toEqual(['a', 'b']);
});

test('CSV goes out and comes back, with formulas defused', () => {
  const list = { ...emptyStock().lists[0]!, items: [{ code: '=1+1', count: 2, target: 5 }, { code: '-5', count: 1 }] };
  const names = { '=1+1': 'Nuts, "large"' };
  const csv = toCsv(list, names);
  expect(csv).toContain("'=1+1,\"Nuts, \"\"large\"\"\",2,5");
  expect(fromCsv(csv)).toEqual({ items: [{ code: '=1+1', count: 2, target: 5 }, { code: '-5', count: 1, target: undefined }], names });
  expect(csvRows('a;b\n"c\nd";e')).toEqual([['a', 'b'], ['c\nd', 'e']]);
  expect(() => fromCsv('')).toThrow('No codes');
});
