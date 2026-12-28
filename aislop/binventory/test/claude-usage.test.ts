import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestClaude, EMPTY_ANSWER, refuse, reply, TEST_KEY } from '../dev/claude.js';
import { openClaude, type ClaudeTask } from '../src/server/claude.js';
import { monthStart, reserveReading } from '../src/server/claude-usage.js';
import { inHousehold, startHousehold } from '../src/server/households.js';
import type { AdminLand } from '../src/shared/operator.js';
import { newLogin } from './crossing-data.js';
import { SERVER, startApp, type TestApp } from './helpers.js';
import { JPEG } from './photos.js';

const haiku = 'claude-haiku-5-5';
const sonnet = 'claude-sonnet-5-6';
const settings = { baseUrl: 'https://claude.example.com', signIn: { apiKey: TEST_KEY }, model: haiku, receiptModel: sonnet };
const task = (about: ClaudeTask['about']): ClaudeTask => ({ about, instructions: 'test', schema: {}, content: [{ type: 'text', text: 'test' }] });
let app: TestApp;
let fake: ReturnType<typeof createTestClaude>;
beforeEach(async () => {
  app = await startApp();
  fake = createTestClaude(() => reply(EMPTY_ANSWER));
  fake.app.post('/v1/messages/count_tokens', (c) => c.json({ input_tokens: 4_000 }));
  vi.stubGlobal('fetch', fake.app.request);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await app.close();
});

const ask = (about: ClaudeTask['about']) => openClaude(settings, app.db).ask(task(about), new AbortController().signal);
const seed = async (home: number, readings: number, premium: number, pooled = 0, cost = 0, start = Date.now()) =>
  app.db.run(
    `WITH RECURSIVE calls(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM calls WHERE n < ?)
     INSERT INTO claude_calls (household_id, started_at, sonnet, pooled, reserved, nanodollars)
     SELECT ?, ?, CASE WHEN n <= ? THEN 1 ELSE 0 END, ?, 0, ? FROM calls`, readings, home, start, premium, pooled, cost,
  );

it('uses Sonnet only for premium photos and receipts, then continues with Haiku and records returned usage', async () => {
  await seed(1, 298, 298);
  for (const kind of ['script', 'lookup', 'receipt', 'label', 'label', 'receipt'] as const) await ask(kind);
  expect(fake.requests.map(({ body }) => body.model)).toEqual([haiku, haiku, sonnet, sonnet, haiku, haiku]);
  const rows = await app.db.all('SELECT reserved, pooled, nanodollars FROM claude_calls WHERE nanodollars > 0 ORDER BY id');
  expect(rows).toEqual([475000, 475000, 9500000, 9500000, 475000, 475000].map((nanodollars) => ({ reserved: 0, pooled: 0, nanodollars })));
  expect((await app.get<AdminLand>('/api/admin-land')).households[0]).toMatchObject({ readings: 304, dollars: 0.0209 });
});

it('bills a long prompt at the higher price of Haiku', async () => {
  fake.state.answer = () => Response.json({ ...EMPTY_ANSWER, type: 'message', content: [{ type: 'text', text: '{}' }], stop_reason: 'end_turn',
    usage: { input_tokens: fake.requests.length === 1 ? 100_000 : 100_001, output_tokens: 200 } });
  await ask('script');
  await ask('script');
  expect(await app.db.all('SELECT nanodollars FROM claude_calls ORDER BY id')).toEqual([{ nanodollars: 10_100_000 }, { nanodollars: 50_500_500 }]);
});

it('counts and bills a reading that somebody leaves or that takes too long, but not one that is refused', async () => {
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => Promise.race([
    fake.app.request(url, init), new Promise((_, reject) => init.signal!.addEventListener('abort', reject)),
  ]));
  const leaving = new AbortController();
  fake.state.answer = () => {
    leaving.abort();
    return new Promise(() => undefined);
  };
  await expect(openClaude(settings, app.db).ask(task('script'), leaving.signal)).rejects.toMatchObject({ reason: 'cancelled' });
  fake.state.answer = () => new Promise(() => undefined);
  await expect(openClaude(settings, app.db, 0.2).ask(task('script'), new AbortController().signal)).rejects.toMatchObject({ reason: 'timeout' });
  fake.state.answer = () => refuse(400, 'invalid_request_error');
  await expect(ask('script')).rejects.toMatchObject({ reason: 'rejected' });
  await expect(openClaude(settings, app.db).ask(task('script'), AbortSignal.abort())).rejects.toMatchObject({ reason: 'cancelled' });
  const billed = 4_000 * 100 + 8_192 * 500;
  expect(await app.db.all('SELECT nanodollars FROM claude_calls')).toEqual([{ nanodollars: billed }, { nanodollars: billed }]);
});

it.skipIf(!SERVER)('asks to try again while the rest of the shared budget is only reserved', async () => {
  const { userId } = await newLogin(app, 'Noor');
  const home = await startHousehold(app.db, 'House C', userId);
  await seed(home, 1, 0, 1, 9_999_000_000);
  await inHousehold(home, async () => {
    const held = await reserveReading(app.db, false, 2048);
    await expect(ask('lookup')).rejects.toMatchObject({ status: 503 });
    await held.cancel();
    await ask('lookup');
  });
});

