import { expect, test } from 'vitest';
import { batches, letterAt, letters, problem, swap, without, type Sheet } from '../src/client/sheets.js';

/** `a` is a photo of 1 MB, `a30` one of 30 MB, `p` a PDF, `|` begins another letter and `+` a long page. */
function sheets(text: string): Sheet[] {
  return text.split(' ').map(word => {
    const [, marks, name, size] = /^([|+]*)([a-z])(\d*)$/.exec(word)!;
    const file = new File([], name!, { type: name === 'p' ? 'application/pdf' : name === 'w' ? 'image/webp' : 'image/jpeg' });
    Object.defineProperty(file, 'size', { value: Number(size || 1) * 1_000_000 });
    return { file, start: marks!.includes('|') || undefined, long: marks!.includes('+') || undefined };
  });
}
const names = (list: Sheet[]) => letters(list).map(letter => (letter[0]!.long ? '+' : '') + letter.map(({ file }) => file.name).join('')).join(' ');

test('a PDF stands alone, and a mark begins a letter', () => {
  expect(names(sheets('a b p c |d e'))).toBe('ab p c de');
  expect(letterAt(sheets('a b p c |d e'), 5)).toEqual({ from: 4, to: 6 });
});

test('removing and moving pages leaves the letters where they were', () => {
  const stack = sheets('a b |+c d |e');
  expect(names(without(stack, 2))).toBe('ab +d e');
  expect(names(without(stack, 4))).toBe('ab +cd');
  expect(names(without(stack, 0))).toBe('b +cd e');
  expect(names(without(without(stack, 3), 2))).toBe('ab e');
  expect(names(swap(stack, 1, 2))).toBe('ac +bd e');
});

test('a long page is an upload of its own between the others, and large letters go in parts', () => {
  const sent = (text: string) => batches(sheets(text)).map(({ files, starts, long, parts }) =>
    [files.map(file => file.name).join(''), starts.join(), !!long, parts?.map(part => part.length)]);
  expect(sent('a b |c |+d e |f p g')).toEqual([['abc', '3', false, undefined], ['de', '', true, [2]], ['fpg', '', false, undefined]]);
  expect(sent('a |b20 c12 |d')).toEqual([['a', '', false, undefined], ['bc', '', false, [1, 1]], ['d', '', false, undefined]]);
  expect(sent('+a |b')).toEqual([['ab', '2', false, undefined]]);
});

test('what cannot be sent is said beforehand', () => {
  expect(problem(sheets('a60 |b60'))).toBeUndefined();
  expect(problem(sheets('a60 b60'))).toBe('Letter over 95 MB');
  expect(problem(sheets('a p95'))).toBe('PDF over 95 MB');
  expect(problem(sheets('+a b c d e f g h i j'))).toBeUndefined();
  expect(problem(sheets('+a b c d e f g h i j k'))).toBe('Long page: up to 10 photos');
  expect(problem(sheets('+a w'))).toBe('Long page: JPEG or PNG only');
});

test('a letter over 200 photos needs a split and the smaller letters go separately', () => {
  const photos = sheets(Array(201).fill('a0').join(' '));
  expect(problem(photos)).toMatch(/Split.*200/);
  photos[100]!.start = true;
  expect(problem(photos)).toBeUndefined();
  expect(batches(photos).map(batch => batch.files.length)).toEqual([100, 101]);
  expect(problem(photos.slice(0, 200))).toBeUndefined();
});
