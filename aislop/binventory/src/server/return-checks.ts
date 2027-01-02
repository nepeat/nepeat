import type { ReturnCheck, ReturnCheckInput, ReturnOrder, TestResult, TestUnit } from '../shared/return-checks.js';
import type { FileInfo } from '../shared/types.js';
import { changeOnce, fail, fingerprint, type Actor } from './context.js';
import { maySee } from './files.js';
import type { Queries } from './storage.js';
import { findThings } from './things.js';

const RECEIVED = `FROM orders o JOIN order_lines l ON l.order_id = o.id
  JOIN arrivals a ON a.line = l.id JOIN things t ON t.id = a.thing_id AND t.removed_at IS NULL
  LEFT JOIN return_checks c ON c.arrival = a.id`;

export async function returnAttention(db: Queries, day: string) {
  const open = await db.first<{ orders: number; first: string }>(
    `SELECT COUNT(DISTINCT o.id) AS orders, MIN(o.return_by) AS first ${RECEIVED}
     WHERE o.return_by >= ? AND (c.result IS NULL OR c.result <> 'passed')`, day,
  );
  return open?.orders ? { returns: open } : {};
}

type Row = Omit<ReturnOrder, 'checks'> & TestResult & {
  line: number;
  arrival: number;
  thing: string;
  quantity: number;
  type: string;
};

async function groups(db: Queries, where: string, value: string | number) {
  const rows = await db.all<Row>(
    `SELECT o.id, o.return_by AS "returnBy", o.seller, o.order_number AS "orderNumber",
            a.line, a.id AS arrival, a.thing_id AS thing, a.quantity, t.type,
            COALESCE(c.result, 'untested') AS result, c.note, u.name AS "by", c.checked_at AS "at"
     ${RECEIVED} LEFT JOIN users u ON u.id = c.actor
     WHERE o.return_by IS NOT NULL AND ${where} ORDER BY o.return_by, o.id, l.position, a.id`, value,
  );
  return [...Map.groupBy(rows, (row) => row.type === 'asset' ? `unit:${row.arrival}` : `line:${row.line}`).values()];
}

function resultOf(rows: Row[]): TestResult {
  const { result, note, by, at } = rows.find((row) => row.result === 'problem') ??
    rows.find((row) => row.result === 'untested') ?? rows[0]!;
  return { result, note, by, at };
}

const versionOf = (rows: Row[]) => fingerprint(rows.map(({ arrival, returnBy, result, note, at }) => [arrival, returnBy, result, note, at]));

export async function checksForThing(db: Queries, thing: string) {
  const lines = new Map<number, TestResult & { returnBy: string }>();
  const received = await groups(db, 'l.id IN (SELECT line FROM arrivals WHERE thing_id = ?)', thing);
  for (const rows of received) {
    if (rows.some((row) => row.thing === thing)) lines.set(rows[0]!.line, { ...resultOf(rows), returnBy: rows[0]!.returnBy });
  }
  return lines;
}

async function withPlaces(db: Queries, received: Row[][], evidence: boolean): Promise<ReturnOrder[]> {
  if (!received.length) return [];
  const ids = [...new Set(received.flat().map((row) => row.thing))];
  const things = await findThings(db, `t.id IN (${ids.map(() => '?').join(', ')})`, ids);
  const byId = new Map(things.map((thing) => [thing.id, thing]));
  const problems = evidence ? received.filter((rows) => resultOf(rows).result === 'problem').flat().map((row) => row.thing) : [];
  const files = problems.length ? await db.all<FileInfo & { thing: string }>(
    `SELECT id, thing_id AS thing, kind, name, content_type AS "contentType", size FROM files
     WHERE thing_id IN (${problems.map(() => '?').join(', ')}) ORDER BY created_at, id`, ...problems,
  ) : [];
  const orders = new Map<number, ReturnOrder>();
  for (const rows of received) {
    const { id, seller, orderNumber, returnBy, line, arrival } = rows[0]!;
    const units = new Map<string, TestUnit>();
    const result = resultOf(rows);
    for (const row of rows) {
      const thing = byId.get(row.thing);
      if (!thing || (thing.type !== 'asset' && thing.type !== 'consumable')) continue;
      const { id, name, code, type, serialNumber, serialUnknown, oneOffKind, path, state } = thing;
      const quantity = (units.get(id)?.quantity ?? 0) + row.quantity;
      units.set(id, {
        id, name, code, type, serialNumber, serialUnknown, oneOffKind, path, state, quantity,
        ...(thing.loan && { loan: thing.loan }),
        ...(result.result === 'problem' && evidence && { files: files.filter((file) => file.thing === id && maySee(file)) }),
      });
    }
    if (!units.size) continue;
    const order = orders.get(id) ?? { id, seller, orderNumber, returnBy, checks: [] as ReturnCheck[] };
    order.checks.push({ line, arrival, version: versionOf(rows), ...result, units: [...units.values()] });
    orders.set(id, order);
  }
  return [...orders.values()];
}

export async function orderChecks(db: Queries, order: number) {
  return (await withPlaces(db, await groups(db, 'o.id = ?', order), true))[0]?.checks ?? [];
}

export async function openReturns(db: Queries, day: string) {
  const received = await groups(db, 'o.return_by >= ?', day);
  return withPlaces(db, received.filter((rows) => resultOf(rows).result !== 'passed'), false);
}

export function setReturnCheck(actor: Actor, order: number, input: ReturnCheckInput) {
  return changeOnce(actor, ['return check', order, input], async ({ db, userId, now }) => {
    const received = await groups(db, 'o.id = ?', order);
    const rows = received.find(([first]) => first?.arrival === input.arrival);
    if (!rows || versionOf(rows) !== input.version) throw fail(409, 'This check changed. Reopen the order and try again.');
    await db.run(
      `INSERT INTO return_checks (arrival, result, note, actor, checked_at)
       SELECT id, ?, ?, ?, ? FROM arrivals WHERE id IN (${rows.map(() => '?').join(', ')})
       ON CONFLICT (arrival) DO UPDATE SET result = excluded.result, note = excluded.note,
         actor = excluded.actor, checked_at = excluded.checked_at`,
      input.result, input.result === 'problem' ? input.note : null, userId, now, ...rows.map((row) => row.arrival),
    );
  });
}
