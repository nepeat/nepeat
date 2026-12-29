import type { Pace, PaceReport, PaceSession } from '../shared/pace.js';
import { fail, type Actor } from './context.js';
import { PRINT_HISTORY } from './printing.js';

const BREAK = 20 * 60_000;
const DAY = 86_400_000;

interface Entry {
  at: number;
  done: string | null;
}

interface Session {
  start: number;
  end: number;
  firsts: number[];
  steps: number[];
  labels: number;
}

function sessions(entries: Entry[]) {
  const runs: Session[] = [];
  const seen = new Set<string>();
  for (const { at, done } of entries) {
    let run = runs.at(-1);
    if (!run || at - run.end > BREAK) {
      run = { start: at, end: at, firsts: [], steps: [], labels: 0 };
      runs.push(run);
      seen.clear();
    }
    run.end = at;
    if (done && !seen.has(done)) {
      seen.add(done);
      const previous = run.steps.at(-1);
      if (previous === undefined || Math.floor(previous / 1000) !== Math.floor(at / 1000)) run.steps.push(at);
      run.firsts.push(at);
    }
  }
  return runs.filter((run) => run.firsts.length);
}

function median(gaps: number[]) {
  if (!gaps.length) return null;
  gaps.sort((a, b) => a - b);
  const middle = Math.floor(gaps.length / 2);
  const ms = gaps.length % 2 ? gaps[middle]! : (gaps[middle - 1]! + gaps[middle]!) / 2;
  return Math.round(ms / 1000);
}

function measure(runs: Session[], labelsPrinted: number | null, from = -Infinity, until = Infinity): Pace {
  let things = 0, elapsed = 0, timed = 0, duration = 0;
  const gaps: number[] = [];
  const within = (at: number) => at >= from && at < until;
  for (const { start, end, firsts, steps: actions } of runs) {
    if (end < from || start >= until) continue;
    const span = Math.min(end, until) - Math.max(start, from);
    const times = firsts.filter(within);
    things += times.length;
    elapsed += span;
    const steps = actions.filter(within);
    if (steps.length < 3) continue;
    timed += times.length;
    duration += span;
    for (let i = 1; i < steps.length; i++) gaps.push(steps[i]! - steps[i - 1]!);
  }
  return {
    things, seconds: Math.round(elapsed / 1000), labelsPrinted,
    perHour: duration ? Math.round(timed * 3_600_000 / duration) : null,
    medianSeconds: median(gaps),
  };
}

function calendar(timeZone: string) {
  try {
    return new Intl.DateTimeFormat('sv-SE', { timeZone });
  } catch {
    throw fail(400, 'Give a time zone such as America/Los_Angeles.');
  }
}

function dayBounds(format: Intl.DateTimeFormat, day: string) {
  const midnight = Date.parse(day);
  const boundary = (after: boolean) => {
    let low = midnight - DAY, high = midnight + 2 * DAY;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const date = format.format(mid);
      if (date < day || (after && date === day)) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  return [boundary(false), boundary(true)] as const;
}

export async function pace({ db, now }: Actor, timeZone: string, requested?: string): Promise<PaceReport> {
  const format = calendar(timeZone);
  const day = requested ?? format.format(now);
  const [from, until] = dayBounds(format, day);
  const entries = await db.all<Entry>(
    `SELECT at, CASE WHEN type IN ('added','restocked','picked','counted','found','moved','stowed','discarded','liquidated','removed')
                     THEN thing_id END AS done
     FROM events e WHERE restores IS NULL AND NOT EXISTS (SELECT 1 FROM events r WHERE r.restores = e.id)
       AND type NOT IN ('restored','loan_undone','lent','returned')
     UNION ALL SELECT created_at, thing_id FROM arrivals
     ORDER BY at, done`);
  const runs = sessions(entries);
  const kept = now - PRINT_HISTORY;
  const prints = await db.all<{ created_at: number }>(
    "SELECT created_at FROM print_jobs WHERE state = 'printed' AND created_at >= ? ORDER BY created_at", kept);
  let index = 0;
  for (const { created_at: at } of prints) {
    while (runs[index + 1] && runs[index + 1]!.start - at < at - runs[index]!.end) index++;
    const run = runs[index];
    if (run && at >= run.start - BREAK && at <= run.end + BREAK) run.labels++;
  }
  let best: PaceSession | null = null;
  let fastest = 0;
  const recent: PaceSession[] = [];
  for (const run of runs) {
    const session = {
      ...measure([run], run.start < kept ? null : run.labels),
      start: new Date(run.start).toISOString(), end: new Date(run.end).toISOString(),
    };
    const span = run.end - run.start;
    if (span >= BREAK && session.perHour !== null && run.steps.length * 2 >= session.things && session.things / span > fastest) {
      best = session;
      fastest = session.things / span;
    }
    if (session.perHour !== null || run === runs.at(-1)) recent.push(session);
  }
  return {
    day, timeZone, active: now - (runs.at(-1)?.end ?? -Infinity) <= BREAK,
    latest: recent.at(-1) ?? null, recent: recent.slice(-8), best,
    daily: measure(runs, from < kept ? null : prints.filter(({ created_at }) => created_at >= from && created_at < until).length, from, until),
    all: measure(runs, runs.some(({ start }) => start < kept) ? null : prints.length),
  };
}
