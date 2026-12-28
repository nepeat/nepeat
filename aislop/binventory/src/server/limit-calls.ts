import type { Context } from 'hono';
import { fail } from './context.js';
import { requireHousehold } from './households.js';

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
