import { afterEach, expect, it, vi } from 'vitest';
import { runReaders } from '../src/server/label-readers.js';
import { builtInRules, guessCode, isProductCode } from '../src/shared/label-rules.js';
import type { LabelCode, LabelReader } from '../src/shared/labels.js';
import { cleanUnitNumber } from '../src/shared/units.js';

const code = (text: string, format = 'Code128'): LabelCode => ({ text, format, box: { x: 0, y: 0, width: 1, height: 1 } });
const rules = async (...texts: string[]) => (await runReaders([builtInRules], texts.map((text) => code(text)))).findings;
const values = async (...texts: string[]) => (await rules(...texts)).map(({ field, value }) => [field, value]);
const reader = (id: string, read: LabelReader['read']): LabelReader => ({ id, name: `Script ${id}`, read });

afterEach(() => vi.restoreAllMocks());

it('reads a shipping box: the PPID is the serial number and the box number is not', async () => {
  expect(
    await values('0ABCDE', 'XX0ABCDE7403141P0A1B', '900-9X999-0001-ST0', 'A04', 'XX', '01', 'NV9901X00001'),
  ).toEqual([
    ['serialNumber', 'XX0ABCDE7403141P0A1B'],
    ['partNumber', '0ABCDE'],
    ['vendor', 'NVIDIA'],
    ['partNumber', '900-9X999-0001-ST0'],
    ['identifier', 'NV9901X00001'],
  ]);
});

it('gives the three forms of a PPID the same serial number', async () => {
  const found = await rules('XX-0ABCDE-12345-41P-0A1B', 'XX0ABCDE1234541P0A1B', 'XX0ABCDE1234541P0A1BA04');
  expect(found.filter(({ field }) => field === 'serialNumber')).toMatchObject([
    { value: 'XX0ABCDE1234541P0A1B', codes: [0, 1, 2], sources: [{ id: 'rules' }] },
  ]);
  expect(found.some(({ field }) => field === 'vendor')).toBe(false);
});

it('reads every tag of Ubiquiti: the MAC address is the serial number, and the setup code is nothing', async () => {
  const tags = {
    '02AB34CD56EF-aBcD12': '02AB34CD56EF',
    '245A4C00AB01-ABCD12': '245A4C00AB01',
    'HTTPS://QR.UI.COM/A1B2/1/02AB34CD56EFK2MDRX0M6': '02AB34CD56EF',
    '2152G245A4C00AB01': '245A4C00AB01',
    '2152G 245A4C00AB01': '245A4C00AB01',
    '245A4C00AB01': '245A4C00AB01',
    '24:5a:4c:00:ab:01': '245A4C00AB01',
  };
  for (const [text, serialNumber] of Object.entries(tags)) {
    const found = await rules(text);
    expect([text, found.map(({ field, value }) => [field, value])]).toEqual([
      text,
      [
        ['serialNumber', serialNumber],
        ['vendor', 'Ubiquiti'],
      ],
    ]);
    expect(found.every(({ note, codes }) => note && codes[0] === 0)).toBe(true);
  }
});

it('does not take other numbers for a tag of Ubiquiti', async () => {
  const others = [
    '20240115A001-000001',
    '036000291452-123456',
    '02AB34CD56EF-ABC123',
    '02AB34CD56EF-aBcD1',
    '02AB34CD56EF-aBcD123',
    '02AB34CD56EG-aBcD12',
    '02ab34cd56ef-abcd12',
    '2152A000000012345',
    '2152G02AB34CD56EF',
    'https://example.com/A1B2/1/02AB34CD56EFK2MDRX0M6',
    'https://qr.ui.com/A1B2/1/02AB34CD56EF',
  ];
  expect(await values(...others)).toEqual([]);
  expect(others.map(cleanUnitNumber)).toEqual(others);
});

it('recognises a MAC address, and does not mistake a retail number for one', async () => {
  expect(await values('02AB00CD00EF', '036000291452')).toEqual([['identifier', '02AB00CD00EF']]);
});

it('uses the letters that mark a value only when the label is known to have them', async () => {
  expect(await values('S5CG1234XYZ')).toEqual([]);
  expect(await values('1PAB-100', 'S5CG1234XYZ')).toEqual([
    ['partNumber', 'AB-100'],
    ['serialNumber', '5CG1234XYZ'],
  ]);
  expect(await values('[)>\u001e06\u001d1PAB-100\u001dS0001\u001dQ1\u001e\u0004')).toEqual([
    ['partNumber', 'AB-100'],
    ['serialNumber', '0001'],
  ]);
});

it('takes a short code for one of ours only in an address of the app', async () => {
  const host = 'binventory.example.com';
  const guess = (text: string) => guessCode({ text }, host)[0]!.text;
  expect(guess('HTTPS://BINVENTORY.EXAMPLE.COM/B1234')).toBe('A binventory label');
  expect(guess('https://maker.example.com/B1234')).toBe('A web link');
  expect(['B1234', 'I12345'].map(guess)).toEqual(['Serial number', 'Serial number']);
  expect(await values('1PAB-100', 'SB1234')).toContainEqual(['serialNumber', 'B1234']);
});

it('keeps both values when readers disagree, and joins them when they agree', async () => {
  const first = reader('a', async () => [{ field: 'serialNumber', value: 'AB-1', codes: [0] }]);
  const same = reader('b', async () => [{ field: 'serialNumber', value: 'ab1', codes: [0] }]);
  const other = reader('c', async () => [{ field: 'serialNumber', value: 'CD-2', codes: [] }]);
  const { findings: found } = await runReaders([first, same, other], [code('AB-1')]);
  expect(found.map(({ value, sources }) => [value, sources.map(({ name }) => name)])).toEqual([
    ['AB-1', ['Script a', 'Script b']],
    ['CD-2', ['Script c']],
  ]);
});

it('goes on when a reader throws, hangs or gives nonsense', async () => {
  vi.useFakeTimers();
  const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const running = runReaders(
    [
      reader('throws', async () => Promise.reject(new Error('about 0ABCDE'))),
      reader('hangs', () => new Promise(() => undefined)),
      reader('nonsense', async () => [{ field: 'vendor', value: 'X', codes: [9] }]),
      reader('works', async () => [{ field: 'vendor', value: 'Example', codes: [] }]),
    ],
    [code('0ABCDE')],
  );
  await vi.advanceTimersByTimeAsync(5000);
  vi.useRealTimers();
  const { findings, problems } = await running;
  expect(findings.map(({ value }) => value)).toEqual(['Example']);
  expect(problems).toEqual([
    'Script throws: about 0ABCDE',
    'Script hangs: It took too long',
    'Script nonsense: It gave an answer that makes no sense',
  ]);
  expect(logged).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(logged.mock.calls)).not.toContain('0ABCDE');
});

it('says what an unexplained code could be', () => {
  const guesses = (text: string) => guessCode({ text }).map((guess) => guess.text);
  expect(['XX', '01', 'A04', 'https://example.com/x', 'BIN-001'].map((text) => guesses(text)[0])).toEqual([
    'A country',
    'A quantity',
    'A revision',
    'A web link',
    'A binventory label',
  ]);
  expect(guesses('341X0000000001')).toEqual(['Probably a factory board code']);
  expect(guesses('X-10000001')).toContain('Serial number');
  expect(['012345678905', '4006381333931', '96385074'].map(isProductCode)).toEqual([true, true, true]);
  expect(['012345678904', '123', 'ABCDEFGHIJKL', ''].map(isProductCode)).toEqual([false, false, false, false]);
});
