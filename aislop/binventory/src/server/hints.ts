import { hash } from 'node:crypto';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { HINT_LENGTH, type Hint, type HintInput, type HintMatch } from '../shared/hints.js';
import { SEARCH_LIMIT } from '../shared/match.js';
import type { Page } from '../shared/pages.js';
import { isPlaceType, type ThingType } from '../shared/types.js';
import { feedLater } from './cat.js';
import { visible } from './empty-bins.js';
import { fail, fingerprint, type Actor } from './context.js';
import { storeFile } from './files.js';
import { dropFiles, queueRemovals } from './pending-files.js';
import type { Database, FileStore, Queries } from './storage.js';
import { findThings } from './things.js';

interface HintRow {
  thing_id: string;
  revision: string;
  note: string;
  empty: number;
  at: number;
  actor: number;
  photo_id: string | null;
  content_type: string | null;
  size: number | null;
  photo_at: number | null;
  photo_actor: number | null;
}

type Visible = HintRow & { author: string; photographer: string | null; changed: number | boolean };

async function hints(db: Database, where: string, values: string[], limit = SEARCH_LIMIT) {
  const rows = await db.all<Visible & { total: number }>(
    `SELECT h.*, COUNT(*) OVER () AS total, u.name AS author, p.name AS photographer, EXISTS (
       WITH RECURSIVE inside(id) AS (
         SELECT h.thing_id
         UNION
         SELECT c.id FROM things c JOIN inside i ON c.parent_id = i.id WHERE c.type <> 'consumable'
       )
       SELECT 1 FROM inside i JOIN events e ON e.from_id = i.id OR e.to_id = i.id
       JOIN things item ON item.id = e.thing_id
       WHERE e.at > COALESCE(h.photo_at, h.at) AND e.thing_id <> h.thing_id
         AND item.slot IS NULL AND (item.tier IS NULL OR item.tier = 0)
         AND (e.type IN ('added','moved','found','stowed','picked','restocked','removed','discarded','restored','lent','returned','loan_undone')
              OR (e.type = 'liquidated' AND ${db.kind === 'postgres' ? 'e.detail::json' : 'e.detail'} ->> 'state'
                  IN ('sold','given_away','thrown_out')))
     ) AS changed
     FROM place_hints h JOIN things t ON t.id = h.thing_id
     JOIN users u ON u.id = h.actor LEFT JOIN users p ON p.id = h.photo_actor
     WHERE t.removed_at IS NULL AND ${where} ORDER BY h.at DESC, h.thing_id LIMIT ?`,
    ...values, limit,
  );
  const matches = new Map<string, Hint>(rows.map((row) => [row.thing_id, {
    revision: row.revision, note: row.note, empty: Boolean(row.empty), changed: Boolean(row.changed),
    at: row.at, actor: row.author,
    photo: row.photo_id ? {
      id: row.photo_id, kind: 'photo', name: 'photo', contentType: row.content_type!, size: row.size!,
      at: row.photo_at!, actor: row.photographer!,
    } : null,
  }]));
  return { matches, total: rows[0]?.total ?? 0 };
}

export const getHint = async (db: Database, id: string) => (await hints(db, 'h.thing_id = ?', [id])).matches.get(id) ?? null;

export async function searchHints(db: Database, query: string, limit?: number): Promise<Page<HintMatch>> {
  const text = query.trim().toLowerCase();
  if (!text) return { rows: [], total: 0 };
  const words = text.split(/\s+/, 10);
  const { matches, total } = await hints(db, [visible('t'), ...words.map(() => 'strpos(lower(h.note), ?) > 0')].join(' AND '), words, limit);
  if (!matches.size) return { rows: [], total: 0 };
  const ids = [...matches.keys()];
  const things = await findThings(db, `t.id IN (${ids.map(() => '?').join(', ')})`, ids);
  return { rows: things.map((thing) => ({ thing, hint: matches.get(thing.id)! })), total: total - ids.length + things.length };
}

const hintInput: z.ZodType<HintInput> = z.strictObject({
  note: z.string().max(HINT_LENGTH).regex(/^[^\0]*$/).trim(),
  empty: z.boolean(),
  at: z.number().int().positive(),
  base: z.uuid().nullable(),
  keepPhoto: z.boolean(),
  remove: z.boolean(),
});

