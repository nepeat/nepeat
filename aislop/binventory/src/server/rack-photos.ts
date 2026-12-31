import { hash } from 'node:crypto';
import type { Context } from 'hono';
import { z } from 'zod';
import { isNamedBy, readAddressed } from '../shared/codes.js';
import { idInput } from '../shared/inputs.js';
import { destinationProblem } from '../shared/move.js';
import { canPlace, type RackCorrection, type RackInput } from '../shared/rack-photo.js';
import type { Proposal } from '../shared/suggestions.js';
import { BIN_COLORS, isShelf, isTier } from '../shared/types.js';
import { prepareAttachment } from './attachments.js';
import { changeOnce, fail, fingerprint, savedChange, type Actor } from './context.js';
import { attachFile, claimFile, discard, MAX_FILE_BYTES, stageFile } from './files.js';
import { requireAvailable } from './loan-items.js';
import { dropFiles, queueRemovals } from './pending-files.js';
import { hiddenByOverlap, type StoredLayout } from './rack-layout.js';
import type { FileStore, Queries } from './storage.js';
import { propose } from './suggestions.js';
import { findThings, getThing, moveTo, restoreMove } from './things.js';

const unit = z.number().min(0).max(1);
const point = z.tuple([unit, unit]);
const quad = z.tuple([point, point, point, point]);
const position = z.strictObject({
  id: idInput, level: idInput, box: quad, left: unit, width: unit.positive(), stack: unit.optional(),
});
const fits = ({ left, width }: { left: number; width: number }) => left + width <= 1.00001;
export const correction: z.ZodType<RackCorrection> = z.strictObject({
  photo: z.uuid(), revision: z.string().length(64), boxes: z.array(position.refine(fits)).max(250),
});
const rackInput: z.ZodType<RackInput> = z.strictObject({
  base: z.uuid().nullable(),
  anchors: z.array(z.strictObject({ id: idInput, label: quad })).max(100),
  bins: z.array(position.extend({
    label: quad.optional(), code: z.string().max(32).refine(readAddressed).optional(),
    later: z.boolean().optional(), color: z.enum(BIN_COLORS).optional(),
    labelIssue: z.enum(['code', 'design', 'illegible']).optional(),
    from: idInput.nullable(), lastSeenAt: z.int().nonnegative(),
  }).refine(fits)).max(250),
}).refine(({ bins, anchors }) => bins.length + anchors.length > 0);

async function readPhoto(c: Context) {
  const invalid = () => fail(400, 'Send one rack photo and its layout.');
  const form = await c.req.formData().catch(() => { throw invalid(); });
  const raw = form.get('input');
  const photo = form.get('photo');
  if ([...form.keys()].sort().join() !== 'input,photo' || typeof raw !== 'string' || raw.length > 256 * 1024 ||
      !(photo instanceof File) || !photo.type.startsWith('image/') || !photo.size) throw invalid();
  if (photo.size > MAX_FILE_BYTES) throw fail(413, 'Files can be at most 15 MB');
  try {
    const input = rackInput.parse(JSON.parse(raw));
    if (new Set(input.bins.map(({ id }) => id)).size !== input.bins.length) throw invalid();
    return { input, photo };
  } catch {
    throw invalid();
  }
}

const changed = () => fail(409, 'The rack or a bin changed. Check the latest places and try again.');
const latest = (db: Queries, rack: string) => db.first<{ photo_id: string; moves: string }>(
  `SELECT p.photo_id, p.moves FROM rack_photos p JOIN files f ON f.id = p.photo_id
   WHERE f.thing_id = ? ORDER BY p.id DESC LIMIT 1`, rack,
);

interface Move {
  id: string;
  movedAt: number;
}

async function place(actor: Actor<Queries>, rack: string, input: RackInput, photo: string) {
  const { db } = actor;
  const shelf = await getThing(db, rack);
  requireAvailable(shelf);
  if (!isShelf(shelf) || ((await latest(db, rack))?.photo_id ?? null) !== input.base) throw changed();
  const levels = new Map((await findThings(db, 't.parent_id = ?', [rack])).filter(isTier).map((level) => [level.id, level]));
  if (input.anchors.some(({ id }) => id !== rack && !levels.has(id))) throw changed();
  const ids = input.bins.map(({ id }) => id);
  const bins = ids.length ? await findThings(db, `t.id IN (${ids.map(() => '?').join(', ')})`, ids) : [];
  const moves: Move[] = [];
  const suggestions: Proposal[] = [];
  for (const { id, level, from, lastSeenAt, later, box, color, labelIssue, code, label } of input.bins) {
    const bin = bins.find((bin) => bin.id === id);
    const destination = levels.get(level);
    if (!bin || (!canPlace(bin) && !(bin.type === 'asset' && from === level)) ||
        !destination || bin.parent !== from || bin.lastSeenAt !== lastSeenAt) throw changed();
    requireAvailable(bin);
    const source = { thing: id, source: 'Rack photo', picture: { photo, box } };
    if (canPlace(bin) && label && code) {
      if (color && color !== bin.binColor) suggestions.push({ ...source, kind: 'bin', value: { binColor: color } });
      if (labelIssue && isNamedBy(code, bin) && (labelIssue !== 'code' || bin.oldCode === code)) {
        suggestions.push({ ...source, kind: 'label', value: labelIssue, picture: { photo, box: label },
          ...(labelIssue === 'illegible' && { reason: 'Read only on a second pass' }) });
      }
    }
    if (from === level) continue;
    const problem = destinationProblem(bin, destination);
    if (problem) throw fail(409, problem.text);
    if (later) {
      suggestions.push({ ...source, kind: 'place', value: level });
      continue;
    }
    const movedAt = await moveTo(actor, bin, level);
    moves.push({ id, movedAt });
  }
  return { moves, suggestions };
}

