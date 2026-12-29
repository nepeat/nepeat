import { z } from 'zod';
import { levelAt, pointsAt, seats, type Cat, type CatChange, type Mood, type Seat } from '../shared/cat.js';
import type { EventType } from '../shared/types.js';
import { changeOnce, fail, type Actor } from './context.js';
import { requireHousehold } from './households.js';
import type { Database, Queries } from './storage.js';

const HOUR = 3_600_000;
const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: process.env['CAT_TIME_ZONE'] || 'UTC', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

export function moodAt(hours: number, hour: number): Mood {
  if (hours <= 8) return 'hungry';
  if (hours <= 18) return 'peckish';
  if (hour < 6 || hour >= 23) return 'asleep';
  return hours >= 36 ? 'full' : 'content';
}

const missions = [
  { task: 'Put 5 things away', goal: 5, counts: ['added', 'moved', 'stowed', 'restocked'] },
  { task: 'Make 7 changes', goal: 7 },
  { task: 'Add a photo or a note', goal: 1, counts: ['attached', 'note'] },
  { task: 'Add 3 things', goal: 3, counts: ['added'] },
  { task: 'Move or count 3 things', goal: 3, counts: ['moved', 'counted', 'stowed', 'found'] },
];

export interface Meal {
  bites: (EventType | 'note' | 'label')[];
  /** How many of the bites leave no entry in the history, where the others are counted. */
  unlisted: number;
  /** Something was written to the history, even if it is no bite, such as an undo. */
  listed?: boolean;
}

interface Row {
  cat_name: string;
  cat_seat: Seat;
  cat_fed_until: number;
  cat_day: string;
  cat_work: number;
  cat_event: number;
  cat_visit: string;
  cat_points: number;
  gamification: number;
}

const read = ({ db, userId }: Actor<Queries>) =>
  db.first<Row>(
    `SELECT cat_name, cat_seat, cat_fed_until, cat_day, cat_work, cat_event, cat_visit, cat_points, gamification
     FROM households h JOIN users u ON u.id = ? WHERE h.id = ?`, userId, requireHousehold(),
  );

function clock(now: number) {
  const text = calendar.format(now);
  const day = text.slice(0, 10);
  const hour = Number(text.slice(-5, -3));
  const mission = missions[Math.floor(Date.parse(day) / 86_400_000) % missions.length]!;
  return { day, hour, mission };
}

function view(row: Row | undefined, now: number, papers?: string): Cat | null {
  if (!row?.gamification) return null;
  const { day, hour, mission: { task, goal } } = clock(now);
  return {
    name: row.cat_name, seat: row.cat_seat, mood: moodAt((row.cat_fed_until - now) / HOUR, hour),
    points: row.cat_points, level: levelAt(row.cat_points), day, task, goal, done: row.cat_day === day ? row.cat_work : 0,
    ...(papers && { papers }),
  };
}

const lines = new WeakMap<Database, Promise<unknown>>();

/** One at a time, so that a slow cat never holds more than one connection. */
function inLine<T>(db: Database, work: () => Promise<T>): Promise<T> {
  const result = (lines.get(db) ?? Promise.resolve()).then(work);
  lines.set(db, result.catch(() => undefined));
  return result;
}

export const readCat = (actor: Actor, papers?: string) =>
  inLine(actor.db, async () => view(await read(actor), actor.now, papers));

export const visitCat = (actor: Actor, papers?: string) =>
  inLine(actor.db, () => feed(actor, { bites: [], unlisted: 0 }, true, papers));

async function quietly<T>(db: Database, work: () => Promise<T>) {
  try {
    return await inLine(db, work);
  } catch (error) {
    console.error('The cat was not fed:', error instanceof Error ? error.constructor.name : 'unknown error');
    return undefined;
  }
}

/**
 * Only after the change was saved, and outside of its transaction, so that nothing about the cat can undo a save or
 * hold one up. Never fails. What it misses in the history is counted the next time.
 */
export async function feedLater(actor: Actor, meal: Meal) {
  if (meal.listed || meal.bites.length) await quietly(actor.db, () => feed(actor, meal));
}

/** Feeds it and says how it is. That is kept with the saved answer, so that a retry gives the same one. */
export const tellCat = (actor: Actor, meal: Meal, answer: Record<string, unknown>) =>
  quietly(actor.db, async () => {
    const { cat, up } = await feed(actor, meal);
    if (!cat) return undefined;
    const told = { mood: cat.mood, level: cat.level, up };
    if (actor.requestId) {
      await actor.db.run('UPDATE saved_requests SET result = ? WHERE actor = ? AND request_id = ?',
        JSON.stringify({ ...answer, cat: told }), actor.userId, actor.requestId);
    }
    return told;
  });

