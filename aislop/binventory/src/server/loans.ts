import { HTTPException } from 'hono/http-exception';
import { canLend, type Borrower, type Loan, type LoanReturn, type LoanTerms } from '../shared/loans.js';
import { lotKey } from '../shared/lots.js';
import { destinationProblem, holderProblem } from '../shared/move.js';
import { tagged } from '../shared/names.js';
import type { State, Thing } from '../shared/types.js';
import { fail, fingerprint, type Actor } from './context.js';
import { recordEvent } from './history.js';
import { requireHousehold, requireOwn } from './households.js';
import { requireAvailable } from './loan-items.js';
import type { Queries } from './storage.js';
import { findThings, getThing, placeDrawer } from './things.js';
import { hasSome } from './used-up.js';

type Writer = Actor<Queries>;

export const listLoans = (db: Queries) => findThings(db, 'lending.thing_id = t.id', [], 'lending.id DESC');

export async function loanCount(db: Queries) {
  const row = await db.first<{ count: number }>('SELECT COUNT(DISTINCT loan_event) AS count FROM loan_items');
  return row!.count;
}

export async function borrowers(db: Queries) {
  const rows = await db.all<{ detail: string }>("SELECT detail FROM events WHERE type = 'lent' ORDER BY id DESC");
  return [...new Set(rows.map(({ detail }) => (JSON.parse(detail) as { loan: LoanTerms }).loan.borrower))];
}

/** The name of a member comes from here, whatever the request calls them. */
export async function borrowerOf(db: Queries, { borrower, member }: Borrower) {
  if (member === undefined) return borrower;
  const person = await db.first<{ name: string }>(
    'SELECT u.name FROM members m JOIN users u ON u.id = m.user_id WHERE m.household_id = ? AND m.user_id = ?', requireHousehold(), member,
  );
  if (!person) throw fail(409, `${borrower} is no longer in this space. Choose again who gets it.`);
  return person.name;
}

async function inside(db: Queries, thing: Thing) {
  if (!thing.holdsThings) return [];
  return findThings(db, `t.id IN (
    WITH RECURSIVE packed(id) AS (
      SELECT c.id FROM things c WHERE c.parent_id = ? AND ${hasSome('c')}
      UNION SELECT c.id FROM things c JOIN packed p ON c.parent_id = p.id WHERE ${hasSome('c')}
    ) SELECT id FROM packed
  )`, [thing.id], 't.id');
}

function versionOf(items: Thing[]) {
  return fingerprint(items.map(({ id, name, type, parent, state, lastSeenAt, sighting, quantity, lots, loan }) =>
    [id, name, type, parent, state, lastSeenAt, sighting, quantity, lots, loan?.id]));
}

export async function lendingDetails(db: Queries, thing: Thing) {
  return canLend(thing) ? { lendVersion: versionOf([thing, ...await inside(db, thing)]) } : {};
}

async function changeStock(db: Queries, thing: Thing, terms: LoanTerms, by: number) {
  if (thing.quantity === null || thing.quantity + by < 0) throw fail(409, 'There are not that many left to lend.');
  const { lot } = terms;
  if (thing.lots) {
    const found = lot && thing.lots.find((item) => lotKey(item) === lotKey(lot));
    if (!lot || !found || found.quantity + by < 0 || (by < 0 && found.quantity !== lot.quantity)) {
      throw fail(409, 'Check the lot and how many are left before lending.');
    }
    found.quantity += by;
  } else if (lot) throw fail(409, 'This item does not have lots.');
  await db.run('UPDATE things SET quantity = ?, stock_lots = ? WHERE id = ?',
    thing.quantity + by, thing.lots ? JSON.stringify(thing.lots) : null, thing.id);
}

/** The thing and everything inside it, if all of it can go. */
export async function lendable(db: Queries, thing: Thing, version?: string) {
  requireAvailable(thing);
  if (!canLend(thing)) throw fail(409, `${tagged(thing)} is not available to lend.`);
  const items = [thing, ...await inside(db, thing)];
  if (version !== undefined && version !== versionOf(items)) throw fail(409, 'This changed. Check it and what goes along before lending.');
  for (const item of items.slice(1)) {
    requireAvailable(item);
    if (item.state !== 'stored' || item.sighting !== 'seen') {
      throw fail(409, `Check ${tagged(item)} inside before lending. Only stored things can go along.`);
    }
  }
  return items;
}

export async function lend(actor: Writer, thing: Thing, input: LoanTerms, version?: string) {
  const { db, now } = actor;
  const terms = { ...input, borrower: await borrowerOf(db, input) };
  const items = await lendable(db, thing, version);
  const { quantity } = terms;
  if (thing.type === 'consumable') {
    if (!quantity) throw fail(409, 'Choose how many to lend.');
    await changeStock(db, thing, terms, -quantity);
  } else if (quantity !== undefined || terms.lot) throw fail(409, 'Only a consumable has a quantity to lend.');

  const id = await recordEvent(actor, {
    type: 'lent', thing: thing.id, from: thing.parent, detail: { loan: terms, ...(thing.drawer && { fromDrawer: thing.drawer }) },
  });
  for (const item of items) {
    await db.run(`INSERT INTO loan_items (thing_id, loan_event, remaining, prior_state, prior_misses, prior_seen_at)
      SELECT id, ?, ?, state, misses, last_seen_at FROM things WHERE id = ?`, id, quantity ?? null, item.id);
    if (item !== thing) await recordEvent(actor, { type: 'lent', thing: item.id, detail: { loan: terms, along: true } });
  }
  const leftHere = quantity !== undefined && thing.quantity !== null && quantity < thing.quantity;
  await db.run("UPDATE things SET parent_id = ?, drawer = NULL, drawer_owner = NULL, state = 'stored', misses = 0, last_seen_at = ? WHERE id = ?",
    leftHere ? thing.parent : null, Math.max(now, thing.lastSeenAt + 1), thing.id);
  return { id };
}

