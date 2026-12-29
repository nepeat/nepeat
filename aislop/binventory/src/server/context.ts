import { createHash } from 'node:crypto';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { PAGE_HEADER } from '../shared/changes.js';
import { OUTDATED } from '../shared/inputs.js';
import { PAGE_SIZE, PAGES_HEADER, type Page } from '../shared/pages.js';
import { feedLater, type Meal } from './cat.js';
import type { Membership } from './households.js';
import type { ActiveSession } from './sessions.js';
import { requireRoom } from './storage-usage.js';
import { retireSuggestions } from './suggestion-state.js';
import type { Database, Queries } from './storage.js';

export type AppEnv = { Variables: { session: ActiveSession; household: Membership; memberships: Membership[] } };

export interface Actor<Db extends Queries = Database> {
  db: Db;
  userId: number;
  now: number;
  requestId?: string;
  assistant?: string;
  meal?: Meal;
  changedThings?: Set<string>;
}

/** Who brings a meal feeds the cat with it, after everything is saved. */
export async function change<T>(actor: Actor, work: (actor: Actor<Queries>) => Promise<T>): Promise<T> {
  const meal = actor.meal ?? { bites: [], unlisted: 0 };
  const result = await actor.db.transaction(async (db) => {
    await requireRoom(db);
    const changedThings = actor.changedThings ?? new Set<string>();
    const value = await work({ ...actor, db, meal, changedThings });
    if (!actor.changedThings) await retireSuggestions(db, changedThings);
    return value;
  });
  if (!actor.meal) void feedLater(actor, meal);
  return result;
}

export function inTransaction(db: Database, tx: Queries): Database {
  return { ...db, ...tx, transaction: (work) => work(tx) };
}

export const fail = (status: ContentfulStatusCode, message: string) => new HTTPException(status, { message });

export function listLimit(c: Context) {
  const pages = c.req.header(PAGES_HEADER);
  if (pages === undefined) return undefined;
  const limit = Number(pages) * PAGE_SIZE;
  if (!/^[1-9]\d*$/.test(pages) || !Number.isSafeInteger(limit)) throw fail(400, 'Invalid page count');
  return limit;
}

export function listResponse<T>(c: Context, page: Page<T>) {
  return c.json(c.req.header(PAGES_HEADER) ? page : page.rows);
}

export function actorFor(c: Context<AppEnv>, db: Database): Actor {
  const requestId = c.req.header('idempotency-key');
  if (requestId !== undefined && !z.uuid().safeParse(requestId).success) throw fail(400, 'Invalid request ID');
  return { db, userId: c.get('session').userId, now: Date.now(), ...(requestId && { requestId }) };
}

/** A page from before another person signed in must not act for them. The first pages did not say whose they are. */
export function requireSameAccount(c: Context, { userId }: ActiveSession) {
  const account = c.req.header('x-binventory-user') ?? (c.req.header(PAGE_HEADER) ? '1' : undefined);
  if (account !== undefined && account !== String(userId)) throw fail(401, 'The account has changed.');
}

export const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export async function savedChange({ db, userId, requestId }: Actor<Queries>, key: string) {
  if (!requestId) return;
  const saved = await db.first<{ fingerprint: string; result: string }>(
    'SELECT fingerprint, result FROM saved_requests WHERE actor = ? AND request_id = ?',
    userId,
    requestId,
  );
  if (saved && saved.fingerprint !== key) throw fail(409, 'The previous version was saved. Check it before saving anything else.');
  return saved;
}

export function changeOnce<T extends string | number | string[] | number[] | Record<string, unknown> | void>(
  actor: Actor,
  operation: readonly unknown[],
  work: (actor: Actor<Queries>) => Promise<T>,
  shouldSave?: (result: T) => boolean,
): Promise<T> {
  return change(actor, async (current) => {
    const { db, userId, requestId } = current;
    if (!requestId) return work(current);
    const key = fingerprint(operation);
    const saved = await savedChange(current, key);
    if (saved) return JSON.parse(saved.result) as T;
    const result = await work(current);
    if (shouldSave && !shouldSave(result)) return result;
    await db.run(
      'INSERT INTO saved_requests (actor, request_id, fingerprint, result) VALUES (?, ?, ?, ?)',
      userId,
      requestId,
      key,
      JSON.stringify(result ?? null),
    );
    return result;
  });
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
    if (issue?.message === OUTDATED) throw fail(409, OUTDATED);
    throw fail(400, issue ? `${issue.path.join('.')}: ${issue.message}` : 'Invalid request');
  }
  return result.data;
}
