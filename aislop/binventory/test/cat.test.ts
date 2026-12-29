import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { moodAt } from '../src/server/cat.js';
import { recordEvent } from '../src/server/history.js';
import { startHousehold } from '../src/server/households.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { levelAt, pointsAt, type Cat } from '../src/shared/cat.js';
import { save, startAssistant } from './assistant.js';
import { ask, newLogin, png } from './crossing-data.js';
import { SERVER, startApp, type TestApp } from './helpers.js';
import { labelFor } from './printing.js';

let app: TestApp;
beforeEach(async () => { app = await startApp(); });
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
});

const cat = async () => (await app.get<{ cat: Cat }>('/api/cat')).cat;
const open = async () => (await app.send('POST', '/api/cat/visit', {})).json() as Promise<{ cat: Cat; snack: boolean }>;

it('counts earlier history once and gives one snack per day even with two tabs', async () => {
  const { id } = await app.add({ name: 'Tray' });
  const now = Date.parse('2026-06-05T16:00Z');
  const time = vi.spyOn(Date, 'now').mockReturnValue(now);
  for (let i = 0; i < 14; i++) await recordEvent({ db: app.db, userId: 1, now }, { thing: id, type: 'counted' });
  const visits = await Promise.all([open(), open()]);
  expect(visits.filter(({ snack }) => snack)).toHaveLength(1);
  expect(await cat()).toMatchObject({ name: 'Emma', level: 2, points: 16 });
  expect((await open()).cat.points).toBe(16);
  time.mockReturnValue(now + 2 * 86_400_000);
  expect(await cat()).toMatchObject({ mood: 'hungry', level: 2, done: 0 });
  expect((await open()).cat.points).toBe(17);
  expect((await open()).cat.points).toBe(17);
});

it('feeds on notes, photos, labels, stock, counts and moves, not on rejected changes or retries', async () => {
  const bin = await app.add({ type: 'bin', name: 'Blue' });
  const item = await app.add({ name: 'Tape', type: 'consumable', quantity: 1 });
  expect((await app.move(item.id, bin.id)).status).toBe(200);
  await app.count(bin.id, [item.id], Date.now());
  expect((await app.send('POST', `/api/things/${item.id}/pick`, { take: 1 })).status).toBe(200);
  expect((await app.send('POST', `/api/things/${item.id}/note`, { text: 'Order more' })).status).toBe(204);
  expect((await app.send('POST', `/api/things/${item.id}/note`, { text: '' })).status).toBe(400);
  expect((await app.upload(item.id, 'image/png', png)).ok).toBe(true);
  const job = labelFor(bin.id);
  for (let i = 0; i < 2; i++) expect((await app.send('POST', '/api/print/jobs', job)).status).toBe(201);
  expect((await cat()).points).toBe(8);
});

it('shares a cat and mission, not points or settings, and checks seats on the server', async () => {
  const other = await newLogin(app, 'visitor');
  await app.db.run(`INSERT INTO members (household_id, user_id, role, joined_at) VALUES (1, ?, 'member', 1) ON CONFLICT DO NOTHING`, other.userId);
  const cookie = sessionCookie(await createSession(app.db, other.loginId));
  const site = app.open();
  const visit = () => ask(site, cookie, 'POST', '/api/cat/visit', {});
  await open();
  expect((await ask(site, cookie, 'PUT', '/api/cat', { name: 'Toast' })).status).toBe(204);
  expect((await app.send('PUT', '/api/cat', { seat: 'moon' })).status).toBe(409);
  await app.db.run('UPDATE users SET cat_points = ? WHERE id = 1', pointsAt(12));
  expect((await app.send('PUT', '/api/cat', { seat: 'moon' })).status).toBe(204);
  await app.add({ name: 'Cup' });
  expect(await (await visit()).json()).toMatchObject({ cat: { name: 'Toast', seat: 'moon', points: 1, done: (await cat()).done } });
  expect((await app.send('PUT', '/api/cat', { gamification: false })).status).toBe(204);
  expect(await cat()).toBeNull();
  await app.add({ name: 'Plate' });
  expect(await (await visit()).json()).toMatchObject({ cat: { name: 'Toast', points: 1 } });
  await app.send('PUT', '/api/cat', { gamification: true });
  expect((await cat()).points).toBe(pointsAt(12) + 2);
});

it.skipIf(!SERVER)('keeps the same level but a separate cat when changing households', async () => {
  await app.send('PUT', '/api/cat', { name: 'Toast' });
  await app.add({ name: 'Cup' });
  const second = await startHousehold(app.db, 'Workshop', 1);
  expect(await app.get(`/api/cat?household=${second}`)).toMatchObject({ cat: { name: 'Emma', points: 1 } });
  expect((await cat()).name).toBe('Toast');
});

it('previews without eating, reports the level on save, and hides even cached answers after opting out', async () => {
  const connection = await startAssistant();
  const { assistant, app: home } = connection;
  try {
    await home.db.run('UPDATE users SET cat_points = 14 WHERE id = 1');
    const input = { things: [{ name: 'Drill', type: 'asset' }] };
    expect(await assistant('add', input)).not.toHaveProperty('cat');
    expect(await home.get('/api/cat')).toMatchObject({ cat: { points: 14 } });
    const saved = { ...input, ...save() };
    const answer = await assistant('add', saved);
    expect(answer).toMatchObject({ cat: { level: 2, up: true, mood: expect.any(String) } });
    expect(await assistant('add', saved)).toEqual(answer);
    await home.send('PUT', '/api/cat', { gamification: false });
    expect(await assistant('add', saved)).not.toHaveProperty('cat');
    expect(await assistant('add', { things: [{ name: 'Saw' }], ...save() })).not.toHaveProperty('cat');
    await home.send('PUT', '/api/cat', { gamification: true });
    expect(await home.get('/api/cat')).toMatchObject({ cat: { points: 16 } });
  } finally {
    await connection.close();
  }
});

it('naps only with a full enough belly and keeps leveling after all the looks', () => {
  expect([48, 30, 15, 0].map((hours) => moodAt(hours, 9))).toEqual(['full', 'content', 'peckish', 'hungry']);
  expect(moodAt(36, 3)).toBe('asleep');
  expect(moodAt(-200, 3)).toBe('hungry');
  for (const level of [5, 10, 15, 20, 25, 123]) expect(levelAt(pointsAt(level))).toBe(level);
});
