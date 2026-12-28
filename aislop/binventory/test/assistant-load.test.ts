import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { noTwins } from '../src/server/assistant-tool.js';
import type { Queries } from '../src/server/storage.js';
import { save, startAssistant, type Assistant } from './assistant.js';
import type { TestApp } from './helpers.js';

let app: TestApp;
let assistant: Assistant;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ app, assistant, close } = await startAssistant());
});
afterEach(async () => {
  vi.restoreAllMocks();
  await close();
});

it('looks through everything once for all the numbers of a batch', async () => {
  const radio = await app.add({ name: 'Radio', serialNumber: 'RX-100 7', identifiers: ['02:00:5E:10:00:01'], assetTag: 'T-9', barcode: '4006381333931' });
  let asked = 0;
  const all: Queries['all'] = (sql, ...values) => {
    asked++;
    return app.db.all(sql, ...values);
  };
  const items = Array.from({ length: 50 }, (_, i) => ({ serialNumber: `NEW${i}`, identifiers: Array.from({ length: 30 }, (_, j) => `ID${i}X${j}`) }));
  await noTwins({ ...app.db, all }, items);
  expect(asked).toBe(1);
  for (const twin of [{ serialNumber: 'rx1007' }, { identifiers: ['x1', '02005e100001'] }, { assetTag: 't-9' }, { serialNumber: '4006381333931' }]) {
    await expect(noTwins(app.db, [...items, twin])).rejects.toThrow(`is already on ${radio.code}`);
  }
  await expect(noTwins(app.db, [...items, { assetTag: 'id3x4' }])).rejects.toThrow('id3x4 is on two of these');
  await noTwins(app.db, [{ serialNumber: 'unknown' }, { serialNumber: 'Unknown' }, { serialNumber: 'SAME', identifiers: ['same'] }]);
});

it('refuses numbers that are in use when it adds or receives', async () => {
  const radio = await app.add({ name: 'Radio', serialNumber: 'RX1007' });
  const bin = await app.add({ type: 'bin', name: 'Box' });
  const error = `RX-1007 is already on ${radio.code}. Check that before adding another.`;
  expect(await assistant('add', { place: bin.code, things: [{ name: 'Desk lamp' }, { name: 'Radio', serialNumber: 'RX-1007' }] })).toEqual({ error });
  const { id, lines } = await assistant<{ id: number; lines: { id: number }[] }>('order', { lines: [{ description: 'Radio', quantity: 2 }], ...save() });
  const delivery = { order: id, line: lines[0]!.id, place: bin.code };
  expect(await assistant('receive', { ...delivery, things: [{ name: 'Radio', serialNumber: 'RX-1007' }] })).toEqual({ error });
  expect((await assistant('receive', { ...delivery, things: [{ serialNumber: 'A1' }, { serialNumber: 'A-1' }] })).error).toContain('is on two of these');
});

it('reads only the page of a search that was asked for', async () => {
  const bin = await app.add({ type: 'bin', name: 'Box' });
  for (const part of [1, 2]) {
    await assistant('add', { place: bin.code, things: Array.from({ length: 30 }, (_, i) => ({ name: `Widget ${part}-${i}` })), ...save() });
  }
  const pages = [];
  for (const offset of [0, 25, 50, 75]) {
    pages.push(await assistant<{ things: { code: string }[]; more: boolean }>('find', { query: 'widget', offset }));
  }
  expect(pages.map(({ things, more }) => [things.length, more])).toEqual([[25, true], [25, true], [10, false], [0, false]]);
  expect(new Set(pages.flatMap(({ things }) => things.map(({ code }) => code))).size).toBe(60);
});

it('gives up on a change that would keep others waiting', async () => {
  const bin = await app.add({ type: 'bin', name: 'Box' });
  const args = { place: bin.code, things: Array.from({ length: 20 }, (_, i) => ({ name: `Lamp ${i}` })), ...save() };
  const start = Date.now();
  let calls = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => start + 200 * calls++);
  expect((await assistant('add', args)).error).toBe('This takes too long at once, so nothing was saved. Send fewer at a time.');
  vi.restoreAllMocks();
  expect(await app.search('Lamp')).toEqual([]);
  expect(await assistant('add', args)).toMatchObject({ saved: true });
});
