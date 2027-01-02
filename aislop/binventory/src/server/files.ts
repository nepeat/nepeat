import { randomUUID } from 'node:crypto';
import { shortIdOf } from '../shared/codes.js';
import { isAttachmentType } from '../shared/file-types.js';
import type { FileInfo, FileKind } from '../shared/types.js';
import { prepareAttachment } from './attachments.js';
import { feedLater } from './cat.js';
import { fail, type Actor } from './context.js';
import { mayWrite } from './households.js';
import { dropFiles, keyOf, queueRemovals, reserveFile } from './pending-files.js';
import { scanFile } from './scans3d.js';
import type { Database, FileStore, Queries, StoredFile } from './storage.js';
import { getThing } from './things.js';

export const MAX_FILE_BYTES = 15 * 1024 * 1024;

export interface Upload extends StoredFile {
  kind: FileKind;
  name: string;
  contentType: string;
}

export async function stageFile(db: Database, store: FileStore, file: StoredFile) {
  const id = randomUUID();
  await reserveFile(db, id, file.size);
  await store.put(keyOf(id), file);
  return id;
}

export const claimFile = (db: Queries, id: string) =>
  db.first("DELETE FROM pending_files WHERE id = ? AND operation = 'upload' RETURNING id", id);

/** Whether they were attached is asked again, because a commit can go through although its answer is lost. */
export async function discard(db: Database, store: FileStore, files: { id: string }[]) {
  const unused = await db.transaction(async (tx) => {
    const left = [];
    for (const { id } of files) if (await claimFile(tx, id)) left.push({ id });
    await queueRemovals(tx, left);
    return left;
  }).catch(() => []);
  await dropFiles(db, store, unused);
}

export async function storeFile(
  db: Database,
  store: FileStore,
  upload: Omit<Upload, 'kind'>,
  missing: string,
  attach: (tx: Queries, id: string, size: number) => Promise<{ id: string } | undefined>,
): Promise<string> {
  if (!isAttachmentType(upload.contentType)) throw fail(415, 'Only photos and PDF files can be attached');
  if (!Number.isSafeInteger(upload.size)) throw fail(411, 'The size of the file is missing');
  if (upload.size <= 0) throw fail(400, 'The file is empty');
  if (upload.size > MAX_FILE_BYTES) throw fail(413, 'Files can be at most 15 MB');
  const file = await prepareAttachment(upload);
  const id = await stageFile(db, store, file);
  const added = await db.transaction(async (tx) => {
    const active = await claimFile(tx, id);
    if (active && (await attach(tx, id, file.size))) return true;
    await queueRemovals(tx, [{ id }]);
    return false;
  });
  if (!added) {
    await dropFiles(db, store, [{ id }]);
    throw fail(404, missing);
  }
  return id;
}

/** A receipt can show where somebody lives and how they paid. */
export const maySee = ({ kind }: Pick<FileInfo, 'kind'>) => kind !== 'receipt' || mayWrite();

export const listFiles = async (db: Queries, thing: string): Promise<FileInfo[]> =>
  (await db.all<FileInfo>(
    'SELECT id, kind, name, content_type AS "contentType", size FROM files WHERE thing_id = ? ORDER BY created_at, id',
    thing,
  )).filter(maySee);

export const attachFile = (thing: string, upload: Omit<Upload, 'body' | 'size'>, now: number) =>
  (tx: Queries, id: string, size: number) =>
    tx.first<{ id: string }>(
      `INSERT INTO files (id, thing_id, kind, name, content_type, size, created_at)
       SELECT ?, id, ?, ?, ?, ?, ? FROM things WHERE id = ? AND removed_at IS NULL RETURNING id`,
      id,
      upload.kind,
      upload.name.slice(0, 200),
      upload.contentType,
      size,
      now,
      thing,
    );

export async function addFile(actor: Actor, store: FileStore, thing: string, upload: Upload): Promise<string> {
  const { db, now } = actor;
  await getThing(db, thing);
  const id = await storeFile(db, store, upload, `#${shortIdOf(thing)} does not exist`, attachFile(thing, upload, now));
  if (upload.kind === 'photo') void feedLater(actor, { bites: ['attached'], unlisted: 1 });
  return id;
}

export const hasFile = async (db: Queries, id: string) =>
  Boolean(await db.first('SELECT 1 FROM files WHERE id = ?1 UNION ALL SELECT 1 FROM place_hints WHERE photo_id = ?1', id) ?? await scanFile(db, id));

export async function readFile(db: Queries, store: FileStore, id: string): Promise<Response> {
  const row = await db.first<StoredName & Pick<FileInfo, 'kind'>>(
    `SELECT kind, name, content_type FROM files WHERE id = ?1
     UNION ALL
     SELECT 'photo', 'photo', content_type FROM place_hints h JOIN things t ON t.id = h.thing_id
     WHERE h.photo_id = ?1 AND t.removed_at IS NULL`,
    id,
  );
  if (row) return sendFile(store, id, maySee(row) ? row : undefined);
  // Another scan gets another ID, so this one never has to be asked for again.
  return sendFile(store, id, await scanFile(db, id), 'private, max-age=31536000, immutable');
}

interface StoredName {
  name: string;
  content_type: string;
}

export async function sendFile(store: FileStore, id: string, row: StoredName | undefined, cache = 'private, no-store'): Promise<Response> {
  const file = row && (await store.get(keyOf(id)));
  if (!file) throw fail(404, 'That file does not exist');
  return new Response(file.body, {
    headers: {
      'content-type': row.content_type,
      'content-length': String(file.size),
      'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(row.name)}`,
      'cache-control': cache,
    },
  });
}
