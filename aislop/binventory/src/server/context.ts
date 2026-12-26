import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { z } from 'zod';
import { normalizeCode } from '../shared/codes.js';
import type { ActiveSession } from './sessions.js';
import type { Database, Queries } from './storage.js';

export type AppEnv = { Variables: { session: ActiveSession } };

export interface Actor<Db extends Queries = Database> {
  db: Db;
  userId: number;
  now: number;
}

export const change = <T>(actor: Actor, work: (actor: Actor<Queries>) => Promise<T>): Promise<T> =>
  actor.db.transaction((db) => work({ ...actor, db }));

export const fail = (status: ContentfulStatusCode, message: string) => new HTTPException(status, { message });

export function codeParam(c: Context): string {
  const code = normalizeCode(c.req.param('code') ?? '');
  if (!code) throw fail(404, 'Not found');
  return code;
}

/** The body is the file itself, and the address says its name. */
export function readUpload(c: Context, fallback: string) {
  if (!c.req.raw.body) throw fail(400, 'The file is empty');
  return {
    name: c.req.query('name') || fallback,
    contentType: (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase(),
    size: Number(c.req.header('content-length') ?? Number.NaN),
    body: c.req.raw.body,
  };
}

export async function readBody<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
  const json = await c.req.json().catch(() => {
    throw fail(400, 'The request body is not JSON');
  });
  const result = schema.safeParse(json);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw fail(400, issue ? `${issue.path.join('.')}: ${issue.message}` : 'Invalid request');
  }
  return result.data;
}
