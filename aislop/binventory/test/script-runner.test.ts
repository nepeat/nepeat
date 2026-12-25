import { afterAll, describe, expect, it } from 'vitest';
import { createScriptRunner } from '../src/server/script-runner.js';

const runner = createScriptRunner();
afterAll(() => runner.close());

const CODES = [
  { text: 'IL0ABCDE', format: 'Code128' },
  { text: '"]}); throw 1; //', format: 'QRCode' },
];
const run = (source: string) => runner.run({ source, codes: CODES });

describe('a script', () => {
  it('gets every barcode as data and returns data', async () => {
    expect(await run('return codes')).toEqual({ ok: true, value: CODES });
    expect(await run('return { serialNumber: codes[0].text.slice(2) }')).toEqual({ ok: true, value: { serialNumber: '0ABCDE' } });
    expect(await run('')).toEqual({ ok: true, value: null });
  });

  it('has nothing of Node or the network', async () => {
    const names = ['process', 'require', 'fetch', 'WebAssembly', 'setTimeout', 'Buffer', 'performance', 'std', 'os', 'postMessage'];
    const source = `return ${JSON.stringify(names)}.filter((name) => name in codes.constructor.constructor('return this')())`;
    expect(await run(source)).toEqual({ ok: true, value: [] });
    expect(await run('return import("node:fs")')).not.toMatchObject({ value: { readFileSync: expect.anything() } });
  });

  it.each([
    'codes.constructor.constructor("return process")()',
    'codes[0].text.constructor.constructor("return require")()',
    '(async () => {}).constructor("return process")() && codes.missing.missing',
    'Object.getPrototypeOf(function* () {}).constructor("return process")().next().value',
    'new Error().constructor.constructor("return globalThis.process.env")()',
    '({}).__proto__.constructor.constructor("return this.process.mainModule")()',
    'JSON.stringify.constructor("return fetch")()',
  ])('cannot reach the host through %s', async (source) => {
    expect(await run(`return ${source}`)).toMatchObject({ ok: false });
  });

  it('cannot change the host through a prototype it returns', async () => {
    await run('return JSON.parse(\'{"__proto__": {"leak": 1}, "constructor": {"prototype": {"leak": 1}}}\')');
    expect(Object.hasOwn(Object.prototype, 'leak')).toBe(false);
  });

  it('leaves nothing behind for the next one', async () => {
    await run('Object.prototype.leak = 1; Array.prototype.find = null; globalThis.leak = 1');
    expect(await run('return [typeof leak, typeof [].find]')).toEqual({ ok: true, value: ['undefined', 'function'] });
  });

  it.each([
    ['const a = 1;\nreturn a.b.c', /^TypeError: /, 2],
    ['const a = 1;\nconst b = = 2;', /^SyntaxError: /, 2],
    ['throw new Error("no such label")', /^Error: no such label$/, 1],
    ['throw { a: 1 }', /^It threw \{"a":1\}$/],
    ['const loop = {}; loop.loop = loop; return loop', /^TypeError: circular/],
    ['return "x".repeat(30000)', /^It returned too much$/],
  ])('that fails says why: %s', async (source, error, line?: number) => {
    expect(await run(source)).toEqual({ ok: false, error: expect.stringMatching(error), ...(line && { line }) });
  });
});

describe('a script that never ends', () => {
  it.each([
    ['a loop', 'while (true) {}', /longer than 100 ms/],
    ['a slow pattern', 'return /^(a+)+$/.test("a".repeat(40) + "b")', /longer than 100 ms/],
    ['a huge array as text', 'return new Array(5e7) + ""', /memory|longer than|took too long/],
    ['endless recursion', 'return (function again() { return again() })()', /stack overflow/],
    ['too much memory', 'return "ab".repeat(3e6).split("")', /memory/],
    [
      'long built-in calls',
      'const s = "ab".repeat(1e6); for (let i = 0; i < 1e9; i++) s.lastIndexOf("zz" + i)',
      /took too long/,
    ],
  ])('is stopped: %s', async (_, source, error) => {
    const start = performance.now();
    const stopped = run(source);
    const next = run('return 1');
    expect(await stopped).toMatchObject({ ok: false, error: expect.stringMatching(error) });
    expect(await next).toEqual({ ok: true, value: 1 });
    expect(performance.now() - start).toBeLessThan(4000);
  });
});