async function readHint(c: Context) {
  const invalid = () => fail(400, 'Send one hint and at most one photo.');
  if (c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'multipart/form-data') throw invalid();
  const form = await c.req.formData().catch(() => { throw invalid(); });
  const [raw, ...extra] = form.getAll('input');
  const [photo, ...more] = form.getAll('photo');
  if (typeof raw !== 'string' || raw.length > 64 * 1024 || extra.length || more.length || (photo !== undefined && !(photo instanceof File))) throw invalid();
  if ([...form.keys()].some((key) => key !== 'input' && key !== 'photo')) throw invalid();
  let input: HintInput;
  try {
    input = hintInput.parse(JSON.parse(raw));
  } catch {
    throw fail(400, `Send a valid hint with at most ${HINT_LENGTH} characters.`);
  }
  if (input.at > Date.now() + 5 * 60_000) throw fail(400, 'Check the date and time on this device.');
  if (photo && !photo.type.startsWith('image/')) throw fail(415, 'Choose a photo for this hint.');
  const content = Boolean(input.note || photo || input.keepPhoto);
  if (Number(input.empty) + Number(input.remove) + Number(content) !== 1 || (photo && input.keepPhoto)) throw invalid();
  return { input, photo };
}

type Previous = { [K in keyof HintRow]: HintRow[K] | null } & { type: ThingType; saved: string | null };

export async function saveHint(actor: Actor, store: FileStore, thing: string, c: Context) {
  const { db, userId, requestId, now } = actor;
  if (!requestId) throw fail(400, 'An Idempotency-Key is required.');
  const { input, photo } = await readHint(c);
  const key = fingerprint(['hint', thing, input, photo?.type, photo && hash('sha256', await photo.bytes())]);
  const previous = async (tx: Queries) => {
    const row = await tx.first<Previous>(
      `SELECT t.type, h.*, r.fingerprint AS saved FROM things t
       LEFT JOIN place_hints h ON h.thing_id = t.id
       LEFT JOIN saved_requests r ON r.actor = ? AND r.request_id = ?
       WHERE t.id = ? AND t.removed_at IS NULL`,
      userId, requestId, thing,
    );
    if (!row) return fail(404, 'That place does not exist.');
    if (!isPlaceType(row.type)) return fail(409, 'Only a place can have a hint.');
    if (row.revision === requestId || row.saved === key) return null;
    if (row.saved || (row.revision !== input.base && !(input.remove && !row.revision))) {
      return fail(409, 'This hint changed. Check the latest hint before saving yours.');
    }
    if (input.keepPhoto && !row.photo_id) return fail(400, 'There is no photo to keep.');
    return row;
  };

  const removed: { id: string }[] = [];
  const discard = async (tx: Queries, id: string) => {
    removed.push({ id });
    await queueRemovals(tx, [{ id }]);
  };
  let bite: 'attached' | 'note' | undefined;
  const write = async (tx: Queries, upload?: { id: string; size: number }) => {
    const old = await previous(tx);
    if (!old || old instanceof HTTPException) {
      if (upload) await discard(tx, upload.id);
      return old;
    }
    if (old.photo_id && !input.keepPhoto) await discard(tx, old.photo_id);
    if (old.revision) await tx.run('DELETE FROM place_hints WHERE thing_id = ?', thing);
    if (!input.remove) {
      const at = Math.min(input.at, now);
      const kept = input.keepPhoto ? old : null;
      const sameNote = old.photo_id && !upload && !kept && input.note && input.note === old.note;
      const onlyPhoto = !input.note && kept;
      await tx.run(
        `INSERT INTO place_hints (thing_id, revision, note, empty, at, actor, photo_id, content_type, size, photo_at, photo_actor)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        thing, requestId, input.note, Number(input.empty),
        sameNote ? old.at : onlyPhoto ? old.photo_at : at,
        sameNote ? old.actor : onlyPhoto ? old.photo_actor : userId,
        upload?.id ?? kept?.photo_id ?? null, photo?.type ?? kept?.content_type ?? null, upload?.size ?? kept?.size ?? null,
        upload ? at : kept?.photo_at ?? null, upload ? userId : kept?.photo_actor ?? null,
      );
      if (upload || (input.note && input.note !== old.note)) bite = upload ? 'attached' : 'note';
    }
    await tx.run(
      "INSERT INTO saved_requests (actor, request_id, fingerprint, result) VALUES (?, ?, ?, 'null')",
      userId, requestId, key,
    );
  };
  let refusal;
  if (photo) {
    const old = await previous(db);
    if (!old) return;
    if (old instanceof HTTPException) throw old;
    const upload = { name: 'photo', contentType: photo.type, size: photo.size, body: photo.stream() };
    await storeFile(db, store, upload, 'That place does not exist.', async (tx, id, size) => {
      refusal = await write(tx, { id, size });
      return { id };
    });
  } else {
    refusal = await db.transaction(write);
  }
  if (bite) void feedLater(actor, { bites: [bite], unlisted: 1 });
  await dropFiles(db, store, removed);
  if (refusal) throw refusal;
}
