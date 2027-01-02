import { AsyncLocalStorage } from 'node:async_hooks';
import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { PAGE_HEADER } from '../shared/changes.js';
import { readAddressed, readOldCode, shortIdOf } from '../shared/codes.js';
import { WRITERS_ONLY, type Membership, type Role } from '../shared/households.js';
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
/** What a request needs. An owner can do what a writer can. */
export type Right = Role;
interface Acting {
  household: number;
  person: number;
  role: Role;
  needs: Right;
  limited: boolean;
}
const acting = new AsyncLocalStorage<Acting>();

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
export const asMember = <T>(household: number, person: number, role: Role, work: () => T, limited = false): T =>
  acting.run({ household, person, role, needs: 'member', limited }, () => inHousehold(household, work));

/** Whether the person came in through the household's own provider, whose admin could be anybody there. */
export const isLimited = () => acting.getStore()?.limited === true;

/** Whether whoever asks may change more than places and numbers here. What runs by itself may. */
export function mayWrite() {
  const by = acting.getStore();
  return !by || (by.role !== 'member' && by.household === currentHousehold());
}

/** Also for what is saved later in this request, when it may no longer be so. */
export function needRight(right: Exclude<Right, 'owner'>) {
  if (right === 'member') return;
  if (!mayWrite()) throw fail(403, WRITERS_ONLY);
  const by = acting.getStore();
  if (by) by.needs = right;
}

export const requireWriter = () => needRight('writer');

/** A member takes back only what they did themselves. */
export function requireOwn(person: number | undefined) {
  if (!mayWrite() && person !== acting.getStore()!.person) throw fail(403, 'Only writers can undo what somebody else did.');
}

interface RoleColumns {
  role: 'owner' | 'member';
  is_restricted: number | null;
}
const roleOf = ({ role, is_restricted: restricted }: RoleColumns): Role => role === 'owner' ? role : restricted ? 'member' : 'writer';

export async function roleIn(db: Queries, household: number, person: number): Promise<Role | undefined> {
  const row = await db.first<RoleColumns>(
    `SELECT m.role, m.is_restricted FROM members m JOIN households h ON h.id = m.household_id AND h.closed_at IS NULL
     WHERE m.household_id = ? AND m.user_id = ?`, household, person,
  );
  return row && roleOf(row);
}

/**
 * A request can start before somebody leaves or may do less, or before the household is paused or closed, and arrive
 * in full afterwards.
 */
export async function requireMember(db: Queries) {
  const [home, by] = [currentHousehold(), acting.getStore()];
  if (!home || !by) return;
  const role = await roleIn(db, home, by.person);
  if (!role) throw fail(403, 'You are not a member of this space.');
  if (home !== by.household) return;
  by.role = role === 'owner' && by.limited ? 'writer' : role;
  needRight(by.needs === 'member' ? 'member' : 'writer');
}

/** The only way to make somebody a member without an invite. False for somebody who is one, who stays as they are. */
export const addMember = async (db: Queries, household: number, userId: number, { writer }: { writer: boolean }, now = Date.now()) =>
  Boolean(await db.first(
    `INSERT INTO members (household_id, user_id, role, joined_at, is_restricted) VALUES (?, ?, 'member', ?, ?)
     ON CONFLICT (household_id, user_id) DO NOTHING RETURNING user_id`, household, userId, now, writer ? null : 1,
  ));

/** An owner stays one. False for somebody who is not here, or an owner. */
export const setWriter = async (db: Queries, household: number, userId: number, writer: boolean) =>
  Boolean(await db.first(
    "UPDATE members SET is_restricted = ? WHERE household_id = ? AND user_id = ? AND role <> 'owner' RETURNING user_id",
    writer ? null : 1, household, userId,
  ));

/** A session through a household's own provider sees only that one, and never as its owner. What an owner does there could outlast the provider. */
export const membershipsOf = async (db: Queries, { userId, only }: Pick<ActiveSession, 'userId' | 'only'>): Promise<Membership[]> => {
  const rows = await db.all<Omit<Membership, 'role'> & RoleColumns>(
    `SELECT h.id, h.name, m.role, m.is_restricted FROM members m JOIN households h ON h.id = m.household_id
     WHERE m.user_id = ? AND h.closed_at IS NULL ORDER BY m.joined_at, h.id`,
    userId,
  );
  const homes = rows.map(({ id, name, ...row }): Membership => ({ id, name, role: roleOf(row) }));
  return only === null ? homes
    : homes.filter(({ id }) => id === only).map((home) => home.role === 'owner' ? { ...home, role: 'writer' } : home);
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
