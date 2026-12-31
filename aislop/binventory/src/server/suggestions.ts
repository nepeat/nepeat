import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isFrame } from '../shared/drawers.js';
import { nameInput, thingPatch } from '../shared/inputs.js';
import { destinationProblem } from '../shared/move.js';
import type { Proposal, Suggestion, SuggestionChoice } from '../shared/suggestions.js';
import { isBin, isGone, isPlaceType, isUsedUp, type BinColor, type Thing } from '../shared/types.js';
import { changeOnce, fail, fingerprint, inTransaction, savedChange, type Actor } from './context.js';
import { visible } from './empty-bins.js';
import { fullNameOf, readReference, recordEvent, referenceTo } from './history.js';
import type { Queries } from './storage.js';
import { fulfilled, readChange } from './suggestion-state.js';
import { findThings, getThing, moveThing, restoreMove, updateThing, type ItemBeforeMove } from './things.js';
import { hasSome } from './used-up.js';

const changed = () => fail(409, 'These suggestions changed. Check them again.');
const binFields = thingPatch.pick({ binColor: true, binLook: true }).strict();

function proposedValue(proposal: Proposal, thing: Thing, things: Map<string, Thing>) {
  switch (proposal.kind) {
    case 'name': return { value: nameInput.parse(proposal.value) };
    case 'bin': {
      const value = binFields.parse(proposal.value);
      if (!isBin(thing)) return { why: 'Not a bin' };
      if (value.binLook !== undefined && (thing.split || thing.grid || isFrame(thing))) return { why: 'The bin needs one open space' };
      return { value: JSON.stringify(value) };
    }
    case 'label': return { value: proposal.value };
    case 'place': {
      const destination = things.get(proposal.value);
      if (!destination) return { why: 'Place not found' };
      const problem = destinationProblem(thing, destination);
      if (problem && !problem.alreadyThere) return { why: problem.text };
      if (isPlaceType(thing.type) && !isBin(thing)) return { why: 'Only items and bins can have place suggestions' };
      return { value: proposal.value };
    }
  }
}

const insert = (db: Queries, { thing, kind, source, reason, picture }: Proposal, value: string, at: number) =>
  db.first<{ id: string }>(
    `INSERT INTO suggestions (id, thing_id, kind, value, source, reason, photo_id, box, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
     WHERE NOT EXISTS (SELECT 1 FROM suggestions WHERE thing_id = ?2 AND kind = ?3
       AND (skipped_at IS NULL OR value = ?4 OR created_at > ?9))
       AND (CAST(?7 AS TEXT) IS NULL OR EXISTS (SELECT 1 FROM files WHERE id = ?7)) RETURNING id`,
    randomUUID(), thing, kind, value, source, reason ?? null, picture?.photo ?? null, picture ? JSON.stringify(picture.box) : null, at,
  );

type Outcome = { status: 'left' | 'already so' | 'skipped before' } | { status: 'not possible'; why: string };

export async function propose({ db, now, assistant }: Actor<Queries>, proposals: readonly Proposal[]): Promise<Outcome[]> {
  if (!proposals.length) return [];
  const ids = [...new Set(proposals.flatMap(p => p.kind === 'place' ? [p.thing, p.value] : [p.thing]))];
  const things = new Map((await findThings(db, `t.id IN (${ids.map(() => '?').join(', ')})`, ids)).map(t => [t.id, t]));
  async function leave(proposal: Proposal): Promise<Outcome> {
    const { thing, kind } = proposal;
    const current = things.get(thing);
    if (!current || isGone(current.state)) return { status: 'not possible', why: 'Thing not found' };
    if (current.hidden || (proposal.kind === 'place' && things.get(proposal.value)?.hidden)) return { status: 'not possible', why: 'Empty hidden bin' };
    const { value, why } = proposedValue(proposal, current, things);
    if (!value) return { status: 'not possible', why: why ?? 'Empty value' };
    if (current.loan || isUsedUp(current)) return { status: 'not possible', why: current.loan ? 'Lent out' : 'Used up' };
    if (fulfilled(kind === 'name' ? { kind, value } : proposal, current)) return { status: 'already so' };
    const prior = await db.first<{ created_at: number; value: string; skipped_at: number | null; visible: number }>(
      `SELECT p.created_at, p.value, p.skipped_at, CASE WHEN EXISTS (SELECT 1 ${open} AND s.id = p.id) THEN 1 ELSE 0 END AS visible
       FROM suggestions p WHERE p.thing_id = ? AND p.kind = ? AND (p.skipped_at IS NULL OR p.value = ?)
       ORDER BY p.skipped_at IS NULL LIMIT 1`, thing, kind, value,
    );
    if (prior && prior.skipped_at !== null) return { status: 'skipped before' };
    if (prior && ((assistant && prior.visible) || prior.created_at > now)) {
      return prior.value === value ? { status: 'left' } : { status: 'not possible', why: 'Another suggestion is open' };
    }
    if (prior) await db.run('DELETE FROM suggestions WHERE thing_id = ? AND kind = ? AND skipped_at IS NULL', thing, kind);
    return await insert(db, proposal, value, now) ? { status: 'left' } : { status: 'not possible', why: 'Stale suggestion' };
  }
  const results = [];
  for (const proposal of proposals) results.push(await leave(proposal));
  return results;
}

