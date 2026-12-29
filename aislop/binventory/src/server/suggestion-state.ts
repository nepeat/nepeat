import type { ProposedChange } from '../shared/suggestions.js';
import type { Queries } from './storage.js';
import { hasSome } from './used-up.js';

export const readChange = ({ kind, value }: { kind: string; value: string }) =>
  ({ kind, value: kind === 'bin' ? JSON.parse(value) : value }) as ProposedChange;

interface State {
  name: string;
  parent: string | null;
  binColor?: string | null;
  binLook?: string | null;
}

export function fulfilled(proposal: ProposedChange, current: State) {
  switch (proposal.kind) {
    case 'name': return proposal.value === current.name;
    case 'place': return proposal.value === current.parent;
    case 'label': return false;
    case 'bin': {
      const { binColor, binLook } = proposal.value;
      return (binColor === undefined || binColor === (current.binColor ?? null)) &&
        (binLook === undefined || binLook === (current.binLook ?? null));
    }
  }
}

export async function retireSuggestions(db: Queries, changed: Set<string>) {
  if (!changed.size) return;
  const rows = await db.all<State & { id: string; kind: string; value: string; gone: number }>(
    `SELECT s.id, s.kind, s.value, t.name, t.parent_id AS parent, t.bin_color AS "binColor", t.bin_look AS "binLook",
       CASE WHEN t.removed_at IS NOT NULL OR t.state IN ('sold', 'given_away', 'thrown_out') OR NOT ${hasSome('t')} THEN 1 ELSE 0 END AS gone
     FROM suggestions s JOIN things t ON t.id = s.thing_id
     WHERE s.skipped_at IS NULL AND s.thing_id IN (${[...changed].map(() => '?').join(', ')}) ORDER BY s.id`, ...changed,
  );
  const done = rows.filter(row => row.gone || fulfilled(readChange(row), row));
  if (done.length) await db.run(`DELETE FROM suggestions WHERE id IN (${done.map(() => '?').join(', ')})`, ...done.map(row => row.id));
}

export const labelPrinted = (db: Queries, job: number) => db.first(
  `DELETE FROM suggestions WHERE kind = 'label' AND skipped_at IS NULL AND EXISTS (
     SELECT 1 FROM print_jobs j WHERE j.id = ? AND j.state = 'printed' AND j.thing_id = suggestions.thing_id
       AND j.created_at >= suggestions.created_at) RETURNING id`, job,
);