it.skipIf(!SERVER)('gives each premium household but the first ten dollars of its own a month, also with many readings at once', async () => {
  const { userId } = await newLogin(app, 'Ida');
  const a = await startHousehold(app.db, 'House D', userId);
  const b = await startHousehold(app.db, 'House E', userId);
  const ten = 10_000_000_000;
  await seed(a, 1, 0, 1, 4_000_000_000);
  await seed(a, 1, 1, 0, ten, monthStart(Date.now()) - 1);
  await seed(a, 1, 1, 0, ten - 5 * 9_500_000);
  await seed(1, 1, 1, 0, 2 * ten);
  await app.db.run('UPDATE households SET premium = 1 WHERE id IN (?, ?)', a, b);
  const budgets = async () => (await app.get<AdminLand>('/api/admin-land')).households.map(({ budget }) => budget);
  expect(await budgets()).toEqual([null, { dollars: 9.9525, limit: 10 }, { dollars: 0, limit: 10 }]);

  const together = await Promise.allSettled(Array.from({ length: 12 }, () => inHousehold(a, () => ask('receipt'))));
  expect(together.some(({ status }) => status === 'fulfilled')).toBe(true);
  for (const result of together) if (result.status === 'rejected') expect([429, 503]).toContain(result.reason.status);
  for (let left = 5 - together.filter(({ status }) => status === 'fulfilled').length; left > 0; left--) await inHousehold(a, () => ask('label'));
  expect(fake.requests.at(-1)!.body).toMatchObject({ model: sonnet, max_tokens: 150 });
  expect(await budgets()).toEqual([null, { dollars: 10, limit: 10 }, { dollars: 0, limit: 10 }]);

  const day = new Date(monthStart(Date.now(), 1)).toLocaleDateString('en-US', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const refusal = { status: 429, message: `Your household’s Claude budget is used up until ${day}; type it in or scan a barcode instead.` };
  for (const kind of ['label', 'script'] as const) await expect(inHousehold(a, () => ask(kind))).rejects.toMatchObject(refusal);
  expect(fake.requests).toHaveLength(5);
  await inHousehold(b, () => ask('label'));
  await ask('label');
  expect(await app.get<AdminLand>('/api/admin-land')).toMatchObject({ sharedDollars: 4, households: [{ dollars: 20.0095 }, { dollars: 14 }, { dollars: 0.0095 }] });
});

it('holds the last places across servers, releases failures, counts unusable answers and leaves barcodes and typing alone', async () => {
  const other = SERVER ? app.connect() : app.db;
  await seed(1, 500, 300, 0, 0, monthStart(Date.now()) - 1);
  await seed(1, 499, 299);
  try {
    const results = await Promise.allSettled([app.db, other].map((db) => reserveReading(db, true, 8192)));
    expect(results.filter(({ status }) => status === 'rejected')).toHaveLength(1);
    for (const result of results) if (result.status === 'fulfilled') {
      expect(result.value.sonnet).toBe(true);
      await result.value.cancel();
    }
  } finally {
    if (SERVER) await other.close();
  }
  fake.state.answer = () => refuse(400, 'invalid_request_error');
  await expect(ask('receipt')).rejects.toMatchObject({ reason: 'rejected' });
  fake.state.answer = () => reply('not json');
  await expect(ask('label')).rejects.toMatchObject({ reason: 'unusable' });
  const site = app.open({ claude: openClaude(settings, app.db) });
  const form = new FormData();
  form.set('request', JSON.stringify({ mode: 'detect', codes: [] }));
  form.set('photo', new File([JPEG], 'photo.jpg', { type: 'image/jpeg' }));
  const send = () => app.request('/api/labels', { method: 'POST', body: form }, site);
  const blocked = await send();
  expect(blocked.status).toBe(429);
  const day = new Date(monthStart(Date.now(), 1)).toLocaleDateString('en-US', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  expect(await blocked.json()).toEqual({ error: `Your household has used all 500 readings until ${day}; type it in or scan a barcode instead.` });
  form.delete('photo');
  expect((await send()).status).toBe(200);
  const item = await app.add({ name: 'Lamp', type: 'asset' });
  expect((await app.scan(item.code))[0]?.name).toBe('Lamp');
  expect(fake.requests).toHaveLength(2);
});

it.skipIf(!SERVER)('shares only actual nonpremium spending across homes, excluding the first, premium homes and last month', async () => {
  const { userId } = await newLogin(app, 'Mira');
  const a = await startHousehold(app.db, 'House A', userId);
  const b = await startHousehold(app.db, 'House B', userId);
  await app.db.run('UPDATE households SET premium = 0 WHERE id = 1');
  await seed(a, 1, 0, 1, 10_000_000_000, monthStart(Date.now()) - 1);
  await seed(a, 1, 0, 1, 9_999_525_000);
  await inHousehold(b, () => ask('receipt'));
  expect(fake.requests[0]!.body).toMatchObject({ model: haiku, max_tokens: 150 });
  expect(await app.db.first('SELECT nanodollars, pooled FROM claude_calls WHERE household_id = ?', b)).toEqual({ nanodollars: 475000, pooled: 1 });
  await expect(inHousehold(a, () => ask('script'))).rejects.toMatchObject({ status: 429 });
  await expect(inHousehold(b, () => ask('lookup'))).rejects.toMatchObject({ status: 429 });
  await ask('receipt');
  expect((await app.send('PUT', `/api/admin-land/homes/${a}/premium`, { premium: true })).status).toBe(204);
  await inHousehold(a, () => ask('label'));
  await expect(inHousehold(b, () => ask('receipt'))).rejects.toMatchObject({ status: 429 });
  expect((await app.send('PUT', `/api/admin-land/homes/${b}/premium`, { premium: true })).status).toBe(204);
  await inHousehold(b, () => ask('receipt'));
  await inHousehold(b, () => ask('script'));
  expect(fake.requests.map(({ body }) => body.model)).toEqual([haiku, haiku, sonnet, sonnet, haiku]);
  expect(await app.get<AdminLand>('/api/admin-land')).toMatchObject({ people: 2, sharedDollars: 10 });
});
