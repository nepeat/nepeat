import { SPECIES } from './dex-types.js';

export interface Catch {
  first: number;
  count: number;
}

export interface Dex {
  caught: Record<number, Catch>;
  scans: number;
  longest: number;
  bestMinute: number;
  /** Times of the last minute. */
  recent: number[];
  /** Local days with a scan, as YYYY-MM-DD. */
  days: string[];
}

export const emptyDex = (): Dex => ({ caught: {}, scans: 0, longest: 0, bestMinute: 0, recent: [], days: [] });

const known = new Set(SPECIES.map(one => one.type));

export function dayOf(at: number): string {
  const date = new Date(at);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-');
}

export function record(dex: Dex, scan: { at: number; codeType: number; text: string }): { dex: Dex; fresh: boolean } {
  const recent = [...dex.recent.filter(at => at > scan.at - 60_000), scan.at];
  const day = dayOf(scan.at);
  const old = dex.caught[scan.codeType];
  const caught = known.has(scan.codeType)
    ? { ...dex.caught, [scan.codeType]: old ? { ...old, count: old.count + 1 } : { first: scan.at, count: 1 } }
    : dex.caught;
  return {
    fresh: known.has(scan.codeType) && !old,
    dex: {
      caught,
      scans: dex.scans + 1,
      longest: Math.max(dex.longest, scan.text.length),
      bestMinute: Math.max(dex.bestMinute, recent.length),
      recent,
      days: dex.days.includes(day) ? dex.days : [...dex.days, day].sort(),
    },
  };
}

const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000;

/** The longest run of days, and the run that reaches today or yesterday. */
export function streaks(days: string[], today: string): { best: number; current: number } {
  let best = 0, run = 0, last = NaN;
  for (const day of days) {
    run = dayNumber(day) - last === 1 ? run + 1 : 1;
    last = dayNumber(day);
    best = Math.max(best, run);
  }
  return { best, current: dayNumber(today) - last <= 1 ? run : 0 };
}

export function achievements(dex: Dex): { name: string; goal: string; done: boolean }[] {
  const caught = SPECIES.filter(one => dex.caught[one.type]);
  const streak = streaks(dex.days, dayOf(Date.now())).best;
  return [
    { name: 'First stripe', goal: '1 type', done: caught.length >= 1 },
    { name: 'Collector', goal: '5 types', done: caught.length >= 5 },
    { name: 'Curator', goal: '15 types', done: caught.length >= 15 },
    { name: 'Square eyes', goal: 'A 2D code', done: caught.some(one => one.shape === 'matrix') },
    { name: 'Rare find', goal: 'A rare type', done: caught.some(one => one.rarity === 'Rare' || one.rarity === 'Legendary') },
    { name: 'Legend', goal: 'A legendary type', done: caught.some(one => one.rarity === 'Legendary') },
    { name: 'Centurion', goal: '100 scans', done: dex.scans >= 100 },
    { name: 'Rapid fire', goal: '20 in a minute', done: dex.bestMinute >= 20 },
    { name: 'Long read', goal: '100 characters', done: dex.longest >= 100 },
    { name: 'Regular', goal: '3 days in a row', done: streak >= 3 },
    { name: 'Devoted', goal: '7 days in a row', done: streak >= 7 },
  ];
}

const whole = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

export function parseDex(text: string): Dex {
  const data = JSON.parse(text) as Partial<Dex> | null;
  if (!data || typeof data.caught !== 'object' || !data.caught || !whole(data.scans) || !Array.isArray(data.days)) throw new Error('Not a Stripedex file');
  const caught: Dex['caught'] = {};
  for (const [type, entry] of Object.entries(data.caught)) {
    if (known.has(Number(type)) && whole(entry?.first) && whole(entry.count)) caught[Number(type)] = { first: entry.first, count: entry.count };
  }
  return {
    caught,
    scans: data.scans,
    longest: whole(data.longest) ? data.longest : 0,
    bestMinute: whole(data.bestMinute) ? data.bestMinute : 0,
    recent: [],
    days: data.days.filter((day): day is string => typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day)).sort(),
  };
}
