import { AsyncLocalStorage } from 'node:async_hooks';
import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { readAddressed, readOldCode, shortIdOf } from '../shared/codes.js';
import type { Membership } from '../shared/households.js';
import { fail } from './context.js';
import { COOKIE } from './sessions.js';
import type { Database, Queries } from './storage.js';

export const HOUSEHOLD_HEADER = 'x-binventory-household';
const HOUSEHOLD_COOKIE = '__Host-binventory-household';
const YEAR = 365 * 24 * 60 * 60;

export type { Membership };

export const FIRST = 1;
const current = new AsyncLocalStorage<number>();

export function inHousehold<T>(id: number, work: () => T): T {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid household');
  return current.run(id, work);
}

export const inShared = <T>(work: () => T): T => current.exit(work);
export const currentHousehold = () => current.getStore();

export function requireHousehold(): number {
  const id = currentHousehold();
  if (!id) throw new Error('This needs a household');
  return id;
}

export const membershipsOf = (db: Queries, userId: number) =>
  db.all<Membership>(
    `SELECT h.id, h.name, m.role FROM members m JOIN households h ON h.id = m.household_id
     WHERE m.user_id = ? AND h.closed_at IS NULL ORDER BY m.joined_at, h.id`,
    userId,
  );

export const openHouseholds = async (db: Queries) =>
  (await db.all<{ id: number }>('SELECT id FROM households WHERE closed_at IS NULL ORDER BY id')).map(({ id }) => id);

async function householdOf(db: Queries, code: string) {
  if (readOldCode(code)) return FIRST;
  return (await db.first<{ household_id: number }>('SELECT household_id FROM codes WHERE short_id = ?', shortIdOf(code)))?.household_id;
}

export async function startHousehold(db: Database, name: string, userId: number, now = Date.now(), country = 'United States'): Promise<number> {
  return inHousehold(FIRST, () => db.transaction(async (tx) => {
    const added = await tx.first<{ id: number }>('INSERT INTO households (name, created_at, country) VALUES (?, ?, ?) RETURNING id', name, now, country);
    await db.addHousehold(tx, added!.id);
    await tx.run("INSERT INTO members (household_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)", added!.id, userId, now);
    return added!.id;
  }));
}

export async function chooseHousehold(c: Context, db: Queries, own: Membership[], isPage: boolean): Promise<Membership | undefined> {
  const asked = c.req.header(HOUSEHOLD_HEADER) ?? (isPage ? undefined : c.req.query('household'));
  if (asked !== undefined) {
    const found = own.find(({ id }) => String(id) === asked);
    if (!found) {
      c.header('x-binventory-access', 'ended');
      throw fail(403, 'You are not in this household.');
    }
    return found;
  }
  const last = own.find(({ id }) => String(id) === getCookie(c, HOUSEHOLD_COOKIE)) ?? own[0];
  if (!isPage) return last;
  const picked = c.req.query('household');
  const selected = picked === undefined ? last : own.find(({ id }) => String(id) === picked);
  if (!selected) return undefined;
  const code = c.req.path.split('/').map(readAddressed).find((text) => text !== null);
  const coded = code && own.length > 1 ? await householdOf(db, code) : undefined;
  const opened = own.find(({ id }) => id === coded) ?? selected;
  if (opened !== last || picked !== undefined) keepHousehold(c, opened.id);
  return opened;
}

export const keepHousehold = (c: Context, id: number) =>
  setCookie(c, HOUSEHOLD_COOKIE, String(id), { ...COOKIE, maxAge: YEAR });