const open = `FROM suggestions s JOIN things t ON t.id = s.thing_id
  LEFT JOIN things d ON s.kind = 'place' AND d.id = s.value
  WHERE s.skipped_at IS NULL AND (s.box IS NULL OR s.photo_id IS NOT NULL)
    AND t.removed_at IS NULL AND t.state NOT IN ('sold', 'given_away', 'thrown_out') AND ${hasSome('t')}
    AND NOT EXISTS (SELECT 1 FROM loan_items l WHERE l.thing_id = t.id)
    AND ${visible('t')}
    AND (s.kind <> 'place' OR (d.id IS NOT NULL AND d.removed_at IS NULL AND t.parent_id IS DISTINCT FROM d.id AND ${visible('d')}))`;

export const suggestionCount = async (db: Queries) => (await db.first<{ n: number }>(`SELECT COUNT(*) AS n ${open}`))!.n;

export async function suggestionPage(db: Queries, offset: number, thing?: string) {
  const rows = await db.all<Pick<Row, 'id' | 'kind' | 'value' | 'source' | 'reason'>>(
    `SELECT s.id, s.kind, s.value, s.source, s.reason, ${referenceTo('t', 'current')}, ${referenceTo('d', 'place')}
     ${open} ${thing ? 'AND s.thing_id = ?' : ''} ORDER BY t.name, t.id, s.created_at, s.kind LIMIT 26 OFFSET ?`,
    ...(thing ? [thing, offset] : [offset]),
  );
  return { more: rows.length > 25, suggestions: rows.slice(0, 25).map(row => {
    const { code, name } = readReference(row, 'current')!;
    const { kind, value } = readChange(row);
    const place = readReference(row, 'place');
    return { id: row.id, code, name, kind, value: place?.code ?? value, to: place?.name, source: row.source, reason: row.reason ?? undefined };
  }) };
}

export async function skipSuggestion({ db, now }: Actor<Queries>, id: string) {
  const skipped = await db.first(
    `UPDATE suggestions SET skipped_at = ? WHERE id IN (SELECT s.id ${open} AND s.id = ?) RETURNING id`, now, id,
  );
  if (!skipped && !await db.first('SELECT 1 FROM suggestions WHERE id = ? AND skipped_at IS NOT NULL', id)) throw changed();
}

interface Row {
  id: string;
  thing_id: string;
  kind: string;
  value: string;
  source: string;
  reason: string | null;
  created_at: number;
  photo_id: string | null;
  box: string | null;
  bin_color: BinColor | null;
  bin_look: 'ammo' | null;
  last_seen_at: number;
  origin: string | null;
  destination: string | null;
}

export async function suggestions(db: Queries, where = 'TRUE', ids: string[] = []): Promise<Suggestion[]> {
  const rows = await db.all<Row>(
    `SELECT s.*, ${referenceTo('t', 'current')}, t.bin_color, t.bin_look, t.last_seen_at,
       (SELECT ${fullNameOf('p')} FROM things p WHERE p.id = t.parent_id) AS origin, ${fullNameOf('d')} AS destination
     ${open} AND ${where} ORDER BY t.name, t.id, s.created_at, s.kind`, ...ids,
  );
  return rows.map(row => ({
    ...readChange(row), id: row.id, thing: row.thing_id, at: row.created_at, source: row.source,
    current: { ...readReference(row, 'current')!, binColor: row.bin_color, binLook: row.bin_look },
    version: fingerprint(row),
    ...(row.reason && { reason: row.reason }),
    ...(row.photo_id && row.box && { picture: { photo: row.photo_id, box: JSON.parse(row.box) } }),
    ...(row.origin && { from: row.origin }), ...(row.destination && { to: row.destination }),
  }));
}

export const suggestionChoice = z.strictObject({
  action: z.enum(['apply', 'skip']),
  items: z.array(z.strictObject({ id: z.uuid(), version: z.string().length(64) })).min(1).max(250),
  undo: z.uuid().optional(),
}).refine(({ items }) => new Set(items.map(item => item.id)).size === items.length);

type ThingPatch = Pick<z.output<typeof thingPatch>, 'name' | 'binColor' | 'binLook'>;

