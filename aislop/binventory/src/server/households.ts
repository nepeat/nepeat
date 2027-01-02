import { AsyncLocalStorage } from 'node:async_hooks';
import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { PAGE_HEADER } from '../shared/changes.js';
import { readAddressed, readOldCode, shortIdOf } from '../shared/codes.js';
import type { Membership } from '../shared/households.js';
import { fail } from './context.js';
import { COOKIE, type ActiveSession } from './sessions.js';
import type { Database, Queries } from './storage.js';

export const HOUSEHOLD_HEADER = 'x-binventory-household';
const HOUSEHOLD_COOKIE = '__Host-binventory-household';
const YEAR = 365 * 24 * 60 * 60;

export type { Membership };

export const FIRST = 1;
/** A later household counts from its own number times this, so the number of an order says whose it is. */
export const NUMBERS = 1_000_000;
const NUMBERED = /^\/(?:api\/)?(?:orders|picks|products|scripts|types)\/(\d{1,15})(?=\/|$)/;
const current = new AsyncLocalStorage<number>();
const acting = new AsyncLocalStorage<{ person: number; limited: boolean }>();

export function inHousehold<T>(id: number, work: () => T): T {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid space');
  return current.run(id, work);
}

export const inShared = <T>(work: () => T): T => current.exit(work);
export const currentHousehold = () => current.getStore();

export function requireHousehold(): number {
  const id = currentHousehold();
  if (!id) throw new Error('This needs a space');
  return id;
}

/** For a request of a person. Everything that it saves asks requireMember first. */
export const asMember = <T>(id: number, person: number, work: () => T, limited = false): T =>
  acting.run({ person, limited }, () => inHousehold(id, work));

/** Whether the person came in through the household's own provider, whose admin could be anybody there. */
export const isLimited = () => acting.getStore()?.limited === true;

/** A request can start before somebody leaves, or before the household is paused or closed, and arrive in full afterwards. */
export async function requireMember(db: Queries) {
  const [home, person] = [currentHousehold(), acting.getStore()?.person];
  if (home && person && !await db.first(
    'SELECT 1 FROM members m JOIN households h ON h.id = m.household_id AND h.closed_at IS NULL WHERE m.household_id = ? AND m.user_id = ?', home, person,
  )) throw fail(403, 'You are not a member of this space.');
}

/** A session through a household's own provider sees only that one, and as a member. What an owner does there could outlast the provider. */
export const membershipsOf = async (db: Queries, { userId, only }: Pick<ActiveSession, 'userId' | 'only'>): Promise<Membership[]> => {
  const homes = await db.all<Membership>(
    `SELECT h.id, h.name, m.role FROM members m JOIN households h ON h.id = m.household_id
     WHERE m.user_id = ? AND h.closed_at IS NULL ORDER BY m.joined_at, h.id`,
    userId,
  );
  return only === null ? homes : homes.filter(({ id }) => id === only).map((home) => ({ ...home, role: 'member' }));
};

export const openHouseholds = async (db: Queries) =>
  (await db.all<{ id: number }>('SELECT id FROM households WHERE closed_at IS NULL ORDER BY id')).map(({ id }) => id);

async function householdOf(db: Queries, path: string) {
  const number = NUMBERED.exec(path)?.[1];
  if (number) return Math.max(FIRST, Math.floor(Number(number) / NUMBERS));
  const code = path.split('/').map(readAddressed).find((text) => text !== null);
  if (!code) return undefined;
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

/** The first pages did not say which household they show, because there was only one. Some stay open for weeks. */
const isFirstPage = (c: Context) => c.req.header(PAGE_HEADER) !== undefined || c.req.header('upgrade')?.toLowerCase() === 'websocket';

export async function chooseHousehold(c: Context, db: Queries, own: Membership[], isPage: boolean): Promise<Membership | undefined> {
  const asked = c.req.header(HOUSEHOLD_HEADER) ?? (isPage ? undefined : c.req.query('household') ?? (isFirstPage(c) ? String(FIRST) : undefined));
  if (asked !== undefined) {
    const found = own.find(({ id }) => String(id) === asked);
    if (!found) {
      c.header('x-binventory-access', 'ended');
      throw fail(403, 'You are not a member of this space.');
    }
    return found;
  }
  const last = own.find(({ id }) => String(id) === getCookie(c, HOUSEHOLD_COOKIE)) ?? own.find(({ role }) => role === 'owner') ?? own[0];
  const picked = isPage ? c.req.query('household') : undefined;
  const selected = picked === undefined ? last : own.find(({ id }) => String(id) === picked);
  if (!selected) return undefined;
  const named = own.length > 1 ? await householdOf(db, c.req.path) : undefined;
  return own.find(({ id }) => id === named) ?? selected;
}

export const keepHousehold = (c: Context, id: number) =>
  setCookie(c, HOUSEHOLD_COOKIE, String(id), { ...COOKIE, maxAge: YEAR });
