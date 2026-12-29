import { afterEach, beforeEach, expect, it } from 'vitest';
import { recordEvent } from '../src/server/history.js';
import { pace } from '../src/server/pace.js';
import type { PaceReport } from '../src/shared/pace.js';
import { startApp, type TestApp } from './helpers.js';
import { labelFor } from './printing.js';

let app: TestApp;
beforeEach(async () => { app = await startApp(); });
afterEach(async () => { await app.close(); });

const zone = 'America/Los_Angeles';
const minute = 60_000;
const start = Date.parse('2025-03-09T07:50:00Z');
const actor = (minutes: number) => ({ db: app.db, userId: 1, now: start + minutes * minute });
async function add(name: string, minutes: number) {
  const { id } = await app.add({ name });
  await app.db.run('UPDATE events SET at = ? WHERE thing_id = ?', actor(minutes).now, id);
  return id;
}

it('splits time but not things at midnight and measures the median between distinct first touches', async () => {
  const first = await add('Spool', 0);
  await add('Gauge', 9);
  await add('Strip', 11);
  await add('Ruler', 11);
  await recordEvent(actor(12), { type: 'restocked', thing: first });
  await recordEvent(actor(13), { type: 'edited', thing: first });
  await add('Chalk', 15);
  await add('Gloves', 16);
  await recordEvent(actor(36), { type: 'attribute', thing: first });
  const report = await pace(actor(56), zone);
  expect(report.day).toBe('2025-03-09');
  expect(report.active).toBe(true);
  expect(report.latest).toMatchObject({ things: 6, seconds: 2160, perHour: 10, medianSeconds: 180 });
  expect(report.best).toEqual(report.latest);
  expect(report.daily).toMatchObject({ things: 4, seconds: 1560, perHour: 9, medianSeconds: 150 });
  expect((await pace(actor(57), zone, '2025-03-08')).daily).toMatchObject({ things: 2, seconds: 600, perHour: null, medianSeconds: null });
  expect((await pace(actor(57), 'UTC')).daily).toEqual(report.all);
  expect((await pace(actor(57), zone)).active).toBe(false);
  await recordEvent(actor(57), { type: 'moved', thing: first });
  await add('Bowl', 58);
  await add('Spoon', 58);
  const next = await pace(actor(59), zone);
  expect(next.latest).toMatchObject({ things: 3, seconds: 60, perHour: null, medianSeconds: null });
  expect(next.best).toEqual(report.best);
  expect(next.all).toMatchObject({ things: 9, seconds: 2220, perHour: 10, medianSeconds: 180 });
});

it('ranks by throughput rather than median and keeps short or batch-heavy runs out of the record', async () => {
  for (const [i, minutes] of [0, 1, 2, 20, 45, 50, 55, 60, 65, 90, 90, 90, 90, 90, 100, 110, 140, 142, 144].entries()) {
    await add(`Thread ${i}`, minutes);
  }
  const report = await pace(actor(145), zone);
  expect(report.recent.map((run) => run.perHour)).toEqual([12, 15, 21, 45]);
  expect(report.recent[0]?.medianSeconds).toBe(60);
  expect(report.best).toMatchObject({ perHour: 15, medianSeconds: 300, seconds: 1200, things: 5 });
});

it('ignores undone moves and counts only confirmed labels, never requests or expired history', async () => {
  const bin = await app.add({ name: 'Crate', type: 'bin', portable: true });
  const place = await app.add({ name: 'Hall', type: 'location' });
  await app.db.run('UPDATE events SET at = ?', start);
  await app.move(bin.code, place.id);
  const movedAt = (await app.thing(bin.code)).lastSeenAt;
  expect((await app.send('POST', `/api/things/${bin.code}/move/undo`, { movedAt })).status).toBe(200);
  const only = await app.get<PaceReport>('/api/pace?timeZone=UTC');
  expect(only.latest).toMatchObject({ start: new Date(start).toISOString(), things: 2, perHour: null, labelsPrinted: null });
  expect(only.daily.things).toBe(0);
  await app.add({ name: 'Cable' });
  for (const state of ['printed', 'waiting', 'cancelled']) {
    const { id } = await (await app.send('POST', '/api/print/jobs', labelFor(bin.id))).json() as { id: number };
    await app.db.run('UPDATE print_jobs SET state = ? WHERE id = ?', state, id);
  }
  const now = await app.get<PaceReport>('/api/pace?timeZone=UTC');
  expect(now.latest).toMatchObject({ things: 1, labelsPrinted: 1 });
  expect(now.daily.labelsPrinted).toBe(1);
  expect(now.all.labelsPrinted).toBeNull();
  expect((await app.request('/api/pace?timeZone=NotReal')).status).toBe(400);
});
