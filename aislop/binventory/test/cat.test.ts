import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { visitCat } from '../src/server/cat.js';
import { recordEvent } from '../src/server/history.js';
import { inShared, startHousehold } from '../src/server/households.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { levelAt, moodAt, pointsAt, type Cat } from '../src/shared/cat.js';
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
const open = async () => (await app.send('PUT', '/api/cat/visit', {})).json() as Promise<{ cat: Cat; snack: boolean }>;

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
  const visit = () => ask(site, cookie, 'PUT', '/api/cat/visit', {});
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

it('saves, moves, counts, prints and answers an assistant while the cat is broken, and catches up afterwards', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const connection = await startAssistant();
  const { assistant, app: home } = connection;
  try {
    const bin = await home.add({ type: 'bin', name: 'Blue' });
    await home.get('/api/cat');
    await home.db.run('ALTER TABLE households RENAME COLUMN cat_event TO lost');
    try {
      const item = await home.add({ name: 'Tape', type: 'consumable', quantity: 2 });
      expect((await home.move(item.id, bin.id)).status).toBe(200);
      await home.count(bin.id, [item.id]);
      expect((await home.send('POST', `/api/things/${item.id}/pick`, { take: 1 })).status).toBe(200);
      expect((await home.send('POST', `/api/things/${item.id}/note`, { text: 'Order more' })).status).toBe(204);
      expect((await home.upload(item.id, 'image/png', png)).ok).toBe(true);
      const hint = new FormData();
      hint.set('input', JSON.stringify({ note: 'Lids', empty: false, at: Date.now(), base: null, keepPhoto: false, remove: false }));
      expect((await home.request(`/api/things/${bin.id}/hint`, { method: 'POST', headers: { 'Idempotency-Key': randomUUID() }, body: hint })).status).toBe(204);
      expect((await home.send('POST', '/api/print/jobs', labelFor(bin.id))).status).toBe(201);
      const answer = await assistant('add', { things: [{ name: 'Drill', type: 'asset' }], ...save() });
      expect(answer).toMatchObject({ saved: true });
      expect(answer).not.toHaveProperty('cat');
      expect((await home.request('/api/cat')).status).toBe(500);
      expect(log).toHaveBeenCalledWith('The cat was not fed:', expect.any(String));
    } finally {
      await home.db.run('ALTER TABLE households RENAME COLUMN lost TO cat_event');
    }
    await home.add({ name: 'Cup' });
    const { listed } = (await home.db.first<{ listed: number }>("SELECT COUNT(*) AS listed FROM events WHERE type <> 'queued'"))!;
    expect(await home.get('/api/cat')).toMatchObject({ cat: { points: listed } });
  } finally {
    await connection.close();
  }
});

it('answers a save and an assistant while the cat hangs', async () => {
  const connection = await startAssistant();
  const { assistant, app: home } = connection;
  const first = home.db.first;
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  vi.spyOn(home.db, 'first').mockImplementation(async (sql, ...values) => {
    if (sql.includes('cat_event')) await held;
    return first(sql, ...values) as never;
  });
  try {
    const [bin, cup] = [await home.add({ type: 'bin', name: 'Blue' }), await home.add({ name: 'Cup' })];
    expect((await home.move(cup.id, bin.id)).status).toBe(200);
    expect(await assistant('add', { things: [{ name: 'Saw' }], ...save() })).not.toHaveProperty('cat');
  } finally {
    release();
    await home.get('/api/cat');
    await connection.close();
  }
});

it.skipIf(!SERVER)('does not wait for a household row that something else holds', async () => {
  const cup = await app.add({ name: 'Cup' });
  await app.get('/api/cat');
  const other = app.connect();
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let taken = () => {};
  const isTaken = new Promise<void>((resolve) => { taken = resolve; });
  const holding = inShared(() => other.transaction(async (tx) => {
    await tx.run('SELECT 1 FROM households WHERE id = 1 FOR NO KEY UPDATE');
    taken();
    await held;
  }));
  await isTaken;
  try {
    expect((await app.send('POST', `/api/things/${cup.id}/note`, { text: 'Blue' })).status).toBe(204);
  } finally {
    release();
    await holding;
    await other.close();
  }
  expect((await cat()).points).toBe(2);
});

it('takes the point of an undone move back, but never a level', async () => {
  const bin = await app.add({ type: 'bin', name: 'Blue' });
  const { id } = await app.add({ type: 'bin', name: 'Red' });
  const loop = async () => {
    expect((await app.move(id, bin.id)).status).toBe(200);
    const { lastSeenAt: movedAt } = await app.thing(id);
    expect((await app.send('POST', `/api/things/${id}/move/undo`, { movedAt })).status).toBe(200);
  };
  for (let i = 0; i < 4; i++) await loop();
  expect((await cat()).points).toBe(2);
  await app.db.run('UPDATE users SET cat_points = ? WHERE id = 1', pointsAt(5) - 1);
  for (let i = 0; i < 3; i++) await loop();
  expect(await cat()).toMatchObject({ level: 5, points: pointsAt(5) });
});

it('takes the point of an undone loan back', async () => {
  const { id } = await app.add({ name: 'Cup' });
  for (let i = 0; i < 2; i++) {
    const { lendVersion: version } = await app.detail(id);
    const lent = await app.send('POST', `/api/loans/${id}`, { version, borrower: 'Sam' });
    expect(lent.status).toBe(200);
    const { id: loan } = await lent.json() as { id: number };
    expect((await app.send('POST', `/api/loans/${id}/undo`, { loan })).status).toBe(204);
  }
  expect((await cat()).points).toBe(1);
});

it('credits earlier history once when two servers open it together, without what was undone', async () => {
  const { id } = await app.add({ name: 'Tray' });
  for (let i = 0; i < 9; i++) await recordEvent({ db: app.db, userId: 1, now: 1 }, { thing: id, type: 'counted' });
  await recordEvent({ db: app.db, userId: 1, now: 1 }, { thing: id, type: 'counted', restores: 'previous' });
  await app.db.run('UPDATE households SET cat_event = 0');
  await app.db.run('UPDATE users SET cat_points = 0');
  const other = app.connect();
  try {
    const actor = { userId: 1, now: Date.now() };
    await Promise.all([visitCat({ ...actor, db: app.db }), visitCat({ ...actor, db: other })]);
  } finally {
    await other.close();
  }
  expect((await cat()).points).toBe(10);
});

it('naps only with a full enough belly and keeps leveling after all the looks', () => {
  expect([48, 30, 15, 0].map((hours) => moodAt(hours, 9))).toEqual(['full', 'content', 'peckish', 'hungry']);
  expect(moodAt(36, 3)).toBe('asleep');
  expect(moodAt(-200, 3)).toBe('hungry');
  for (const level of [5, 10, 15, 20, 25, 123]) expect(levelAt(pointsAt(level))).toBe(level);
});
