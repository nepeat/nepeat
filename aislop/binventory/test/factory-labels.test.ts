import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestClaude, EMPTY_ANSWER, reply, TEST_KEY } from '../dev/claude.js';
import { openClaude } from '../src/server/claude.js';
import { runReaders } from '../src/server/label-readers.js';
import { builtInRules, readFactoryLabel } from '../src/shared/label-rules.js';
import type { LabelReading } from '../src/shared/label-values.js';
import { FACTORY_FIELDS, isFactoryField, type LabelCode } from '../src/shared/labels.js';
import { readFindings, writeSample } from '../src/shared/scripts.js';
import { startApp, type TestApp } from './helpers.js';
import { JPEG } from './photos.js';

const SERIAL = 'X9TEST0024';
const HOST = `ILO${SERIAL}`;
const PASSWORD = 'sY-4+.z9';
const code = (text: string, format = 'Code39'): LabelCode => ({ text, format, box: { x: 0, y: 0, width: 1, height: 1 } });
const sticker = [code(PASSWORD), code(HOST), code(SERIAL)];
const values = ({ findings }: LabelReading) => Object.fromEntries(findings.map(({ field, value }) => [field, value]));

describe('an iLO login sticker', () => {
  it('reads the DNS name with or without the serial barcode, and marks the usual user name as a guess', () => {
    for (const codes of [sticker, sticker.slice(0, 2), [...sticker, code('P12345-B21')]]) {
      const reading = readFactoryLabel(codes)!;
      expect(reading).toMatchObject({ isPrivate: true, isIncomplete: false, guesses: [] });
      expect(values(reading)).toEqual({
        serialNumber: SERIAL, factoryHostname: HOST, factoryUsername: 'Administrator', factoryPassword: PASSWORD,
      });
      expect(reading.findings.find(({ field }) => field === 'factoryUsername')).toMatchObject({ check: true, note: /guess/i, codes: [] });
      expect(reading.findings.find(({ field }) => field === 'factoryPassword')).toMatchObject({ check: true, codes: [0] });
    }
    expect(readFactoryLabel([code(SERIAL), code('ILO'), code(`https://example.com/${HOST}`)])).toBeNull();
  });

  it('does not choose among extra codes, borrow a password from another format or mix two units', () => {
    for (const codes of [[code(HOST)], [...sticker, code('ABCD1234')], [code(HOST), code(PASSWORD, 'Code128')]]) {
      const reading = readFactoryLabel(codes)!;
      expect(values(reading)).not.toHaveProperty('factoryPassword');
      expect(reading.guesses).toEqual([]);
    }
    expect(readFactoryLabel([...sticker, code('ILOX9TEST0042')])).toMatchObject({ isPrivate: true, findings: [] });
  });

  it('never runs a script or a public number rule on the password', async () => {
    const read = vi.fn(async () => [{ field: 'identifier' as const, value: PASSWORD, codes: [0] }]);
    const codes = [code('AB1234CD56EF'), code('1PABC'), ...sticker];
    const { findings } = await runReaders([{ id: 'script', name: 'Script', read }, builtInRules], codes);
    expect(read).not.toHaveBeenCalled();
    expect(findings.filter(({ field }) => !isFactoryField(field)).map(({ value }) => value)).toEqual([SERIAL]);
    for (const field of FACTORY_FIELDS) expect(() => readFindings({ [field]: PASSWORD }, codes)).toThrow('is not a field');
  });
});

