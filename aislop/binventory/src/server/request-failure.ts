import type { Context } from 'hono';
import { matchedRoutes, routePath } from 'hono/route';
import pg from 'pg';
import { DatabaseUnavailable } from './storage.js';

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);

export const requestLabels = (c: Context, fallback = 'none') => ({
  method: METHODS.has(c.req.method) ? c.req.method : 'other',
  route: matchedRoutes(c).find((route) => route.method !== 'ALL')?.path ?? fallback,
});

function locations(error: Error) {
  const header = `${Error.prototype.toString.call(error)}\n`;
  const stack = error.stack;
  if (!stack?.startsWith(header)) return [];
  return Array.from(stack.slice(header.length).matchAll(/\/([\w.-]+\.[cm]?[jt]s:\d+:\d+)\)?$/gm), (match) => match[1]);
}

export function logFailure(c: Context, label: string, error: unknown) {
  const cause = error instanceof DatabaseUnavailable && error.cause instanceof Error ? error.cause : error;
  const code = cause instanceof Error && 'code' in cause ? cause.code : undefined;
  const database = cause instanceof pg.DatabaseError || error instanceof DatabaseUnavailable || code === 'ERR_SQLITE_ERROR';
  console.error(label, {
    ...requestLabels(c, routePath(c)),
    error: error instanceof Error ? error.constructor.name : 'unknown error',
    stack: cause instanceof Error ? locations(cause) : [],
    ...(database && typeof code === 'string' && /^[A-Z0-9_]{3,48}$/.test(code) && { code }),
    ...(cause instanceof pg.DatabaseError && { table: cause.table, constraint: cause.constraint, routine: cause.routine }),
  });
}
