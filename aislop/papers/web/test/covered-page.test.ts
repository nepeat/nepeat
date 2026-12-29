import { expect, test } from 'vitest';
import { covers, type Layout } from '../src/client/covered-page.js';
import { compile } from '../src/client/matches.js';

type Line = Layout['lines'][number];

test('the image uses Unicode letter edges in reading direction, even when sideways', () => {
  const line: Line = { text: '🙂ABC', sure: 1, edges: [0, .1, .3, .6, 1],
    quad: [[.8, 0], [.8, 1], [.7, 1], [.7, 0]] };
  const bars = covers([line], compile([{ kind: 'pattern', text: 'AB', replacement: 'OK' }]));
  expect(bars).toHaveLength(1);
  const { style, replacement } = bars[0]!;
  expect(replacement).toBe('OK');
  expect(parseFloat(style.top)).toBeCloseTo(9.7);
  expect(parseFloat(style.height)).toBeCloseTo(50.6);
  expect(parseFloat(style.left)).toBeCloseTo(69.7);
  expect(parseFloat(style.width)).toBeCloseTo(10.6);
});

test('a name over two lines gets two covers, neither touches the next line', () => {
  const lines: Line[] = ['Dear Morgan', 'Example', 'Next line'].map((text, row) => {
    const y = row / 4;
    return { text, sure: 1, edges: Array.from({ length: text.length + 1 }, (_, i) => i / text.length),
      quad: [[0, y], [1, y], [1, y + .1], [0, y + .1]] };
  });
  const bars = covers(lines, compile([{ kind: 'name', text: 'Morgan Example' }]));
  expect(bars).toHaveLength(2);
  expect(parseFloat(bars[0]!.style.left)).toBeCloseTo(100 * 5 / 11 - .3);
  expect(parseFloat(bars[1]!.style.top)).toBeCloseTo(24.7);
});

test('a cover reaches to the next word, because the last letter often stands after its place', () => {
  const line: Line = { text: 'Morgan is', sure: 1, edges: [0, .1, .2, .3, .4, .5, .6, .8, .9, 1], quad: [[0, 0], [1, 0], [1, .1], [0, .1]] };
  const [bar] = covers([line], compile([{ kind: 'text', text: 'Morgan' }]));
  expect(parseFloat(bar!.style.left) + parseFloat(bar!.style.width)).toBeCloseTo(80.3);
});