interface Applied {
  thing: string;
  before: ThingPatch;
  after: ThingPatch;
  movedAt?: number;
  itemBeforeMove?: ItemBeforeMove;
  event: number;
}

async function edit(actor: Actor, thing: string, fields: ThingPatch) {
  if (!Object.keys(fields).length) return;
  await updateThing(actor, thing, fields);
  if (fields.name !== undefined || fields.binLook !== undefined) await recordEvent(actor, { type: 'edited', thing });
}

const latest = async (db: Queries, thing: string) =>
  (await db.first<{ id: number }>('SELECT id FROM events WHERE thing_id = ? ORDER BY id DESC LIMIT 1', thing))!.id;

async function apply(actor: Actor, selected: Suggestion[]) {
  const applied: Applied[] = [];
  for (const [thing, group] of Map.groupBy(selected, s => s.thing)) {
    const current = await getThing(actor.db, thing);
    const before: ThingPatch = {};
    const after: ThingPatch = {};
    let to: string | undefined;
    for (const suggestion of group) {
      switch (suggestion.kind) {
        case 'name':
          before.name = current.name;
          after.name = suggestion.value;
          break;
        case 'bin':
          if (suggestion.value.binColor !== undefined) before.binColor = current.binColor ?? null;
          if (suggestion.value.binLook !== undefined) before.binLook = current.binLook ?? null;
          Object.assign(after, suggestion.value);
          break;
        case 'place': to = suggestion.value; break;
        case 'label': throw fail(400, 'Open Print labels to print a label.');
      }
    }
    await edit(actor, thing, after);
    const moved = to && await moveThing(actor, thing, { to, from: current.parent, moveStationary: true });
    const { state, sighting, lastSeenAt } = current;
    applied.push({
      thing, before, after, event: await latest(actor.db, thing),
      ...(moved && { movedAt: moved.lastSeenAt }),
      ...(moved && !isPlaceType(current.type) && { itemBeforeMove: { state, sighting, lastSeenAt } }),
    });
  }
  return applied;
}

async function undoApplied(actor: Actor, applied: Applied[]) {
  for (const { thing, before, after, movedAt, itemBeforeMove, event } of applied.reverse()) {
    const current = await getThing(actor.db, thing);
    if (event !== await latest(actor.db, thing) ||
        (after.name !== undefined && current.name !== after.name) ||
        (after.binColor !== undefined && (current.binColor ?? null) !== after.binColor) ||
        (after.binLook !== undefined && (current.binLook ?? null) !== after.binLook)) throw changed();
    if (movedAt) await restoreMove(actor, thing, movedAt, itemBeforeMove);
    await edit(actor, thing, before);
  }
}

export async function chooseSuggestions(actor: Actor, { action, items, undo }: SuggestionChoice) {
  if (!actor.requestId) throw fail(400, 'An Idempotency-Key is required.');
  const operation = ['suggestions', action, items];
  await changeOnce(actor, undo ? [...operation, undo] : operation, async current => {
    const { db, now } = current;
    const nested = { ...current, db: inTransaction(actor.db, db), requestId: undefined };
    const ids = items.map(item => item.id);
    const where = `s.id IN (${ids.map(() => '?').join(', ')})`;
    if (undo) {
      const saved = await savedChange({ ...current, requestId: undo }, fingerprint(operation));
      if (!saved) throw changed();
      if (action === 'apply') {
        const { applied, proposals } = JSON.parse(saved.result) as { applied: Applied[]; proposals: Suggestion[] };
        await undoApplied(nested, applied);
        for (const row of proposals) await insert(db, row, row.kind === 'bin' ? JSON.stringify(row.value) : row.value, row.at);
      } else {
        for (const id of ids) {
          const row = await db.first<{ thing_id: string }>(
            `UPDATE suggestions SET skipped_at = NULL, id = ? WHERE id = ? AND skipped_at IS NOT NULL
             AND (box IS NULL OR photo_id IS NOT NULL) AND NOT EXISTS (
               SELECT 1 FROM suggestions newer WHERE newer.thing_id = suggestions.thing_id AND newer.kind = suggestions.kind
                 AND (newer.skipped_at IS NULL OR newer.created_at > suggestions.created_at)) RETURNING thing_id`, randomUUID(), id,
          );
          if (!row) throw changed();
          current.changedThings?.add(row.thing_id);
        }
      }
      return {};
    }
    const selected = await suggestions(db, where, ids);
    if (items.some(item => !selected.some(s => s.id === item.id && s.version === item.version))) throw changed();
    if (action === 'apply') return { applied: await apply(nested, selected), proposals: selected };
    await db.run(`UPDATE suggestions AS s SET skipped_at = ? WHERE ${where}`, now, ...ids);
    return {};
  });
}
