import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { labelReaders } from '../src/server/label-readers.js';
import { scriptReaders } from '../src/server/scripts.js';
import { MAX_SCRIPTS, readFindings, type Script, type Trial } from '../src/shared/scripts.js';
import { startApp, type TestApp } from './helpers.js';

const SOURCE = `const serial = codes.find((code) => code.text.startsWith('SN:'));
return serial ? { serialNumber: serial.text.slice(3), vendor: 'Example' } : null;`;
const box = { x: 0, y: 0, width: 1, height: 1 };
const LABEL = [
  { text: 'PN:EX-100', format: 'Code128', box },
  { text: 'SN:0012345', format: 'Code128', box },
];
const FOUND = [
  { field: 'serialNumber', value: '0012345', codes: [1] },
  { field: 'vendor', value: 'Example', codes: [] },
];

let app: TestApp;
beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

const create = async (input: object) => app.send('POST', '/api/scripts', { source: SOURCE, ...input });
const created = async (input: object) => (await (await create(input)).json()) as Script;
const attempt = async (source: string, sample = 'PN:EX-100\nSN:0012345') =>
  (await (await app.send('POST', '/api/scripts/try', { source, sample })).json()) as Trial;

describe('saved scripts', () => {
  it('does not save or delete over another edit', async () => {
    const before = await created({ name: 'Example' });
    const path = `/api/scripts/${before.id}`;
    expect((await app.send('PUT', path, { ...before, enabled: false, before })).status).toBe(200);
    expect((await app.send('PUT', path, { ...before, name: 'Draft', before })).status).toBe(409);
    expect((await app.send('DELETE', path, { before })).status).toBe(409);
    expect(await app.get(path)).toEqual({ ...before, enabled: false });
  });

  it('can be added, changed and deleted', async () => {
    const script = await created({ name: ' Example labels ', sample: 'SN:1' });
    expect(script).toEqual({ id: script.id, name: 'Example labels', source: SOURCE, sample: 'SN:1', enabled: true });
    const changed = { name: 'example labels', source: 'return null', sample: '', enabled: false };
    expect((await app.send('PUT', `/api/scripts/${script.id}`, changed)).status).toBe(200);
    expect(await app.get('/api/scripts')).toEqual([{ id: script.id, ...changed }]);
    expect(await app.get(`/api/scripts/${script.id}`)).toEqual({ id: script.id, ...changed });
    expect((await app.request(`/api/scripts/${script.id}`, { method: 'DELETE' })).status).toBe(204);
    expect((await app.request(`/api/scripts/${script.id}`)).status).toBe(404);
    expect((await app.send('PUT', `/api/scripts/${script.id}`, changed)).status).toBe(404);
  });

  it('have different names, and there is a limit', async () => {
    await create({ name: 'Label 0' });
    expect((await create({ name: 'LABEL 0' })).status).toBe(409);
    for (let index = 1; index < MAX_SCRIPTS; index++) expect((await create({ name: `Label ${index}` })).status).toBe(201);
    expect((await create({ name: 'One more' })).status).toBe(409);
  });

  it('need a name and some code', async () => {
    expect((await create({ name: '' })).status).toBe(400);
    expect((await create({ name: 'Empty', source: ' ' })).status).toBe(400);
  });
});

describe('trying a script', () => {
  it('shows what it finds, and saves nothing', async () => {
    expect(await attempt(SOURCE)).toEqual({ findings: FOUND });
    expect(await attempt(SOURCE, 'something else')).toEqual({ findings: [] });
    expect(await app.get('/api/scripts')).toEqual([]);
  });

  it('can say which format a barcode has', async () => {
    const source = 'return { model: codes.map(({ format, text }) => `${format}/${text}`) }';
    expect(await attempt(source, 'DataMatrix: SN:1\r\n\nSN: 2')).toMatchObject({
      findings: [{ value: 'DataMatrix/SN:1' }, { value: '/SN: 2' }],
    });
  });

  it('shows what is wrong with it', async () => {
    expect(await attempt('return nope')).toEqual({ problem: expect.stringContaining('nope'), line: 1 });
    expect(await attempt('return { serial: "1" }')).toEqual({ problem: expect.stringContaining('“serial” is not a field') });
    expect(await attempt('while (true) {}')).toEqual({ problem: 'It took longer than 100 ms' });
  });
});

describe('the readers for a label', () => {
  it('are the scripts that are switched on', async () => {
    const { id } = await created({ name: 'Example' });
    await create({ name: 'Off', enabled: false });
    expect((await labelReaders(app.db, app.runner)).map((reader) => reader.id)).toEqual([`script-${id}`, 'rules']);
    const readers = await scriptReaders(app.db, app.runner);
    expect(readers.map(({ id, name }) => ({ id, name }))).toEqual([{ id: `script-${id}`, name: 'Your script Example' }]);
    expect(await readers[0]!.read(LABEL)).toEqual(FOUND);
  });

  it('fail one by one', async () => {
    await create({ name: 'A', source: 'while (true) {}' });
    await create({ name: 'B' });
    const readers = await scriptReaders(app.db, app.runner);
    const results = await Promise.allSettled(readers.map((reader) => reader.read(LABEL)));
    expect(results).toMatchObject([{ status: 'rejected' }, { status: 'fulfilled', value: FOUND }]);
  });
});

describe('what a script returns', () => {
  it('may be a list, and is cleaned and never repeated', () => {
    expect(readFindings({ partNumber: [' A1\u0000', 'A1', '', null, 'B2'], serialNumber: null }, LABEL)).toEqual([
      { field: 'partNumber', value: 'A1', codes: [] },
      { field: 'partNumber', value: 'B2', codes: [] },
    ]);
  });

  it.each([['text'], [[]], [{ serialNumber: 12345 }], [{ vendor: 'x'.repeat(201) }], [{ constructor: 'x' }]])(
    'is refused when it is not usable: %j',
    (value) => expect(() => readFindings(value, LABEL)).toThrow(),
  );
});
