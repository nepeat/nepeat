import { afterAll, describe, expect, it } from 'vitest';
import { createScriptRunner } from '../src/server/script-runner.js';
import type { ClaudeTask } from '../src/server/claude.js';
import { valuesForScript, wouldHelp, writeScript, type ConfirmedValue } from '../src/server/script-writer.js';
import type { LabelReader } from '../src/shared/labels.js';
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
  const questions: string[] = [];
  const ask = async ({ content }: ClaudeTask) => {
    const source = sources[questions.push(JSON.stringify(content)) - 1];
    return typeof source === 'string' ? { name: 'Example label', source } : source;
  };
  return { proposal: await writeScript(ask, runner, codes, confirmed), questions };
};

describe('a script written for a confirmed label', () => {
  it('is offered with its result and the barcodes', async () => {
    const { proposal, questions } = await write([GOOD]);
    expect(proposal).toMatchObject({ name: 'Example label', source: GOOD });
    expect(readSample(proposal!.sample)).toEqual(CODES);
    expect(questions).toHaveLength(1);
  });

  it.each([
    ['returns something else', program('"EX1"'), 'for this label it returned'],
    ['contains the serial number', program('"EX7700123"'), 'belongs to this unit only'],
    ['fits only this unit', program('read(/^S (EX77\\d+)$/)'), 'for another unit'],
    ['cannot stand another barcode', `if (codes.length !== 2) return null;\n${GOOD}`, 'for another unit'],
    ['takes every label for its own', program('read(/^S (EX\\d+)$/)', ''), 'a different kind of label'],
    ['fails', 'return nope', 'it failed: ReferenceError'],
    ['never ends', 'while (true) {}', 'longer than 100 ms'],
  ])('is tried once more when it %s', async (_, bad, reason) => {
    const { proposal, questions } = await write([bad, GOOD]);
    expect(proposal?.source).toBe(GOOD);
    expect(questions[1]).toContain(reason);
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

  it('also tries a second unit when its number consists of letters', async () => {
    const codes = [{ text: 'XYABCDE', format: 'Code128' }];
    const confirmed: ConfirmedValue[] = [{ field: 'serialNumber', value: 'XYABCDE' }];
    const narrow = `const match = codes.find(({ text }) => /^XY[A-Z]{4}E$/.test(text));
return match ? { serialNumber: match.text } : null;`;
    const general = narrow.replace('{4}E', '{5}');
    expect((await write([narrow, general], codes, confirmed)).proposal?.source).toBe(general);
  });

  it('is not offered when the answer has another shape', async () => {
    expect((await write(['', { source: GOOD }])).proposal).toBeNull();
  });
});

describe('a label that no script could read', () => {
  it('is not sent to the model', async () => {
    const printed: ConfirmedValue[] = [{ field: 'serialNumber', value: 'PRINTED-ONLY' }];
    expect(await write([GOOD], CODES, printed)).toEqual({ proposal: null, questions: [] });
    expect(valuesForScript(CODES, [{ field: 'vendor', value: 'Example' }])).toEqual([]);
    expect(valuesForScript(CODES, [{ field: 'serialNumber', value: 'EX-7700-123' }])).toHaveLength(1);
  });

  it('never teaches a script the name of one product', () => {
    const named: ConfirmedValue[] = [...CONFIRMED, { field: 'name', value: 'Cable' }, { field: 'model', value: 'C-1' }];
    expect(valuesForScript(CODES, named)).toEqual(CONFIRMED);
  });

  it('does not propose a script with a sample the editor cannot save or replay', async () => {
    const large = Array.from({ length: 3 }, () => ({ text: 'x'.repeat(4000), format: 'QRCode' }));
    for (const extra of [large, [{ text: 'one\ntwo', format: 'QRCode' }]]) {
      expect(await write([GOOD], [...CODES, ...extra])).toEqual({ proposal: null, questions: [] });
    }
  });
});

it('keeps a Code 39 barcode that no confirmed number explains from the model and the sample', async () => {
  const codes = ['X9TEST0024', 'X9-TEST-0024', 'QW7RT2KP'].map((text) => ({ text, format: 'Code39' }));
  const confirmed: ConfirmedValue[] = [{ field: 'serialNumber', value: 'X9TEST0024' }, { field: 'vendor', value: 'QW' }];
  const source = `const found = codes.find(({ text }) => /^X9TEST\\d{4}$/.test(text));
return found ? { vendor: 'QW', serialNumber: found.text } : null;`;
  const { proposal, questions } = await write(['return null;', source], codes, confirmed);
  expect(readSample(proposal!.sample)).toEqual(codes.slice(0, 2));
  expect(questions).toHaveLength(2);
  expect(questions.join()).not.toContain('QW7RT2KP');
});

describe('a label with the sticker of the owner beside it', () => {
  const codes = [...CODES, { text: '8840217365', format: 'Code128' }];
  const tagged: ConfirmedValue[] = [...CONFIRMED, { field: 'assetTag', value: '8840217365' }];
  const reading = (tag: string) => GOOD.replace('return {', `return { assetTag: ${tag},`);

  it('teaches a script the asset tag, which differs on another unit', async () => {
    const general = reading("codes.find(({ text }) => /^\\d{10}$/.test(text))?.text ?? null");
    const { proposal, questions } = await write([reading('"8840217365"'), general], codes, tagged);
    expect(questions[1]).toContain('8840217365, which belongs to this unit only');
    expect(proposal?.source).toBe(general);
  });

  it('leaves an asset tag out that is in no barcode', () => {
    expect(valuesForScript(CODES, tagged)).toEqual(CONFIRMED);
    expect(valuesForScript(codes, tagged)).toEqual(tagged);
  });
});

describe('a number that is printed in several forms', () => {
  it('changes in all of them, but not in the part number inside it', async () => {
    const codes = ['XX0ABCDE1234541P0A1B', 'XX-0ABCDE-12345-41P-0A1B'].map((text) => ({ text, format: 'Code128' }));
    const confirmed: ConfirmedValue[] = [
      { field: 'serialNumber', value: 'XX0ABCDE1234541P0A1B' },
      { field: 'partNumber', value: '0ABCDE' },
    ];
    const source = `const dashed = codes.find(({ text }) => /^XX-\\w{6}-\\w{5}-\\w{3}-\\w{4}$/.test(text));
return dashed ? { serialNumber: dashed.text.replaceAll('-', ''), partNumber: dashed.text.slice(3, 9) } : null;`;
    expect((await write([source], codes, confirmed)).proposal?.source).toBe(source);
  });
});

describe('a script would help', () => {
  const reader = (...found: ConfirmedValue[]): LabelReader => ({
    id: 'test',
    name: 'Test',
    read: async () => found.map((value) => ({ ...value, codes: [] })),
  });

  it('only when the readers miss a confirmed value', async () => {
    expect(await wouldHelp([], CODES, CONFIRMED)).toBe(true);
    expect(await wouldHelp([reader(...CONFIRMED.slice(0, 2))], CODES, CONFIRMED)).toBe(true);
    expect(await wouldHelp([reader(...CONFIRMED)], CODES, [...CONFIRMED, { field: 'name', value: 'Cable' }])).toBe(false);
  });
});