describe('keeping logins out of shared data and later requests', () => {
  let app: TestApp;
  let target: ReturnType<TestApp['open']>;
  let claude: ReturnType<typeof createTestClaude>;
  let logged: ReturnType<typeof vi.spyOn>[];

  beforeEach(async () => {
    app = await startApp();
    claude = createTestClaude(() => reply(EMPTY_ANSWER));
    vi.stubGlobal('fetch', claude.app.request);
    const settings = { baseUrl: 'https://model.example.com', signIn: { apiKey: TEST_KEY }, model: 'test', receiptModel: 'test' };
    target = app.open({ claude: openClaude(settings, app.db) });
    const script = await app.send('POST', '/api/scripts', { name: 'Echo', source: 'return { serialNumber: codes[0].text };' });
    expect(script.status).toBe(201);
    vi.spyOn(app.runner, 'run').mockResolvedValue({ ok: true, value: { serialNumber: PASSWORD } });
    logged = (['log', 'warn', 'info', 'debug', 'error'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await app.close();
  });

  const read = async (codes: LabelCode[], confirmed: { field: string; value: string }[] = [], mode = 'ideas') => {
    const body = new FormData();
    body.append('request', JSON.stringify({ mode, codes, confirmed }));
    body.append('photo', new File([JPEG], 'test.jpg'));
    const response = await app.request('/api/labels', { method: 'POST', body }, target);
    expect(response.status).toBe(200);
    return (await response.json()) as LabelReading;
  };

  it('stops before scripts, matching other items or forwarding photos, even for ideas and manual corrections', async () => {
    await app.add({ name: 'Unrelated', serialNumber: PASSWORD, product: { name: 'Example', model: PASSWORD } });
    for (const mode of ['detect', 'ideas']) {
      expect(await read(sticker, [], mode)).toEqual(readFactoryLabel(sticker));
      for (const field of FACTORY_FIELDS) {
        const reading = await read([code(PASSWORD, 'Code128')], [{ field, value: PASSWORD }], mode);
        expect(reading).toMatchObject({ isPrivate: true, findings: [], guesses: [], products: [], existing: [] });
      }
    }
    expect(claude.requests).toHaveLength(0);
    expect(app.runner.run).not.toHaveBeenCalled();
    expect(await app.metrics()).toContain('binventory_ai_call_duration_seconds_count 0');
  });

  it('keeps only the login from an initial photo when the model repeats it in public fields', async () => {
    claude.state.answer = () => reply({
      ...EMPTY_ANSWER,
      factoryUsername: 'Example', factoryPassword: PASSWORD, factoryHostname: 'unit.example.com',
      serialNumber: PASSWORD, description: `Login: ${PASSWORD}`, partNumbers: [PASSWORD],
      otherNumbers: [{ value: PASSWORD, meaning: PASSWORD }], codes: [{ index: 1, meanings: [PASSWORD] }],
    });
    const codes = [code(PASSWORD, 'Code39Ext')];
    const reading = await read(codes);
    expect(reading).toMatchObject({ isPrivate: true, guesses: [], products: [], existing: [], extras: [], problems: [] });
    expect(values(reading)).toEqual({ factoryUsername: 'Example', factoryPassword: PASSWORD, factoryHostname: 'unit.example.com' });
    expect(reading.findings.every(({ check }) => check)).toBe(true);
    expect(JSON.stringify(reading).split(PASSWORD)).toHaveLength(2);
    await read(codes, reading.findings);
    expect(claude.requests).toHaveLength(1);
    expect(app.runner.run).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(claude.requests[0]!.body)).not.toContain(PASSWORD);
    expect(JSON.stringify(logged.map((spy) => spy.mock.calls))).not.toContain(PASSWORD);
    expect(await app.metrics()).not.toContain(PASSWORD);
  });

  it('does not try, save, offer or write scripts for recognizable samples or confirmed logins', async () => {
    const post = (path: string, data: object) => app.request(`/api/scripts${path}`, {
      method: 'POST', body: JSON.stringify(data), headers: { 'content-type': 'application/json' },
    }, target);
    const sample = { name: 'Login', source: 'return null;', sample: writeSample(sticker) };
    expect((await post('/try', sample)).status).toBe(400);
    expect((await post('', sample)).status).toBe(400);
    const serial = { field: 'serialNumber', value: SERIAL };
    for (const label of [
      { codes: sticker, values: [serial] },
      { codes: [code(SERIAL), code(PASSWORD)], values: [serial, { field: 'factoryPassword', value: PASSWORD }] },
    ]) {
      expect(await (await post('/offer', label)).json()).toEqual({ isUseful: false });
      expect(await (await post('/write', label)).json()).toEqual({ proposal: null });
    }
    expect(claude.requests).toHaveLength(0);
    expect(app.runner.run).not.toHaveBeenCalled();
  });
});
