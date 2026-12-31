import { formatMoney } from '../shared/money.js';
import type { FactoryLogin } from '../shared/inputs.js';
import type { Order } from '../shared/orders.js';
import { PAGE_SIZE } from '../shared/pages.js';
import type { ActivityEvent, Product, SubjectEvent } from '../shared/types.js';
import { matchesPairing } from './attributes.js';
import type { Actor } from './context.js';
import { historyMask } from './edit-history.js';
import { listHistory, type HistoryFilter } from './history.js';
import { FIRST, NUMBERS, requireHousehold } from './households.js';
import type { Database, Queries } from './storage.js';

type Subject = SubjectEvent['subject'];
type Detail = Pick<SubjectEvent, 'title' | 'deleted' | 'changes'> & { hiddenFields: string[] };
type Fields = Record<string, string>;
interface Secrets {
  codes: string[];
  login?: Partial<FactoryLogin> | null | undefined;
}

function orderFields(order: Order): Fields {
  const money = (amount: number | null) => amount === null ? '' : formatMoney(amount, order.currency!);
  const fields: Fields = {
    Seller: order.seller ?? '', 'Order number': order.orderNumber ?? '', Bought: order.purchaseDate ?? '',
    Paid: order.paymentDate ?? '', 'Return date': order.returnBy ?? '', 'Billing address': order.billingAddress ?? '',
    'Shipping address': order.shippingAddress ?? '', Currency: order.currency ?? '', Tax: money(order.taxMinor),
    Shipping: money(order.shippingMinor), Total: money(order.totalMinor),
  };
  for (const [i, fee] of order.fees.entries()) {
    fields[`Fee ${i + 1}`] = fee.name;
    fields[`Fee ${i + 1} amount`] = money(fee.amountMinor);
  }
  for (const [i, line] of order.lines.entries()) {
    const key = `Line ${i + 1}`;
    fields[key] = line.description;
    fields[`${key} quantity`] = String(line.quantity);
    fields[`${key} price`] = money(line.unitMinor);
    fields[`${key} total`] = money(line.lineMinor);
    fields[`${key} type`] = line.product ? `#${line.product.id}` : '';
  }
  return fields;
}

const typeFields = (type: Product): Fields => ({
  Vendor: type.vendor, Name: type.name, Model: type.model, 'Part numbers': type.partNumbers.join('\n'),
});

function positions(old: (number | string)[], next: (number | string)[]) {
  const taken = new Set<number>();
  const indices = old.map((key) => {
    const index = next.findIndex((value, i) => value === key && !taken.has(i));
    if (index >= 0) taken.add(index);
    return index;
  });
  return indices.map((index, i) => index < 0 && !taken.has(i) && i < next.length ? i : index);
}

export function orderHistory(actor: Actor<Queries>, before: Order, after?: Order) {
  const original = orderFields(before);
  if (!after) return record(actor, 'order', before.id, original);
  const next = orderFields(after);
  const lines = positions(before.lines.map((l) => l.id), after.lines.map((l) => l.id));
  const fees = positions(before.fees.map((f) => f.name), after.fees.map((f) => f.name));
  const align = (key: string) => key.replace(/^(Line|Fee) (\d+)/, (label, kind: string, number: string) => {
    const index = (kind === 'Line' ? lines : fees)[Number(number) - 1];
    return index === undefined || index < 0 ? `Removed ${label.toLowerCase()}` : `${kind} ${index + 1}`;
  });
  const was = Object.fromEntries(Object.entries(original).map(([key, value]) => [align(key), value]));
  for (const [key, indices] of [['Line order', lines], ['Fee order', fees]] as const) {
    const kept = indices.filter((i) => i >= 0).map((i) => i + 1);
    if (kept.some((value, i) => i > 0 && value < kept[i - 1]!)) {
      was[key] = kept.join(', ');
      next[key] = kept.toSorted((a, b) => a - b).join(', ');
    }
  }
  return record(actor, 'order', before.id, was, next, undefined, align);
}

export const typeHistory = (actor: Actor<Queries>, before: Product, after?: Product, extra?: Secrets) =>
  record(actor, 'type', before.id, typeFields(before), after && typeFields(after), extra);

