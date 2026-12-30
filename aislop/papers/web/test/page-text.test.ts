import { expect, test } from 'vitest';
import type { Layout } from '../src/client/covered-page.js';
import { compile } from '../src/client/matches.js';
import { find, fold, locate, redact, wanted, whole } from '../src/client/page-text.js';

type Line = Layout['lines'][number];

function line(text: string, row: number): Line {
  const y = row / 10, n = Array.from(text).length;
  return { text, sure: 1, edges: Array.from({ length: n + 1 }, (_, i) => i / n), quad: [[0, y], [1, y], [1, y + .05], [0, y + .05]] };
}

const found = (text: string, query: string) => find(fold(text), wanted(query)).map(([from, to]) => text.slice(from, to));

test('a search does not mind case, accents, ligatures, dashes, quotes or wide letters, and gives the printed text', () => {
  expect(found('Café CAFE cafés', 'cafe')).toEqual(['Café', 'CAFE', 'café']);
  expect(found('The ﬁlter, the FILTER', 'filter')).toEqual(['ﬁlter', 'FILTER']);
  expect(found('Turn it 90–180 “twice”', '90-180 "twice"')).toEqual(['90–180 “twice”']);
  expect(found('型番 ＡＢＣ１２', 'abc12')).toEqual(['ＡＢＣ１２']);
  expect(found('🙂 two   words\there', 'two words here')).toEqual(['two   words\there']);
  expect(found('aaaa', 'aa')).toEqual(['aa', 'aa']);
  expect(found('anything', '  ')).toEqual([]);
});

test('a hit that goes on in the next line has a box in both', () => {
  const [hit, ...others] = locate([line('clean the drain', 0), line('pump first', 1)], wanted('Drain pump'));
  expect(others).toEqual([]);
  expect(hit!.map(({ left, top, width }) => [left, top, width].map(n => Math.round(parseFloat(n)))))
    .toEqual([[67, 0, 33], [0, 10, 40]]);
});

test('covered text is not in the lines, also when a name goes over two of them', () => {
  const lines = [line('🙂 Dear Morgan', 0), line('Example, code 4410', 1), line('Thank you', 2)];
  const rules = compile([{ kind: 'name', text: 'Morgan Example' }, { kind: 'text', text: '4410', replacement: 'PIN' }]);
  const shown = redact(lines, rules);
  expect(shown.map(line => line.text)).toEqual(['🙂 Dear ████', '████, code PIN', 'Thank you']);
  for (const { text, edges } of shown) {
    expect(edges).toHaveLength(Array.from(text).length + 1);
    expect(edges).toEqual([...edges].sort((a, b) => a - b));
    expect(edges.at(-1)).toBe(1);
  }
  expect(shown[1]!.edges[4]).toBeCloseTo(7 / 18);
  expect(shown[2]).toBe(lines[2]);
  expect(redact(lines)).toBe(lines);
  expect(locate(shown, wanted('morgan'))).toEqual([]);
  expect(redact(lines.map(({ text }) => ({ text })), rules).map(line => line.text)).toEqual(shown.map(line => line.text));
  expect(whole(shown.map(line => line.text))).not.toMatch(/morgan|example|4410/i);
});