/** What an earlier answer to the same request said, unless the person turned it off since then. */
export const keptCat = (actor: Actor) =>
  quietly(actor.db, async () => {
    const row = await actor.db.first<{ result: string }>(
      `SELECT r.result FROM saved_requests r JOIN users u ON u.id = r.actor AND u.gamification = 1
       WHERE r.actor = ? AND r.request_id = ?`, actor.userId, actor.requestId ?? '');
    return row && (JSON.parse(row.result) as { cat?: { mood: Mood; level: number; up: boolean } }).cat;
  });

/**
 * An undo takes back the point of what it undoes. The labels of an assistant only count here if they are from before
 * the cat. With both ends of the range and no join, PostgreSQL reads only the new entries of a long history.
 */
const EARNED = `SELECT actor, SUM(points) AS points, MAX(id) AS latest FROM (
    SELECT id, actor, CASE WHEN type = 'loan_undone' THEN -1 WHEN restores IS NULL AND (type <> 'queued' OR ?1 = 0) THEN 1 ELSE 0 END AS points
    FROM events WHERE id > ?1 AND id < ?2
    UNION ALL
    SELECT id, (SELECT u.actor FROM events u WHERE u.id = e.restores AND u.restores IS NULL AND u.type <> 'queued'), -1
    FROM events e WHERE id > ?1 AND id < ?2 AND restores IS NOT NULL
  ) AS entries WHERE actor IS NOT NULL GROUP BY actor ORDER BY actor`;

/** An undo never takes a level away. */
async function credit(db: Queries, userId: number, points: number) {
  if (points < 0) {
    const { cat_points: had } = (await db.first<{ cat_points: number }>('SELECT cat_points FROM users WHERE id = ?', userId))!;
    points = Math.max(points, pointsAt(levelAt(had)) - had);
  }
  return (await db.first<{ cat_points: number }>(
    'UPDATE users SET cat_points = cat_points + ? WHERE id = ? RETURNING cat_points', points, userId,
  ))!.cat_points;
}

async function feed(actor: Actor<Queries>, { bites, unlisted }: Meal, visit = false, papers?: string) {
  const { db, userId, now } = actor;
  const row = await read(actor);
  if (!row) return { cat: null, snack: false, up: false };
  const { day, mission } = clock(now);
  const home = requireHousehold();
  const cursor = row.cat_event;
  const earned = new Map<number, number>();
  const entries = await db.all<{ actor: number; points: number; latest: number }>(EARNED, cursor, Number.MAX_SAFE_INTEGER);
  // Another server can have counted them at the same time.
  if (entries.length && await db.first('UPDATE households SET cat_event = ? WHERE id = ? AND cat_event = ? RETURNING id',
    Math.max(...entries.map(({ latest }) => latest)), home, cursor)) {
    for (const { actor, points } of entries) earned.set(actor, points);
  }
  const snack = visit && row.cat_visit < day &&
    !!await db.first('UPDATE users SET cat_visit = ? WHERE id = ? AND cat_visit < ? RETURNING id', day, userId, day);
  earned.set(userId, (earned.get(userId) ?? 0) + unlisted + Number(snack));
  for (const [person, points] of earned) {
    if (!points) continue;
    const total = await credit(db, person, points);
    if (person === userId) row.cat_points = total;
  }
  const eaten = bites.length + Number(snack);
  if (eaten) {
    const full = row.cat_fed_until || now + 24 * HOUR;
    row.cat_fed_until = Math.min(now + 48 * HOUR, Math.max(now, full) + (bites.length * 9 + Number(snack) * 6) * HOUR);
    const done = row.cat_day === day ? row.cat_work : 0;
    row.cat_work = Math.min(mission.goal, done + bites.filter((kind) => !mission.counts || mission.counts.includes(kind)).length);
    row.cat_day = day;
    await db.run('UPDATE households SET cat_fed_until = ?, cat_day = ?, cat_work = ? WHERE id = ?', row.cat_fed_until, day, row.cat_work, home);
  }
  return { cat: view(row, now, papers), snack, up: levelAt(row.cat_points) > levelAt(row.cat_points - eaten) };
}

export const catChange = z.union([
  z.strictObject({ name: z.string().trim().min(1).max(24) }),
  z.strictObject({ seat: z.enum(['bin', 'carton', 'melon', 'moon', 'crown']) }),
  z.strictObject({ gamification: z.boolean() }),
]);

export const changeCat = (actor: Actor, input: CatChange) =>
  changeOnce(actor, ['cat', input], async (current) => {
    const { db, userId } = current;
    if ('gamification' in input) {
      await db.run('UPDATE users SET gamification = ? WHERE id = ?', Number(input.gamification), userId);
      return;
    }
    const row = await read(current);
    if (!row?.gamification) throw fail(403, 'Gamification is off.');
    if ('name' in input) await db.run('UPDATE households SET cat_name = ? WHERE id = ?', input.name, requireHousehold());
    else {
      if (levelAt(row.cat_points) < seats[input.seat]) throw fail(409, 'This seat is still locked.');
      await db.run('UPDATE households SET cat_seat = ? WHERE id = ?', input.seat, requireHousehold());
    }
  });
