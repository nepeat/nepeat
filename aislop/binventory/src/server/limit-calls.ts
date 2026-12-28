import type { Context } from 'hono';
import { fail } from './context.js';
import { FIRST, requireHousehold } from './households.js';

const HOUR = 60 * 60 * 1000;

/** Each large upload stays in memory until it is answered. */
function limitUploads(most: number, busy: string) {
  const running = new Map<number, number>();
  return async <T>(c: Context, next: () => Promise<T>): Promise<T> => {
    if (!c.req.header('transfer-encoding') && Number(c.req.header('content-length')) <= 64 * 1024) return next();
    const household = requireHousehold();
    const count = running.get(household) ?? 0;
    if (count >= most) throw fail(503, busy);
    running.set(household, count + 1);
    try {
      return await next();
    } finally {
      const left = running.get(household)! - 1;
      if (left) running.set(household, left);
      else running.delete(household);
    }
  };
}

export const limitReaderUploads = limitUploads(2, 'Other photos or receipts are being read. Try again in a minute.');
/** On its own, because a reader keeps its place until Claude has answered. */
export const limitAttachments = limitUploads(4, 'Other files are being added. Try again in a minute.');
/** On its own, so that people can add photos while assistants do. */
export const limitAssistantUploads = limitUploads(2, 'Other photos are arriving. Send one at a time.');

const AT_ONCE = 2;
const IN_LINE = 100;
const lines = new Map<number, { count: number; running: number; waiting: (() => void)[] }>();

/** One process answers every household. One that asks for much at once waits for itself, except for the first. */
export async function inTurn<T>(work: () => Promise<T>, prepare?: () => Promise<unknown>): Promise<T> {
  const household = requireHousehold();
  if (household === FIRST) return work();
  const line = lines.get(household) ?? { count: 0, running: 0, waiting: [] };
  if (line.count >= IN_LINE) throw fail(503, 'Too much is happening at once in this household. Try again in a moment.');
  lines.set(household, line);
  line.count++;
  try {
    await prepare?.();
    // Whoever finishes hands over its place.
    if (line.running < AT_ONCE) line.running++;
    else await new Promise<void>((start) => line.waiting.push(start));
    try {
      return await work();
    } finally {
      const next = line.waiting.shift();
      if (next) next();
      else line.running--;
    }
  } finally {
    if (!--line.count) lines.delete(household);
  }
}

/** These wait for Claude, a catalog, a script or a printer, and have limits of their own. */
const WAITS_ELSEWHERE = /^\/api\/(labels|receipt-reading|lookup|scripts|print\/(socket|zebra)|changes)(\/|$)/;

/** The body comes first, so that a slow connection does not keep a place. */
export const takeTurn = (c: Context, next: () => Promise<void>) =>
  WAITS_ELSEWHERE.test(c.req.path) ? next() : inTurn(next, c.req.method === 'GET' ? undefined : () => c.req.text());

const MINUTE = 60 * 1000;
const MOST_ADDRESSES = 16_384;

/**
 * For addresses that answer without a sign-in. What they ask of the database takes connections that every signed-in
 * request needs too. So all of them together get a few at a time with a short line, and each address so many calls a
 * minute. Gives null when there is no place.
 */
export function limitStrangers({ atOnce, inLine, perMinute }: { atOnce: number; inLine: number; perMinute: number }) {
  const visits = new Map<string, { until: number; left: number }>();
  const waiting: (() => void)[] = [];
  let running = 0;
  return async <T extends object>(address: string, work: () => Promise<T>): Promise<T | null> => {
    const now = Date.now();
    let visit = visits.get(address);
    if (!visit || visit.until <= now) {
      visits.delete(address);
      if (visits.size >= MOST_ADDRESSES) visits.delete(visits.keys().next().value!);
      visits.set(address, (visit = { until: now + MINUTE, left: perMinute }));
    }
    if (!visit.left || waiting.length >= inLine) return null;
    visit.left--;
    // Whoever finishes hands over its place.
    if (running < atOnce) running++;
    else await new Promise<void>((start) => waiting.push(start));
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}

export type StrangerLimit = ReturnType<typeof limitStrangers>;

interface Limit {
  perHour: number;
  busy: string;
  tooMany: string;
}

/** Lets each person make one call at a time in a household, and only so many in an hour. */
export function limitCalls({ perHour, busy, tooMany }: Limit) {
  const recent = new Map<string, number[]>();
  const waiting = new Set<string>();
  return async <T>(userId: number, work: () => Promise<T>): Promise<T> => {
    const key = `${requireHousehold()}:${userId}`;
    const now = Date.now();
    const calls = (recent.get(key) ?? []).filter((at) => at > now - HOUR);
    if (waiting.has(key)) throw fail(429, busy);
    if (calls.length >= perHour) throw fail(429, tooMany);
    recent.set(key, [...calls, now]);
    waiting.add(key);
    try {
      return await work();
    } finally {
      waiting.delete(key);
    }
  };
}