async function protectedFields(db: Queries, subject: Subject, id: number): Promise<string[]> {
  const last = await db.first<{ detail: string }>(
    'SELECT detail FROM subject_events WHERE subject IN (?, ?) AND subject_id = ? ORDER BY id DESC LIMIT 1', subject, `${subject}-mask`, id,
  );
  return last ? (JSON.parse(last.detail) as Detail).hiddenFields : [];
}

async function write({ db, userId, now, assistant }: Actor<Queries>, subject: string, id: number, detail: Detail | Pick<Detail, 'hiddenFields'>) {
  const home = requireHousehold();
  await db.run(
    `INSERT INTO subject_events (id, after_event, at, actor, assistant, subject, subject_id, detail)
     VALUES ((SELECT COALESCE(MAX(id), ?) + 1 FROM subject_events), (SELECT COALESCE(MAX(id), 0) FROM events), ?, ?, ?, ?, ?, ?)`,
    home === FIRST ? 0 : home * NUMBERS, now, userId, assistant ?? null, subject, id, JSON.stringify(detail),
  );
}

function containsLogin(value: string, { username, password, hostname }: Partial<FactoryLogin>) {
  return !!(password && value.includes(password)) ||
    [username, hostname].some((part) => part && (value === part || value.split(/\s+/).includes(part) || (part.length >= 5 && value.includes(part))));
}

export async function protectSubjects(actor: Actor<Queries>, removed: string[], login?: FactoryLogin) {
  if (!removed.length && !login) return;
  const known = matchesPairing(removed);
  const fields = await actor.db.all<{ subject: Subject; id: number; field: string; value: string | null }>(
    `SELECT 'order' AS subject, id, 'Seller' AS field, seller AS value FROM orders
     UNION ALL SELECT 'order', id, 'Order number', order_number FROM orders
     UNION ALL SELECT 'order', order_id, 'Line ' || (position + 1), description FROM order_lines
     UNION ALL SELECT 'order', order_id, 'Fee ' || (position + 1), name FROM order_fees
     UNION ALL SELECT 'type', p.id, 'Vendor', v.name FROM products p JOIN vendors v ON v.id = p.vendor
     UNION ALL SELECT 'type', id, 'Name', name FROM products
     UNION ALL SELECT 'type', id, 'Model', model FROM products
     UNION ALL SELECT 'type', product, 'Part numbers', value FROM part_numbers ORDER BY 1, 2, 3`,
  );
  const matches = new Map<string, { subject: Subject; id: number; hidden: Set<string> }>();
  for (const { subject, id, field, value } of fields) {
    if (!value || !(known(value) || (login && containsLogin(value, login)))) continue;
    const key = `${subject}:${id}`;
    if (!matches.has(key)) matches.set(key, { subject, id, hidden: new Set() });
    matches.get(key)!.hidden.add(field);
  }
  for (const { subject, id, hidden } of matches.values()) {
    const previous = await protectedFields(actor.db, subject, id);
    if ([...hidden].some((field) => !previous.includes(field))) {
      await write(actor, `${subject}-mask`, id, { hiddenFields: [...new Set([...previous, ...hidden])] });
    }
  }
}

async function record(actor: Actor<Queries>, subject: Subject, id: number, was: Fields, current?: Fields, extra?: Secrets,
  align: (field: string) => string = (field) => field) {
  const next = current ?? was;
  const changed = [...new Set([...Object.keys(was), ...Object.keys(next)])].filter((key) => (was[key] ?? '') !== (next[key] ?? ''));
  if (current && !changed.length) return;
  const previous = (await protectedFields(actor.db, subject, id)).map(align);
  const logins: Partial<FactoryLogin>[] = await actor.db.all<FactoryLogin>(
    'SELECT username, password, hostname FROM factory_logins ORDER BY thing_id',
  );
  if (extra?.login) logins.push(extra.login);
  const privateText = await historyMask(actor.db, extra?.codes ?? [], []);
  const mask = (value: string, field: string) => privateText(value, field) || logins.some((login) => containsLogin(value, login));
  const protectedValues = previous.map((key) => was[key]).filter(Boolean);
  const freeText = /^(Seller|Order number|Vendor|Name|Model|Part numbers|(?:Removed )?(?:Line|Fee) \d+)$/i;
  const hidden = (field: string, value: string) => !!value && (field.endsWith(' address') || (freeText.test(field) && (
    previous.includes(field) || protectedValues.includes(value) || mask(value, field) ||
    (value.includes('\n') && value.split('\n').some((part) => mask(part, field)))
  )));
  const hiddenFields = Object.keys(next).filter((field) => hidden(field, next[field]!));
  const show = (fields: Fields, field: string) => hidden(field, fields[field] ?? '') ? 'Hidden' : fields[field] ?? '';
  const changes = changed.map((field) => ({ field, before: show(was, field), after: show(next, field) }));
  const labels = subject === 'order' ? ['Seller', 'Order number'] : ['Vendor', 'Name', 'Model'];
  const title = labels.filter((key) => !hiddenFields.includes(key)).map((key) => next[key]).filter(Boolean).join(' ') || `#${id}`;
  const detail: Detail = { title, deleted: !current, hiddenFields, ...(current && { changes }) };
  await write(actor, subject, id, detail);
  return { mask, privateName: labels.some((key) => hiddenFields.includes(key) || hidden(key, was[key]!)) };
}

