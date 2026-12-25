import { describe, expect, it } from 'vitest';
import { checkScript } from '../../src/client/script-check.js';

const marked = (source: string) =>
  checkScript(source).map(({ from, to, line, message }) => [source.slice(from, to), line, message]);

describe('checking a script while it is written', () => {
  it('accepts everything that a script may do', () => {
    for (const source of [
      'return null',
      'return;',
      '',
      "const [first] = codes;\nreturn { serialNumber: first?.text ?? null, partNumber: ['A', first.text], vendor: 'Example' }",
      "return { 'model': codes.map((code) => { return { any: 1 } }).length > 1 ? 'A' : null }",
      'const found = codes.find(({ text }) => { return [1] });\nreturn { ...found, [found.format]: 1 }',
    ]) {
      expect(marked(source), source).toEqual([]);
    }
  });

  it('marks a syntax error where it is', () => {
    expect(marked('const a = 1;\nconst b = = 2;')).toEqual([['=', 2, 'Unexpected token']]);
    expect(marked('const text = "a";\nconst text = "b";')).toEqual([
      ['text', 2, "Identifier 'text' has already been declared"],
    ]);
    expect(marked('with (codes) {}')[0]![2]).toMatch(/strict mode/);
  });

  it('marks the end when something is not closed', () => {
    for (const source of ['if (codes.length) {\n  return null;\n', 'return {', 'return (codes']) {
      expect(marked(source)[0], source).toMatchObject([expect.any(String), expect.any(Number), /ends too early/]);
    }
  });

  it('marks what does not fit the return format', () => {
    expect(marked("if (!codes) return 5;\nreturn { serial: 'A', vendor: 12, partNumber: ['A', 1] }")).toEqual([
      ['5', 1, 'Return null or an object'],
      ['serial', 2, expect.stringContaining('“serial” is not a field')],
      ['12', 2, 'vendor must be text or a list of texts'],
      ['1', 2, 'partNumber must be text or a list of texts'],
    ]);
  });
});
