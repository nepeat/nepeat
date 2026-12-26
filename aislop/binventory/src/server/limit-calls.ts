import { createMiddleware } from 'hono/factory';
import { fail } from './context.js';

const HOUR = 60 * 60 * 1000;
const MAX_LARGE_READS = 2;
let largeReads = 0;

export const limitReaderUploads = createMiddleware(async (c, next) => {
  if (!c.req.header('transfer-encoding') && Number(c.req.header('content-length')) <= 64 * 1024) return next();
  if (largeReads >= MAX_LARGE_READS) throw fail(503, 'Other photos or receipts are being read. Try again in a minute.');
  largeReads++;
  try {
    await next();
  } finally {
    largeReads--;
  }
});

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
