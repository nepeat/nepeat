import { expect, test } from 'vitest';
import { compile, defaultAlone, examples, problem, type Rule } from '../src/client/matches.js';

const name: Rule = { kind: 'name', text: 'Morgan Example' };
const pattern = (text: string): Rule => ({ kind: 'pattern', text });
const literal = (text: string, replacement?: string): Rule => ({ kind: 'text', text, replacement });
const fragments = (rules: Rule[], text: string) => compile(rules)(text).map(s => text.slice(s.start, s.end));

test('a name spans case, order, middle names, line breaks, accents and OCR errors', () => {
  const find = compile([{ ...name, replacement: 'Casey Example' }]);
  for (const form of [
    'MORGAN EXAMPLE', 'example, Morgan', 'Morgan J. Example', 'Morgan Avery Example', 'MORGAN\nEXAMPLE',
    'MORGANEXAMPLE', 'Mórgán Exámple', 'Morgán Exa\u0301mple', 'M0rgan Examp1e', 'Morgn ExampIe',
    'Morrgan Exampl', 'MRGANEXAMP1E', 'Morgan', 'Morgan\u0301', 'M0rgan', 'Morgam', 'MORGANEXAMP LE',
  ]) {
    expect(find(`📄 ${form} /`), form).toEqual([{ start: 3, end: 3 + form.length, replacement: 'Casey Example' }]);
  }
  expect(fragments([{ ...name, text: 'Example, Mórgan J.' }], 'Morgan Example / EXAMPLE, MORGAN'))
    .toEqual(['Morgan Example', 'EXAMPLE, MORGAN']);
  expect(fragments([name], "For example, Morgan Example sent Morgan's invoice.")).toEqual(['Morgan Example', 'Morgan']);
});

test('short or common first names need the family name by default; the choice works both ways', () => {
  for (const first of ['May', 'Will', 'Grace', 'Al', 'Jo']) {
    const rule: Rule = { kind: 'name', text: `${first} Example` };
    const line = `${first} is due. ${first} Example.`;
    expect(defaultAlone(rule.text)).toBe(false);
    expect(fragments([rule], line)).toEqual([rule.text]);
    expect(fragments([{ ...rule, alone: true }], line)).toEqual([first, rule.text]);
  }
  expect(defaultAlone(name.text)).toBe(true);
  expect(fragments([{ ...name, alone: false }], 'Morgan / MORGAN EXAMPLE')).toEqual(['MORGAN EXAMPLE']);
  expect(problem({ kind: 'name', text: 'Will' })).toBeTruthy();
  expect(fragments([{ kind: 'name', text: 'Will', alone: true }], 'Will, Willard')).toEqual(['Will']);
});

test('ordinary words, name fragments, and a family name alone are not enough', () => {
  const rules: Rule[] = [name, { kind: 'name', text: 'Will Example' }, { kind: 'name', text: 'Grace Sample' }];
  expect(fragments(rules, 'May we have a grace period? Will this example work? Organ, margin, morning, mortgage, Morgans, Morgana, example.')).toEqual([]);
  expect(fragments(rules, 'An organ example')).toEqual([]);
});

test('literal text and expressions keep accents, offsets and replacement text intact', () => {
  const line = '🙂 CAFÉ [a+b] / cafe [a+b] / cafe aaab / ID-09';
  expect(compile([literal('café [a+b]', '$1'), pattern(String.raw`id-\d{2}`)])(line)).toEqual([
    { start: 3, end: 13, replacement: '$1' }, { start: line.indexOf('ID'), end: line.length, replacement: '████' },
  ]);
  expect(fragments([pattern('café')], line)).toEqual(['CAFÉ']);
  expect(fragments([pattern('^|$')], line)).toEqual([]);
});

test('invalid saved rules do not throw, reveal their source, or disable valid ones', () => {
  const bad = [pattern(''), pattern('private['), pattern('(private'), pattern('(?=private)'), pattern('private{999}'),
    literal('  '), { ...name, text: '!!' }, null as unknown as Rule, {} as Rule];
  for (const rule of bad) {
    expect(problem(rule)).toBeTruthy();
    expect(problem(rule)).not.toContain('private');
  }
  expect(fragments([...bad, name], 'Morgan Example')).toEqual(['Morgan Example']);
});

test('nested quantifiers and repeated long scans stay bounded without uncovering the field', () => {
  const line = 'a'.repeat(20_000) + '!';
  expect(compile([pattern('(a+)+$')])(line)).toEqual([]);
  const spans = compile([pattern('a*b|a')])(line);
  expect(spans[0]?.start).toBe(0);
  expect(spans.at(-1)?.end).toBeGreaterThanOrEqual(line.length - 1);
});

test('overlaps cover the entire union; a replacement matching any rule falls back to the cover', () => {
  const rules = [literal('second', 'Morgan'), literal('first', 'safe'), name, literal('abc'), literal('cde')];
  expect(compile(rules)('first second abcde')).toEqual([
    { start: 0, end: 5, replacement: 'safe' },
    { start: 6, end: 12, replacement: '████' },
    { start: 13, end: 18, replacement: '████' },
  ]);
  expect(compile([literal('Morgan'), { ...name, replacement: 'Casey' }])('Morgan Example'))
    .toEqual([{ start: 0, end: 14, replacement: 'Casey' }]);
});

test('starter expressions skip shortened forms and verify checksums only on the unchanged card expression', () => {
  const rules = Object.values(examples).map(pattern);
  const valid = ['123-45-6789', '123 45 6789', '123456789', '4111111111111111', '4111 1111 1111 1111',
    '4111-1111-1111-1111', '3782 822463 10005'];
  expect(fragments(rules, valid.join('; '))).toEqual(valid);
  expect(fragments(rules, '4111 1111 1111 1111 123-45-6789')).toEqual(['4111 1111 1111 1111', '123-45-6789']);
  expect(fragments(rules, '***-**-6789; •••• 1111; 0000000000000000; 4111 1111 1111 1112; 1234567890')).toEqual([]);
  expect(fragments([pattern(String.raw`\d{16}`)], '4111111111111112')).toEqual(['4111111111111112']);
});
