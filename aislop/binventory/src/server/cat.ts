import { z } from 'zod';
import { levelAt, seats, type Cat, type CatChange, type Mood, type Seat } from '../shared/cat.js';
import type { EventType } from '../shared/types.js';
import { changeOnce, fail, type Actor } from './context.js';
import { requireHousehold } from './households.js';
import type { Queries } from './storage.js';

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
  first?: number;
  last?: number;
  bites: (EventType | 'note' | 'label')[];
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

async function read({ db, userId }: Actor<Queries>) {
  return (await db.first<Row>(
    `SELECT cat_name, cat_seat, cat_fed_until, cat_day, cat_work, cat_event, cat_visit, cat_points, gamification
     FROM households h JOIN users u ON u.id = ? WHERE h.id = ?`, userId, requireHousehold(),
  ))!;
}

function clock(now: number) {
  const text = calendar.format(now);
  const day = text.slice(0, 10);
  const hour = Number(text.slice(-5, -3));
  const mission = missions[Math.floor(Date.parse(day) / 86_400_000) % missions.length]!;
  return { day, hour, mission };
}

function view(row: Row, now: number, papers?: string): Cat | null {
  if (!row.gamification) return null;
  const { day, hour, mission: { task, goal } } = clock(now);
  return {
    name: row.cat_name, seat: row.cat_seat, mood: moodAt((row.cat_fed_until - now) / HOUR, hour),
    points: row.cat_points, level: levelAt(row.cat_points), day, task, goal, done: row.cat_day === day ? row.cat_work : 0,
    ...(papers && { papers }),
  };
}

export const readCat = async (actor: Actor, papers?: string) => view(await read(actor), actor.now, papers);

export async function feed(actor: Actor<Queries>, meal: Meal, visit = false, papers?: string) {
  const { db, userId, now } = actor;
  const row = await read(actor);
  const { day, mission } = clock(now);
  const home = requireHousehold();
  const { first, last, bites } = meal;
  let cursor = row.cat_event;
  if (first === undefined || first > cursor + 1) {
    const past = await db.all<{ actor: number; points: number; latest: number }>(
      `SELECT actor, COUNT(*) AS points, MAX(id) AS latest FROM events
       WHERE id > ? AND id < ? GROUP BY actor ORDER BY actor`, cursor, first ?? Number.MAX_SAFE_INTEGER,
    );
    for (const old of past) {
      await db.run('UPDATE users SET cat_points = cat_points + ? WHERE id = ?', old.points, old.actor);
      if (old.actor === userId) row.cat_points += old.points;
      cursor = Math.max(cursor, old.latest);
    }
  }
  let snack = false;
  if (visit && row.cat_visit < day) {
    snack = !!await db.first('UPDATE users SET cat_visit = ? WHERE id = ? AND cat_visit < ? RETURNING id', day, userId, day);
  }
  const points = bites.length + Number(snack);
  if (points) {
    const result = (await db.first<{ cat_points: number }>(
      'UPDATE users SET cat_points = cat_points + ? WHERE id = ? RETURNING cat_points', points, userId,
    ))!;
    row.cat_points = result.cat_points;
    const full = row.cat_fed_until || now + 24 * HOUR;
    row.cat_fed_until = Math.min(now + 48 * HOUR, Math.max(now, full) + (bites.length * 9 + Number(snack) * 6) * HOUR);
    const done = row.cat_day === day ? row.cat_work : 0;
    row.cat_work = Math.min(mission.goal, done + bites.filter((kind) => !mission.counts || mission.counts.includes(kind)).length);
    row.cat_day = day;
  }
  cursor = last ?? cursor;
  if (points || cursor !== row.cat_event) {
    await db.run('UPDATE households SET cat_fed_until = ?, cat_day = ?, cat_work = ?, cat_event = ? WHERE id = ?',
      row.cat_fed_until, row.cat_day, row.cat_work, cursor, home);
  }
  const cat = view(row, now, papers);
  return { cat, snack, up: levelAt(row.cat_points) > levelAt(row.cat_points - points) };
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
    if (!row.gamification) throw fail(403, 'Gamification is off.');
    if ('name' in input) await db.run('UPDATE households SET cat_name = ? WHERE id = ?', input.name, requireHousehold());
    else {
      if (levelAt(row.cat_points) < seats[input.seat]) throw fail(409, 'This seat is still locked.');
      await db.run('UPDATE households SET cat_seat = ? WHERE id = ?', input.seat, requireHousehold());
    }
  });
