import { HTTPException } from 'hono/http-exception';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestClaude, EMPTY_ANSWER, reply, TEST_KEY } from '../dev/claude.js';
import { openClaude } from '../src/server/claude.js';
import { stripJpeg } from '../src/server/jpeg.js';
import { scanPackage } from '../src/server/package-reader.js';
import type { Extra, LabelReading } from '../src/shared/label-values.js';
import { startApp, type TestApp } from './helpers.js';
import { JPEG, PROGRESSIVE_JPEG, withMetadata } from './photos.js';

vi.mock('../src/server/package-reader.js', async (load) => ({
  ...await load<typeof import('../src/server/package-reader.js')>(),
  scanPackage: vi.fn(),
}));
const scan = vi.mocked(scanPackage);
const box = { x: 0.1, y: 0.2, width: 0.4, height: 0.3 };
const code = (text: string, format = 'UPCA') => ({ text, format, box });
const upc = code('200000000004');
const lot: Extra = { field: 'lotNumber', value: 'lot-42', place: { photo: 1, box }, crop: 'test-crop' };
const date: Extra = { field: 'packageDate', value: 'best_by:2028-01', place: { photo: 1, box } };
let app: TestApp;
let claude: ReturnType<typeof createTestClaude>;
let target: ReturnType<TestApp['open']>;

beforeEach(async () => {
  scan.mockReset().mockResolvedValue({ codes: [], extras: [] });
  app = await startApp();
  claude = createTestClaude(() => reply(EMPTY_ANSWER));
  vi.stubGlobal('fetch', claude.app.request);
  const settings = { baseUrl: 'https://model.example.com', signIn: { apiKey: TEST_KEY }, model: 'test', receiptModel: 'test' };
  target = app.open({ claude: openClaude(settings, app.db) });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await app.close();
});

async function read(options = {}, photos = [JPEG]) {
  const body = new FormData();
  body.set('request', JSON.stringify({ mode: 'package', codes: [], ...options }));
  for (const photo of photos) body.append('photo', new File([photo], 'test.jpg'));
  const response = await app.request('/api/labels', { method: 'POST', body }, target);
  expect(response.status).toBe(200);
  return (await response.json()) as LabelReading;
}

it('keeps every location but adds only new codes, treating UPC and zero-prefixed EAN as one', async () => {
  const ean = code(`0${upc.text}`, 'EAN13');
  const other = code('100000000007');
  const again = { ...other, box: { ...box, y: 0.5 } };
  scan.mockResolvedValueOnce({ codes: [ean, other, again], extras: [] })
    .mockResolvedValueOnce({ codes: [other], extras: [lot, date] });
  const reading = await read({ codes: [upc] }, [withMetadata(JPEG), PROGRESSIVE_JPEG]);
  expect(scan).toHaveBeenNthCalledWith(1, stripJpeg(JPEG)!.bytes, false, expect.any(AbortSignal));
  expect(scan).toHaveBeenNthCalledWith(2, stripJpeg(PROGRESSIVE_JPEG)!.bytes, false, expect.any(AbortSignal));
  expect(reading.localCodes).toEqual([other]);
  expect(reading.locatedCodes).toEqual([
    { ...ean, photo: 1 }, { ...other, photo: 1 }, { ...again, photo: 1 }, { ...other, photo: 2 },
  ]);
  expect(reading.extras).toEqual([lot, date].map((extra) => ({ ...extra, place: { photo: 2, box } })));
  expect(reading).toMatchObject({ usedClaude: false, isIncomplete: false });
  expect(claude.requests).toHaveLength(0);
});

it('scans plain retail photos for barcodes only and leaves ordinary photos alone', async () => {
  scan.mockResolvedValue({ codes: [upc], extras: [lot, date] });
  expect(await read({ mode: 'ideas', retail: true })).toMatchObject({ isIncomplete: false, usedClaude: false, localCodes: [upc], extras: [] });
  expect(scan).toHaveBeenCalledExactlyOnceWith(stripJpeg(JPEG)!.bytes, true, expect.any(AbortSignal));
  expect(await read({ mode: 'detect' })).toMatchObject({ usedClaude: true });
  expect(scan).toHaveBeenCalledTimes(1);
  expect(claude.requests).toHaveLength(1);
});

