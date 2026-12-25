import { afterAll, describe, expect, it } from 'vitest';
import { createScriptRunner } from '../src/server/script-runner.js';
import { canBeScripted, writeScript, type ConfirmedValue, type Question } from '../src/server/script-writer.js';
import { readSample } from '../src/shared/scripts.js';

const runner = createScriptRunner();
afterAll(() => runner.close());

const CODES = [
  { text: 'S EX7700123', format: 'Code128' },
  { text: 'P EXP-100', format: 'Code128' },
];
const CONFIRMED: ConfirmedValue[] = [
  { field: 'serialNumber', value: 'EX7700123' },
  { field: 'partNumber', value: 'EXP-100' },
  { field: 'vendor', value: 'Example' },
];
const program = (serial: string, start = "if (!codes.some(({ text }) => /^P EXP-/.test(text))) return null;") =>
  `${start}
const read = (pattern) => codes.map(({ text }) => pattern.exec(text)?.[1]).find(Boolean);
return { vendor: 'Example', partNumber: read(/^P (.+)$/) ?? null, serialNumber: ${serial} ?? null };`;
const GOOD = program('read(/^S (EX\\d+)$/)');

const write = async (sources: unknown[], codes = CODES, confirmed = CONFIRMED) => {
  const questions: Question[] = [];
  const ask = async (question: Question) => {
    const source = sources[questions.push(question) - 1];
    return typeof source === 'string' ? { name: 'Example label', source } : source;
  };
  return { proposal: await writeScript(ask, runner, codes, confirmed), questions };
};

describe('a script written for a confirmed label', () => {
  it('is offered with its result and the barcodes', async () => {
    const { proposal, questions } = await write([GOOD]);
    expect(proposal).toMatchObject({ name: 'Example label', source: GOOD });
    expect(proposal!.findings).toHaveLength(3);
    expect(readSample(proposal!.sample)).toEqual(CODES);
    expect(questions).toHaveLength(1);
  });

  it.each([
    ['returns something else', program('"EX1"'), 'for this label it returned'],
    ['contains the serial number', program('"EX7700123"'), 'belongs to this unit only'],
    ['fits only this unit', program('read(/^S (EX77\\d+)$/)'), 'for another unit'],
    ['takes every label for its own', program('read(/^S (EX\\d+)$/)', ''), 'a different kind of label'],
    ['fails', 'return nope', 'it failed: ReferenceError'],
    ['never ends', 'while (true) {}', 'longer than 100 ms'],
  ])('is tried once more when it %s', async (_, bad, reason) => {
    const { proposal, questions } = await write([bad, GOOD]);
    expect(proposal?.source).toBe(GOOD);
    expect(questions[1]!.text).toContain(reason);
    expect((await write([bad, bad, GOOD])).proposal).toBeNull();
  });

  it('may take several values out of one barcode', async () => {
    const codes = [{ text: 'sn=EX7700123&mac=02AB00CD00EF', format: 'QRCode' }];
    const confirmed: ConfirmedValue[] = [
      { field: 'serialNumber', value: 'EX7700123' },
      { field: 'identifier', value: '02AB00CD00EF' },
    ];
    const source = `const found = /^sn=(EX\\d{7})&mac=([0-9A-F]{12})$/.exec(codes[0]?.text ?? '');
return found && { serialNumber: found[1], identifier: found[2] };`;
    expect((await write([source], codes, confirmed)).proposal?.source).toBe(source);
  });

  it('is not offered when the answer has another shape', async () => {
    expect((await write(['', { source: GOOD }])).proposal).toBeNull();
  });
});

describe('a label that no script could read', () => {
  it('is not sent to the model', async () => {
    const printed: ConfirmedValue[] = [{ field: 'serialNumber', value: 'PRINTED-ONLY' }];
    expect(await write([GOOD], CODES, printed)).toEqual({ proposal: null, questions: [] });
    expect(canBeScripted(CODES, [{ field: 'vendor', value: 'Example' }])).toBe(false);
    expect(canBeScripted(CODES, [{ field: 'serialNumber', value: 'ex-7700-123' }])).toBe(true);
  });
});
