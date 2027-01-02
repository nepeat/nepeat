import type { Activity } from '../shared/activity.js';
import { codeOf } from '../shared/codes.js';
import { pairingName } from '../shared/pairing.js';
import type { EventDetail, EventType, HistoryEvent, Reference, ThingType } from '../shared/types.js';
import type { Actor } from './context.js';
import type { Database, Queries } from './storage.js';

interface NewEvent {
  type: EventType;
  thing: string;
  from?: string | null;
  to?: string | null;
  detail?: EventDetail;
  restores?: number | 'previous';
}

export async function recordEvent({ db, userId, now, assistant, meal, changedThings }: Actor<Queries>, event: NewEvent): Promise<number> {
  changedThings?.add(event.thing);
  const restores = event.restores === 'previous'
    ? (await db.first<{ id: number }>('SELECT id FROM events WHERE thing_id = ? ORDER BY id DESC LIMIT 1', event.thing))?.id
    : event.restores;
  const saved = await db.first<{ id: number }>(
    'INSERT INTO events (at, actor, type, thing_id, from_id, to_id, detail, restores, assistant) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
    now,
    userId,
    event.type,
    event.thing,
    event.from ?? null,
    event.to ?? null,
    JSON.stringify(event.detail ?? {}),
    restores ?? null,
    assistant ?? null,
  );
  if (meal) {
    meal.listed = true;
    if (event.type !== 'queued' && event.type !== 'loan_undone' && event.restores === undefined) meal.bites.push(event.detail?.noteChange === 'added' ? 'note' : event.type);
  }
  return saved!.id;
}

/** SQL for what `fullName` says. A level that was taken off no longer knows its shelf. */
export const fullNameOf = (thing: string) =>
  `CASE WHEN ${thing}.tier > 0 OR ${thing}.slot IS NOT NULL OR ${thing}.drawer_owner = ${thing}.parent_id THEN
     COALESCE((SELECT s.name || ', ' FROM things s WHERE s.id = ${thing}.parent_id), '') ELSE '' END ||
   CASE WHEN ${thing}.drawer_owner = ${thing}.parent_id AND ${thing}.drawer_size = 'case' THEN
     'Case ' || ${thing}.drawer || CASE WHEN ${thing}.name = 'Case' THEN '' ELSE ': ' || ${thing}.name END
   WHEN ${thing}.drawer_owner = ${thing}.parent_id THEN ${thing}.drawer || ': ' || ${thing}.name ELSE ${thing}.name END`;

/** SQL for everything that a reference needs, with the start of its column names. */
export const referenceTo = (thing: string, start: string) =>
  `${thing}.id AS ${start}_id, ${thing}.type AS ${start}_type, ${thing}.tier AS ${start}_tier, ${fullNameOf(thing)} AS ${start}_name`;

/** Reads what `referenceTo` selected, or null where nothing was joined. */
export function readReference(row: object, start: string): Reference | null {
  const columns = row as Record<string, unknown>;
  const id = columns[`${start}_id`] as string | null;
  if (id === null) return null;
  const kind = { type: columns[`${start}_type`] as ThingType, tier: columns[`${start}_tier`] as number | null };
  return { id, code: codeOf({ id, ...kind }), name: columns[`${start}_name`] as string };
}

interface EventRow {
  id: number;
  at: number;
  actor_name: string;
  actor_id: number;
  type: EventType;
  detail: string;
}

export interface HistoryFilter {
  activity?: Activity;
  userId?: number;
  olderPage?: boolean;
  hideDisposals?: boolean;
  disposals?: boolean;
  thing?: string;
  before?: number;
  limit?: number;
}

const activityWhere: Record<Activity, string> = {
  all: '',
  others: 'AND e.actor <> ?3',
  mine: 'AND e.actor = ?3',
  added: "AND e.type = 'added'",
  moves: "AND e.type IN ('moved', 'stowed')",
  loans: "AND e.type IN ('lent', 'returned', 'loan_undone')",
  stock: "AND e.type IN ('picked', 'restocked')",
  counts: "AND e.type IN ('counted', 'found', 'missed')",
  disposal: "AND e.type IN ('discarded', 'restored', 'liquidated', 'removed')",
  edits: "AND e.type IN ('attribute', 'bin_color', 'edited', 'attached')",
};

export async function listHistory(
  db: Database,
  { thing, before = Number.MAX_SAFE_INTEGER, limit = 50, olderPage, hideDisposals, disposals, activity = 'all', userId }: HistoryFilter = {},
): Promise<{ rows: HistoryEvent[]; total: number }> {
  const rows = await db.all<EventRow & { total: number }>(
    `SELECT ${thing ? 'COUNT(*) OVER ()' : '0'} AS total, e.id, e.at, e.type, e.detail,
            u.name || COALESCE(' via ' || e.assistant, '') AS actor_name, e.actor AS actor_id,
            ${referenceTo('t', 'thing')}, ${referenceTo('f', 'from')}, ${referenceTo('d', 'to')}
     FROM events e
     JOIN users u ON u.id = e.actor
     JOIN things t ON t.id = e.thing_id
     LEFT JOIN things f ON f.id = e.from_id
     LEFT JOIN things d ON d.id = e.to_id
     WHERE e.id < ?1 ${thing ? 'AND (e.thing_id = ?3 OR e.from_id = ?3 OR e.to_id = ?3)' : activityWhere[activity]}
       ${thing ? '' : `AND (e.type NOT IN ('lent', 'returned', 'loan_undone') OR ${db.kind === 'postgres' ? 'e.detail::json' : 'e.detail'} ->> 'along' IS NULL)`}
       ${thing ? '' : `AND (e.type <> 'edited' OR ${db.kind === 'postgres' ? 'e.detail::json' : 'e.detail'} ->> 'viaType' IS NULL)`}
       ${olderPage ? "AND e.type <> 'attribute'" : ''}
       ${hideDisposals ? "AND e.type NOT IN ('discarded', 'restored')" : ''}
       ${disposals ? "AND e.type IN ('discarded', 'restored')" : ''}
     ORDER BY e.id DESC
     LIMIT ?2`,
    before,
    limit,
    ...(thing ? [thing] : activity === 'mine' || activity === 'others' ? [userId!] : []),
  );
  const events = rows.map((row) => ({
    id: row.id,
    at: row.at,
    actor: row.actor_name,
    actorId: row.actor_id,
    type: row.type,
    thing: readReference(row, 'thing')!,
    from: readReference(row, 'from'),
    to: readReference(row, 'to'),
    detail: JSON.parse(row.detail) as EventDetail,
  }));
  for (const { detail } of events) {
    const { attribute } = detail;
    delete detail.used;
    delete detail.was;
    delete detail.out;
    delete detail.previousNote;
    delete detail.hiddenFields;
    delete detail.tagBatch;
    if (attribute?.value && pairingName(attribute.name)) attribute.value = '';
  }
  return { rows: events, total: rows[0]?.total ?? 0 };
}
