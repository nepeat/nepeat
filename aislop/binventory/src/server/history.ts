import type { EventDetail, EventType, HistoryEvent } from '../shared/types.js';
import type { Actor } from './context.js';
import type { Queries } from './storage.js';

interface NewEvent {
  type: EventType;
  thing: string;
  from?: string | null;
  to?: string | null;
  detail?: EventDetail;
}

export async function recordEvent({ db, userId, now }: Actor<Queries>, event: NewEvent): Promise<void> {
  await db.run(
    'INSERT INTO events (at, actor, type, thing, from_place, to_place, detail) VALUES (?, ?, ?, ?, ?, ?, ?)',
    now,
    userId,
    event.type,
    event.thing,
    event.from ?? null,
    event.to ?? null,
    JSON.stringify(event.detail ?? {}),
  );
}

/** SQL for what `fullName` says. A level that was taken off no longer knows its shelf. */
export const fullNameOf = (thing: string) =>
  `CASE WHEN ${thing}.tier > 0 THEN COALESCE((SELECT s.name || ', ' FROM things s WHERE s.code = ${thing}.parent), '') ELSE '' END || ${thing}.name`;

interface EventRow {
  id: number;
  at: number;
  actor_name: string;
  type: EventType;
  thing: string;
  thing_name: string;
  from_place: string | null;
  from_name: string | null;
  to_place: string | null;
  to_name: string | null;
  detail: string;
}

export interface HistoryFilter {
  thing?: string;
  before?: number;
  limit?: number;
}

const reference = (code: string | null, name: string | null) => (code === null ? null : { code, name: name ?? '' });

export async function listHistory(
  db: Queries,
  { thing, before = Number.MAX_SAFE_INTEGER, limit = 50 }: HistoryFilter = {},
): Promise<HistoryEvent[]> {
  const rows = await db.all<EventRow>(
    `SELECT e.*, u.name AS actor_name, ${fullNameOf('t')} AS thing_name, ${fullNameOf('f')} AS from_name, ${fullNameOf('d')} AS to_name
     FROM events e
     JOIN users u ON u.id = e.actor
     JOIN things t ON t.code = e.thing
     LEFT JOIN things f ON f.code = e.from_place
     LEFT JOIN things d ON d.code = e.to_place
     WHERE e.id < ?1 ${thing ? 'AND (e.thing = ?3 OR e.from_place = ?3 OR e.to_place = ?3)' : ''}
     ORDER BY e.id DESC
     LIMIT ?2`,
    before,
    limit,
    ...(thing ? [thing] : []),
  );
  return rows.map((row) => ({
    id: row.id,
    at: row.at,
    actor: row.actor_name,
    type: row.type,
    thing: { code: row.thing, name: row.thing_name },
    from: reference(row.from_place, row.from_name),
    to: reference(row.to_place, row.to_name),
    detail: JSON.parse(row.detail) as EventDetail,
  }));
}
