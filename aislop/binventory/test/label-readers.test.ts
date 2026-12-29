import { afterEach, expect, it, vi } from 'vitest';
import { runReaders } from '../src/server/label-readers.js';
import { readMarkings } from '../src/server/unifi.js';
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

it('joins the last three larger MAC digits and recognizes dated AP labels without guessing a model', async () => {
  for (const tag of ['245A4C00A B01', 'MAC ID: 245a4c00ab01', '2152G245A4C00AB01-aBcD12']) {
    expect(await values(tag)).toEqual([['serialNumber', '245A4C00AB01'], ['vendor', 'Ubiquiti']]);
    expect(cleanUnitNumber(tag)).toBe('245A4C00AB01');
  }
  for (const model of ['U7-Pro-Wall', 'USW-Mission-Critical', 'UDM-Pro-Max', 'UVC-G3-INS', 'UAP-AC-LR']) {
    expect(readMarkings([`M/N: ${model}`, '*2123AB', '245A4C00A B01', 'aBcD12'])).toEqual({ vendor: 'Ubiquiti', model, serialNumber: '245A4C00AB01' });
  }
  expect(readMarkings(['Ubiquiti Inc.', 'M/N: UX', '245A4C00A BO1'])).toEqual({ vendor: 'Ubiquiti', model: 'UX' });
  expect(readMarkings(['M/N: UX', '001122334 455'])).toBeUndefined();
  expect(readMarkings(['M/N: UX', '245A4C00A B01', '245A4C00A B02'])).toBeUndefined();
  expect(readMarkings(['M/N: UX', 'M/N: U7-Pro', '245A4C00A B01'])).not.toHaveProperty('model');
  expect(await values('001122334455-aBcD12')).toEqual([]);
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

it('reads the service tag of a Dell server from an address at Dell', async () => {
  const addresses = [
    'https://qrl.dell.com/7BC1D23',
    'HTTPS://QRL.DELL.COM/7bc1d23/',
    'https://www.dell.com/support/home/en-us/product-support/servicetag/7BC1D23/overview',
    'http://www.dell.com/support/product-details/en-us/servicetag/7BC1D23?lwp=rt',
  ];
  for (const address of addresses) {
    expect([address, await values(address)]).toEqual([address, [['serialNumber', '7BC1D23'], ['vendor', 'Dell']]]);
  }
  const found = await rules('https://qrl.dell.com/7BC1D23', '7BC1D23');
  expect(found.map(({ field, note }) => [field, note])).toEqual([
    ['serialNumber', 'Service tag, from the address'],
    ['vendor', 'The address is at Dell'],
  ]);
});

it('reads the numbers and name from an HP Data Matrix, not the warranty term', async () => {
  const numbers = [
    ['serialNumber', '5CG0000ABC'],
    ['partNumber', '1A2B3UC#ABA'],
    ['vendor', 'HP'],
  ];
  const start = '5CG0000ABC,1A2B3UC#ABA,';
  for (const end of ['HP EliteBook 640 G9', 'HP EliteBook 640 G9,1y1y0y', '1y1y0y']) {
    const tag = start + end;
    expect(await values(tag)).toEqual(end.startsWith('HP ') ? [...numbers, ['name', 'EliteBook 640 G9']] : numbers);
    expect(cleanUnitNumber(tag)).toBe('5CG0000ABC');
  }
});

it('leaves other comma-separated text and incomplete HP tags alone', async () => {
  const others = [
    'Serial,Product,Name',
    '5CG0000ABC,1A2B3UC#ABA,Other computer',
    '5CG0000ABC,1A2B3UC#ABA,HPE ProLiant',
    '5CG0000ABC,1A2B3UC#ABA,HP',
    '5CG0000ABC,1A2B3UC#ABA,HP Laptop,notes',
    '5CG0000ABC,1A2B3UC#ABA,HP Laptop,1y1y0y,extra',
    '5CG0000ABC,1A2B3UC,HP Laptop',
    '5CG0000ABC,1A2B3UC#AB,HP Laptop',
    '5CG000ABC,1A2B3UC#ABA,HP Laptop',
    '5CGXYZ0ABC,1A2B3UC#ABA,HP Laptop',
    '5CG0000ABC,1A2B3UCABA,HP Laptop',
    '5CG0000ABC,1A2B3UC#ABA',
    '5CG0000ABC,1A2B3UC#ABA,1y',
    '5CG0000ABC',
  ];
  expect(await values(...others)).toEqual([]);
  expect(others.map(cleanUnitNumber)).toEqual(others);
});

it('reads the message on a Lenovo server, with spaces or separators between its values', async () => {
  const fields = ['31P1234AC1', 'SJ0AB12C', '3V0889488', '1P1234XYZ'];
  const server = [
    ['partNumber', '1234AC1'],
    ['model', '1234AC1'],
    ['serialNumber', 'J0AB12C'],
    ['partNumber', '1234XYZ'],
  ];
  for (const message of [`[)> 06 ${fields.join(' ')}`, `[)>06 ${fields.join(' ')}`, `[)>\u001e06\u001d${fields.join('\u001d')}\u001e\u0004`]) {
    expect([message, await values(message)]).toEqual([message, [...server, ['vendor', 'Lenovo']]]);
    expect(cleanUnitNumber(message)).toBe('J0AB12C');
  }
  // The prefix of IBM is on servers of Lenovo too. Without a known one, nothing says what 31P stands for.
  expect(await values('[)> 06 31P1234AC1 SJ0AB12C 3V0000435 1P1234XYZ')).toEqual(server);
  expect(await values('[)> 06 31P1234AC1 SJ0AB12C 3V0123456')).toEqual([['partNumber', '1234AC1'], ['serialNumber', 'J0AB12C']]);
});

it('reads the barcodes of IBM and Lenovo that have two numbers in one', async () => {
  expect(await values('1S1234AC1J0AB12C')).toEqual([
    ['serialNumber', 'J0AB12C'],
    ['partNumber', '1234AC1'],
    ['model', '1234AC1'],
  ]);
  expect(await values('1S12AB345678PB123456')).toEqual([
    ['serialNumber', 'PB123456'],
    ['partNumber', '12AB345678'],
    ['model', '12AB345678'],
    ['vendor', 'Lenovo'],
  ]);
  expect(await values('11S01AB234YL1009234123')).toEqual([
    ['serialNumber', 'YL1009234123'],
    ['partNumber', '01AB234'],
  ]);
  expect(await values('SPB123456', '1S12AB345678PB123456', '31P12AB345678')).toEqual([
    ['serialNumber', 'PB123456'],
    ['partNumber', '12AB345678'],
    ['model', '12AB345678'],
    ['vendor', 'Lenovo'],
  ]);
});

it('does not take other codes for the tag of a server', async () => {
  const others = [
    'https://qrl.dell.com/Product',
    'https://qrl.dell.com/Product/View/126',
    'https://qrl.dell.com/7BC1D234',
    'https://www.dell.com/QR/Server/PER620',
    'https://qrl.dell.com.example.com/7BC1D23',
    'https://notdell.com/support/servicetag/7BC1D23',
    'https://example.com/?from=https://qrl.dell.com/7BC1D23',
    '1S1234AC1J0AB12',
    '1S1234AC1J0AB12CD',
    '1SAB34AC1J0AB12C',
    'S1S1234AC1J0AB12C',
    '11S01AB234AL1009234123',
    '11S01AB234YL100923412',
    '[)> 06 SJ0AB12C SJ0AB12D',
    '[)> 05 SJ0AB12C',
  ];
  expect(others.map(cleanUnitNumber)).toEqual(others);
  expect(await values(...others.slice(0, -2))).toEqual([]);
});

it('recognises a MAC address, and does not mistake a retail number for one', async () => {
  expect(await values('02AB00CD00EF', '036000291452')).toEqual([['identifier', '02AB00CD00EF']]);
});

it('never takes a number for an asset tag, but offers that it could be one', async () => {
  expect(await values('8840217365', 'EXN7K2M40193')).toEqual([]);
  expect(guessCode({ text: '8840217365' })).toContainEqual({ field: 'assetTag', text: 'Asset tag' });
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

it('recognizes both symbols on a pole instead of proposing a maker serial', async () => {
  const codes = ['LOC-Q6R4PJ', 'HTTPS://GEAR.EXAMPLE.ORG/LOC-Q6R4PJ'];
  expect(codes.map((text) => guessCode({ text })[0]!.text)).toEqual(['A binventory label', 'A binventory label']);
  expect(await values(...codes)).toEqual([]);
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