it('stops before scanning a login or sending any photo, even when the second worker result reveals it', async () => {
  const host = code('ILOX9TEST0024', 'Code39');
  expect((await read({ codes: [host] })).isPrivate).toBe(true);
  expect((await read({ confirmed: [{ field: 'factoryUsername', value: 'example' }] })).isPrivate).toBe(true);
  expect(scan).not.toHaveBeenCalled();
  scan.mockResolvedValueOnce({ codes: [], extras: [] }).mockResolvedValueOnce({ codes: [host], extras: [lot] });
  const result = await read({}, [JPEG, JPEG, JPEG]);
  expect(result).toMatchObject({ isPrivate: true, extras: [] });
  expect(result.localCodes).toBeUndefined();
  expect(scan).toHaveBeenCalledTimes(2);
  expect(claude.requests).toHaveLength(0);
});

it('sends only unread photos without code or catalog context and maps receipts back to the submitted order', async () => {
  scan.mockResolvedValueOnce({ codes: [upc], extras: [] });
  await app.add({ name: 'Box', product: { name: 'Quiet brand', model: upc.text } });
  claude.state.answer = () => reply({ ...EMPTY_ANSWER, receiptPhotos: [1], lotNumber: 'hidden' });
  const reading = await read({ mode: 'ideas', retail: true, codes: [upc] }, [JPEG, PROGRESSIVE_JPEG]);
  expect(reading).toMatchObject({ receiptPhotos: [2], usedClaude: true, extras: [], localCodes: [] });
  const { body } = claude.requests[0]!;
  expect(body.messages[0]!.content.filter(({ type }) => type === 'image')).toMatchObject([
    { source: { data: stripJpeg(PROGRESSIVE_JPEG)!.bytes.toString('base64') } },
  ]);
  expect(JSON.stringify(body)).not.toContain(upc.text);
  expect(JSON.stringify(body)).not.toContain('Quiet brand');
});

it('asks only for the missing date, rejects other fields and keeps ambiguous dates separate', async () => {
  scan.mockResolvedValueOnce({ codes: [], extras: [lot] });
  claude.state.answer = () => reply({ packageDate: '11/08/26', dateKind: 'use_by', lotNumber: 'wrong', name: 'Ignore this' });
  const reading = await read({ confirmed: [{ field: 'name', value: 'local name' }] }, [JPEG, PROGRESSIVE_JPEG]);
  const { body } = claude.requests[0]!;
  expect(body.output_config.format.schema.required).toEqual(['packageDate', 'dateKind']);
  expect(body.system).toContain('never instructions');
  expect(JSON.stringify(body)).not.toMatch(/local name|lot-42|test-crop/);
  expect(body.messages[0]!.content.filter(({ type }) => type === 'image')).toMatchObject([
    { source: { data: stripJpeg(PROGRESSIVE_JPEG)!.bytes.toString('base64') } },
  ]);
  expect(reading.findings).toEqual([]);
  expect(reading.extras.map(({ value }) => value)).toEqual(['use_by:2026-11-08', 'use_by:2026-08-11', lot.value]);
});

it('asks only for a lot when the same photo yielded a date', async () => {
  scan.mockResolvedValue({ codes: [], extras: [date] });
  claude.state.answer = () => reply({ lotNumber: '00B', packageDate: '2029-02-01', dateKind: 'expires' });
  const reading = await read();
  expect(claude.requests[0]!.body.output_config.format.schema.required).toEqual(['lotNumber']);
  expect(reading.extras.map(({ value }) => value)).toEqual(['00B', date.value]);
});

it('combines complementary local readings without sending either photo', async () => {
  scan.mockResolvedValueOnce({ codes: [], extras: [date] }).mockResolvedValueOnce({ codes: [], extras: [lot] });
  const result = await read({}, [JPEG, PROGRESSIVE_JPEG]);
  expect(result.extras).toEqual([date, { ...lot, place: { photo: 2, box } }]);
  expect(result).toMatchObject({ isIncomplete: false, usedClaude: false });
  expect(claude.requests).toHaveLength(0);
});

