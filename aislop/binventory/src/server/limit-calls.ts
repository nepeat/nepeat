import { createMiddleware } from 'hono/factory';
import { fail } from './context.js';

const HOUR = 60 * 60 * 1000;

/** Each large upload stays in memory until it is answered. */
function limitUploads(most: number, busy: string) {
  let running = 0;
  return createMiddleware(async (c, next) => {
    if (!c.req.header('transfer-encoding') && Number(c.req.header('content-length')) <= 64 * 1024) return next();
    if (running >= most) throw fail(503, busy);
    running++;
    try {
      await next();
    } finally {
      running--;
    }
  });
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

/** Lets each person make one call at a time, and only so many in an hour. */
export function limitCalls({ perHour, busy, tooMany }: Limit) {
  const recent = new Map<number, number[]>();
  const waiting = new Set<number>();
  return async <T>(userId: number, work: () => Promise<T>): Promise<T> => {
    const now = Date.now();
    const calls = (recent.get(userId) ?? []).filter((at) => at > now - HOUR);
    if (waiting.has(userId)) throw fail(429, busy);
    if (calls.length >= perHour) throw fail(429, tooMany);
    recent.set(userId, [...calls, now]);
    waiting.add(userId);
    try {
      return await work();
    } finally {
      waiting.delete(userId);
    }
  };
}