function openLoan(thing: Thing, id: number) {
  const { loan } = thing;
  if (!loan || loan.id !== id) throw fail(409, 'This loan has changed. Open the item again.');
  if (loan.root.id !== thing.id) throw fail(409, `Return ${tagged(loan.root)} with everything inside.`);
  return loan;
}

async function checkPlace(db: Queries, thing: Thing, to: string | null) {
  if (!to) return;
  const destination = await getThing(db, to);
  // With all of it lent there are none here, and that must not count as used up.
  const available = { ...thing, quantity: null };
  delete available.loan;
  const problem = destinationProblem(available, destination);
  if (problem && !problem.alreadyThere) throw fail(409, problem.text);
}

async function close(actor: Writer, loan: Loan, undo: boolean, to: string | null) {
  const { db, now } = actor;
  const items = await db.all<{ thing_id: string; prior_state: State; prior_misses: number; prior_seen_at: number }>(
    'DELETE FROM loan_items WHERE loan_event = ? RETURNING thing_id, prior_state, prior_misses, prior_seen_at', loan.id);
  for (const item of items) {
    const root = item.thing_id === loan.root.id;
    if (undo) {
      await db.run(`UPDATE things SET state = ?, misses = ?, last_seen_at = ? WHERE id = ?`,
        item.prior_state, item.prior_misses, item.prior_seen_at, item.thing_id);
    } else {
      await db.run('UPDATE things SET last_seen_at = CASE WHEN last_seen_at >= ?1 THEN last_seen_at + 1 ELSE ?1 END WHERE id = ?2',
        now, item.thing_id);
    }
    if (root) await db.run('UPDATE things SET parent_id = ? WHERE id = ?', to, item.thing_id);
    if (!root || undo) {
      await recordEvent(actor, {
        type: undo ? 'loan_undone' : 'returned', thing: item.thing_id, ...(root && { to }),
        detail: { loan: { borrower: loan.borrower }, ...(!root && { along: true }) },
      });
    }
  }
}

async function loanOrigin(db: Queries, id: number) {
  const event = await db.first<{ actor: number; from_id: string | null; detail: string }>('SELECT actor, from_id, detail FROM events WHERE id = ?', id);
  const { fromDrawer } = JSON.parse(event!.detail) as { fromDrawer?: string };
  return { by: event!.actor, home: event!.from_id, fromDrawer };
}

export async function undoLoan(actor: Writer, thing: Thing, id: number) {
  const loan = openLoan(thing, id);
  if (loan.remaining !== loan.quantity) throw fail(409, 'Part of this loan is already back.');
  const { by, home: to, fromDrawer } = await loanOrigin(actor.db, id);
  requireOwn(by);
  await checkPlace(actor.db, thing, to);
  if (loan.quantity) await changeStock(actor.db, thing, loan, loan.quantity);
  await close(actor, loan, true, to);
  if (fromDrawer && to) await placeDrawer(actor.db, thing, to, fromDrawer);
}

async function returnDrawer(db: Queries, thing: Thing, id: number, to: string | null) {
  if (!thing.drawerSize) return {};
  const { home, fromDrawer } = await loanOrigin(db, id);
  if (!fromDrawer) return {};
  if (to && to === home) {
    try {
      await placeDrawer(db, thing, to, fromDrawer);
      return { toDrawer: fromDrawer };
    } catch (error) {
      if (!(error instanceof HTTPException && error.status === 409)) throw error;
    }
  }
  return { fromDrawer };
}

export async function returnLoan(actor: Writer, thing: Thing, input: LoanReturn) {
  const { db, now } = actor;
  const loan = openLoan(thing, input.loan);
  const { quantity, keepRest } = input;
  let to = input.to;
  let rest = 0;
  if (loan.remaining !== undefined) {
    if (loan.remaining !== input.remaining || quantity === undefined || quantity > loan.remaining || (keepRest && !quantity)) {
      throw fail(409, `Check how many came back. ${loan.borrower} has ${loan.remaining}.`);
    }
    rest = loan.remaining - quantity;
    if (!quantity) {
      to = thing.parent;
      if (!to && loan.home && !holderProblem(await getThing(db, loan.home.id))) to = loan.home.id;
    } else await changeStock(db, thing, loan, quantity);
  } else if (quantity !== undefined || keepRest || input.remaining !== undefined) {
    throw fail(409, 'Return the whole thing together.');
  }
  if (!to && loan.home && thing.type !== 'bin' && quantity !== 0) throw fail(409, 'Choose where to put it back.');
  await checkPlace(db, thing, to);
  if (rest && keepRest) {
    await db.run('UPDATE loan_items SET remaining = ? WHERE loan_event = ?', rest, loan.id);
    await db.run('UPDATE things SET parent_id = ?, last_seen_at = ? WHERE id = ?', to, Math.max(now, thing.lastSeenAt + 1), thing.id);
  } else {
    await close(actor, loan, false, to);
  }
  await recordEvent(actor, {
    type: 'returned', thing: thing.id, ...(thing.parent !== to && { from: thing.parent }), to, detail: {
      loan: { borrower: loan.borrower },
      ...await returnDrawer(db, thing, loan.id, to),
      ...(quantity !== undefined && { add: quantity, remaining: keepRest ? rest : 0, writtenOff: keepRest ? 0 : rest }),
    },
  });
}