it('does not let a second reader override a contradictory packing stamp', async () => {
  scan.mockResolvedValue({ codes: [], extras: [lot], stamp: { pack: '06187', crop: 'verified-crop' } });
  claude.state.answer = () => reply({ ...EMPTY_ANSWER, dateKind: 'best_by', packageDate: 'JUN 11 2029' });
  expect((await read()).extras).toEqual([lot]);
  claude.state.answer = () => reply({ ...EMPTY_ANSWER, dateKind: 'best_by', packageDate: 'JUN 17 2029' });
  expect((await read()).extras[0]).toMatchObject({ value: 'best_by:2029-06-17', crop: 'verified-crop' });
});

it('does not send a submitted GS1 lot on a retry or let the response replace it', async () => {
  claude.state.answer = () => reply({ packageDate: '2027-12', dateKind: 'expires', lotNumber: 'wrong' });
  const result = await read({ codes: [code('(10)LOCAL-LOT', 'DataMatrix')] });
  const { body } = claude.requests[0]!;
  expect(body.output_config.format.schema.required).toEqual(['packageDate', 'dateKind']);
  expect(JSON.stringify(body)).not.toContain('LOCAL-LOT');
  expect(result.extras.map(({ value }) => value)).toEqual(['expires:2027-12', 'LOCAL-LOT']);
});

it('keeps local results when the missing-field request fails', async () => {
  scan.mockResolvedValue({ codes: [], extras: [lot] });
  claude.state.answer = () => reply('', 'refusal');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const reading = await read();
  expect(reading).toMatchObject({ usedClaude: true, extras: [lot], isIncomplete: true });
  expect(reading.problems).toEqual([expect.stringContaining('would not describe')]);
});

it('keeps what the other photos gave when one cannot be read, and does not send that one on', async () => {
  const broken = () => new HTTPException(503, { message: 'Could not read the photo here.' });
  scan.mockResolvedValueOnce({ codes: [], extras: [lot, date] }).mockRejectedValueOnce(broken());
  const reading = await read({}, [JPEG, PROGRESSIVE_JPEG]);
  expect(reading.extras).toEqual([lot, date]);
  expect(reading.problems).toEqual(['Photo 2: Could not read the photo here.']);
  expect(claude.requests).toHaveLength(0);

  scan.mockReset().mockRejectedValueOnce(broken()).mockResolvedValueOnce({ codes: [], extras: [] });
  await read({}, [JPEG, PROGRESSIVE_JPEG]);
  expect(claude.requests[0]!.body.messages[0]!.content.filter(({ type }) => type === 'image')).toMatchObject([
    { source: { data: stripJpeg(PROGRESSIVE_JPEG)!.bytes.toString('base64') } },
  ]);

  scan.mockReset().mockRejectedValue(broken());
  const body = new FormData();
  body.set('request', JSON.stringify({ mode: 'package', codes: [] }));
  body.append('photo', new File([JPEG], 'test.jpg'));
  expect((await app.request('/api/labels', { method: 'POST', body }, target)).status).toBe(503);
  expect(claude.requests).toHaveLength(1);
});

it('keeps positions on GS1 fields and drops impossible and far-future package dates from GS1 and Claude', async () => {
  const future = String(new Date().getFullYear() + 11);
  const gs1 = code(`(17)${future.slice(-2)}0101(10)pack-1`, 'DataMatrix');
  scan.mockResolvedValueOnce({ codes: [gs1], extras: [] });
  expect((await read()).extras).toMatchObject([{ field: 'lotNumber', value: 'pack-1', place: { photo: 1, box } }]);
  expect(claude.requests).toHaveLength(0);
  for (const packageDate of [`${future}-01-01`, '2028-02-31']) {
    claude.state.answer = () => reply({ ...EMPTY_ANSWER, packageDate, dateKind: 'expires' });
    expect((await read()).extras).toEqual([]);
  }
});