export async function saveRackPhoto(actor: Actor, store: FileStore, rack: string, c: Context) {
  if (!actor.requestId) throw fail(400, 'An Idempotency-Key is required.');
  const { db, now } = actor;
  const { input, photo } = await readPhoto(c);
  const operation = ['rack photo', rack, input, photo.type, hash('sha256', await photo.bytes())];
  const saved = await savedChange(actor, fingerprint(operation));
  if (saved) return JSON.parse(saved.result) as string;
  const file = await prepareAttachment({ size: photo.size, contentType: photo.type, body: photo.stream() });
  const id = await stageFile(db, store, file);
  let kept: string | undefined;
  try {
    kept = await changeOnce(actor, operation, async (current) => {
      const tx = current.db;
      const { moves, suggestions } = await place(current, rack, input, id);
      if (!await claimFile(tx, id)) throw changed();
      const attach = attachFile(rack, { kind: 'photo', name: 'Rack photo', contentType: photo.type }, now);
      if (!await attach(tx, id, file.size)) throw changed();
      const layout = { ...input, bins: input.bins.filter(bin => !bin.later || bin.level === bin.from) };
      await tx.run(
        `INSERT INTO rack_photos (photo_id, actor, through_event, layout, moves)
         VALUES (?, ?, (SELECT COALESCE(MAX(id), 0) FROM events), ?, ?)`,
        id, actor.userId, JSON.stringify(layout), JSON.stringify(moves),
      );
      await propose(current, suggestions);
      return id;
    });
    return kept;
  } finally {
    if (kept !== id) await discard(db, store, [{ id }]);
  }
}

export async function undoRackPhoto(actor: Actor, store: FileStore, rack: string, photo: string) {
  const removed = await changeOnce(actor, ['undo rack photo', rack, photo], async (current) => {
    const { db } = current;
    const last = await latest(db, rack);
    if (last?.photo_id !== photo) throw changed();
    for (const { id, movedAt } of (JSON.parse(last.moves) as Move[]).reverse()) await restoreMove(current, id, movedAt);
    await db.run('DELETE FROM files WHERE id = ?', photo);
    await queueRemovals(db, [{ id: photo }]);
    return { id: photo };
  });
  await dropFiles(actor.db, store, [removed]);
}

export function correctRack(actor: Actor, rack: string, input: RackCorrection) {
  return changeOnce(actor, ['adjust rack photo', rack, input], async ({ db }) => {
    const row = await db.first<{ layout: string }>(
      `SELECT p.layout FROM rack_photos p JOIN files f ON f.id = p.photo_id
       WHERE p.photo_id = ? AND f.thing_id = ?`, input.photo, rack,
    );
    if (!row || fingerprint(row.layout) !== input.revision) throw changed();
    const shelf = await getThing(db, rack);
    requireAvailable(shelf);
    if (!isShelf(shelf)) throw changed();
    const before = JSON.parse(row.layout) as StoredLayout;
    const hidden = await hiddenByOverlap(db, rack, input.photo, before);
    const ids = input.boxes.map(({ id }) => id);
    if (hidden.some(bin => ids.includes(bin.id))) throw changed();
    if (new Set(ids).size !== ids.length) throw fail(400, 'Give each bin only one outline.');
    const all = [...new Set([...ids, ...before.bins.map(bin => bin.id)])];
    const things = all.length ? await findThings(db, `t.id IN (${all.map(() => '?').join(', ')})`, all) : [];
    for (const bin of before.bins) {
      if (!ids.includes(bin.id) && !hidden.includes(bin) && things.find(t => t.id === bin.id)?.hidden) hidden.push(bin);
    }
    const last = await db.first<{ id: number }>('SELECT COALESCE(MAX(id), 0) AS id FROM events');
    const bins = input.boxes.map((box) => {
      const bin = things.find(({ id }) => id === box.id);
      const previous = before.bins.find(({ id }) => id === box.id);
      if (!bin || bin.parent !== box.level || bin.path.at(-2)?.id !== rack || !isTier(bin.path.at(-1)!) ||
          !(canPlace(bin) || (previous && bin.type === 'asset'))) throw changed();
      requireAvailable(bin);
      return { ...previous, ...box, from: bin.parent, lastSeenAt: bin.lastSeenAt, through: last!.id };
    });
    await db.run(
      'UPDATE rack_photos SET layout = ? WHERE photo_id = ?',
      JSON.stringify({ ...before, bins: [...bins, ...hidden] }), input.photo,
    );
  });
}
