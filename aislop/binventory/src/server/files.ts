import { randomUUID } from 'node:crypto';
import { shortIdOf } from '../shared/codes.js';
import type { FileInfo, FileKind } from '../shared/types.js';
import { fail, type Actor } from './context.js';
import type { FileStore, Queries, StoredFile } from './storage.js';
import { getThing } from './things.js';

export const MAX_FILE_BYTES = 15 * 1024 * 1024;
const CONTENT_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
  'application/pdf',
]);

export interface Upload extends StoredFile {
  kind: FileKind;
  name: string;
  contentType: string;
}

const keyOf = (id: string) => `files/${id}`;

export async function storeFile(store: FileStore, upload: Omit<Upload, 'kind'>): Promise<string> {
  if (!CONTENT_TYPES.has(upload.contentType)) throw fail(415, 'Only photos and PDF files can be attached');
  if (!Number.isSafeInteger(upload.size)) throw fail(411, 'The size of the file is missing');
  if (upload.size <= 0) throw fail(400, 'The file is empty');
  if (upload.size > MAX_FILE_BYTES) throw fail(413, 'Files can be at most 15 MB');
  const id = randomUUID();
  await store.put(keyOf(id), upload);
  return id;
}

export const dropFile = (store: FileStore, id: string) => store.delete(keyOf(id));

export async function dropFiles(store: FileStore, files: readonly { id: string }[]): Promise<void> {
  for (const { id } of files) {
    await dropFile(store, id).catch(() => console.error('A deleted attachment could not be removed from storage'));
  }
}

export const listFiles = (db: Queries, thing: string): Promise<FileInfo[]> =>
  db.all<FileInfo>(
    'SELECT id, kind, name, content_type AS "contentType", size FROM files WHERE thing_id = ? ORDER BY created_at, id',
    thing,
  );

export async function addFile({ db, now }: Actor, store: FileStore, thing: string, upload: Upload): Promise<string> {
  await getThing(db, thing);
  const id = await storeFile(store, upload);
  const added = await db.transaction((db) =>
    db.first(
      `INSERT INTO files (id, thing_id, kind, name, content_type, size, created_at)
       SELECT ?, id, ?, ?, ?, ?, ? FROM things WHERE id = ? AND removed_at IS NULL RETURNING id`,
      id,
      upload.kind,
      upload.name.slice(0, 200),
      upload.contentType,
      upload.size,
      now,
      thing,
    ),
  );
  if (!added) {
    await dropFile(store, id);
    throw fail(404, `#${shortIdOf(thing)} does not exist`);
  }
  return id;
}

export async function readFile(db: Queries, store: FileStore, id: string): Promise<Response> {
  const row = await db.first<StoredName>('SELECT name, content_type FROM files WHERE id = ?', id);
  return sendFile(store, id, row);
}

interface StoredName {
  name: string;
  content_type: string;
}

export async function sendFile(store: FileStore, id: string, row: StoredName | undefined): Promise<Response> {
  const file = row && (await store.get(keyOf(id)));
  if (!file) throw fail(404, 'That file does not exist');
  return new Response(file.body, {
    headers: {
      'content-type': row.content_type,
      'content-length': String(file.size),
      'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(row.name)}`,
      'cache-control': 'private, no-store',
    },
  });
}

export async function deleteFile(db: Queries, store: FileStore, id: string): Promise<void> {
  const row = await db.first<{ id: string }>('SELECT id FROM files WHERE id = ?', id);
  if (!row) throw fail(404, 'That file does not exist');
  await dropFile(store, id);
  await db.run('DELETE FROM files WHERE id = ?', id);
}