interface Row {
  id: number;
  after_event: number;
  subject: Subject;
  subject_id: number;
  at: number;
  actor: string;
  title: string;
  deleted: string;
  detail?: string;
  present: number;
}

const select = `e.id, e.after_event, e.at, e.subject, e.subject_id,
  u.name || COALESCE(' via ' || e.assistant, '') AS actor,
  CASE WHEN o.id IS NOT NULL OR p.id IS NOT NULL THEN 1 ELSE 0 END AS present
  FROM subject_events e JOIN users u ON u.id = e.actor
  LEFT JOIN orders o ON e.subject = 'order' AND o.id = e.subject_id
  LEFT JOIN products p ON e.subject = 'type' AND p.id = e.subject_id`;

function entry(row: Row): SubjectEvent {
  const { title, deleted, changes } = row.detail ? JSON.parse(row.detail) as Detail :
    { title: row.title, deleted: row.deleted === 'true' || row.deleted === '1', changes: undefined };
  return { id: -row.id, at: row.at, actor: row.actor, subject: row.subject, subjectId: row.subject_id,
    title, deleted, exists: !!row.present, ...(changes && { changes }) };
}

export async function subjectHistory(db: Queries, subject: Subject, id: number, limit = PAGE_SIZE) {
  if (!Number.isSafeInteger(id) || id < 1) return { rows: [], total: 0 };
  const rows = await db.all<Row & { total: number }>(
    `SELECT COUNT(*) OVER () AS total, e.detail, ${select}
     WHERE e.subject = ? AND e.subject_id = ? AND (o.id IS NOT NULL OR p.id IS NOT NULL) ORDER BY e.id DESC LIMIT ?`,
    subject, id, limit / PAGE_SIZE * 20,
  );
  return { rows: rows.map(entry), total: rows[0]?.total ?? 0 };
}

export async function activityHistory(db: Database, filter: HistoryFilter, subjects: boolean): Promise<ActivityEvent[]> {
  const { activity = 'all', before = Number.MAX_SAFE_INTEGER, limit = 50 } = filter;
  if (!subjects || filter.disposals || !['all', 'mine', 'others', 'edits'].includes(activity)) return (await listHistory(db, filter)).rows;
  const anchor = before < 0 ? await db.first<{ after_event: number }>(
    "SELECT after_event FROM subject_events WHERE id = ? AND subject IN ('order', 'type')", -before,
  ) : undefined;
  if (before < 0 && !anchor) return [];
  const things = await listHistory(db, { ...filter, before: anchor ? anchor.after_event + 1 : before });
  const who = activity === 'mine' ? 'AND e.actor = ?' : activity === 'others' ? 'AND e.actor <> ?' : '';
  const detail = db.kind === 'postgres' ? 'e.detail::json' : 'e.detail';
  const edits = await db.all<Row>(
    `SELECT ${detail} ->> 'title' AS title, CAST(${detail} ->> 'deleted' AS TEXT) AS deleted, ${select}
     WHERE e.subject IN ('order', 'type') AND ${anchor ? 'e.id' : 'e.after_event'} < ? ${who} ORDER BY e.id DESC LIMIT ?`,
    anchor ? -before : before, ...(who ? [filter.userId!] : []), limit,
  );
  const items = [
    ...things.rows.map((event) => ({ position: event.id, event })),
    ...edits.map((row) => ({ position: row.after_event + 0.5, event: entry(row) })),
  ];
  return items.sort((a, b) => b.position - a.position).slice(0, limit).map(({ event }) => event);
}
