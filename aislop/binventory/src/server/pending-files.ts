import { fail } from './context.js';
import { FIRST, requireHousehold } from './households.js';
import type { Database, FileStore, Queries } from './storage.js';
import { storedBytes } from './storage-usage.js';

export const keyOf = (id: string) => {
  const household = requireHousehold();
  return household === FIRST ? `files/${id}` : `files/${household}/${id}`;
};
export const HOUSEHOLD_BYTES = 2_000_000_000;
const GRACE = 24 * 60 * 60 * 1000;
type Attachment = { id: string };
type Pending = Attachment & { operation: 'upload' | 'remove' | 'check'; started_at: number };

export async function reserveFile(db: Database, id: string, size: number) {
  const reserve = (tx: Queries) => tx.run(
    "INSERT INTO pending_files (id, operation, started_at, size) VALUES (?, 'upload', ?, ?)",
    id, Date.now(), size,
  );
  if (requireHousehold() === FIRST) return reserve(db);
  await db.transaction(async (tx) => {
    if (await storedBytes(tx, true) + size > HOUSEHOLD_BYTES) {
      throw fail(413, 'This file would put your household over its 2 GB limit. Remove a photo or attachment and try again.');
    }
    await reserve(tx);
  });
}

export async function keepDeletedFiles(db: Queries, files: readonly (Attachment & { size: number })[], now: number) {
  const expires = now + 30 * 86_400_000;
  for (const { id, size } of files) {
    await db.run(
      `INSERT INTO pending_files (id, operation, started_at, size) VALUES (?, 'upload', ?, ?)
       ON CONFLICT (id) DO UPDATE SET operation = 'upload', started_at = excluded.started_at, size = excluded.size`,
      id, expires - GRACE, size,
    );
  }
}

export async function queueRemovals(db: Queries, files: readonly Attachment[]) {
  for (const { id } of files) {
    await db.run(
      `INSERT INTO pending_files (id, operation, started_at) VALUES (?, 'remove', ?)
       ON CONFLICT (id) DO UPDATE SET operation = 'remove', started_at = excluded.started_at`,
      id, Date.now(),
    );
  }
}

async function removeObject(db: Database, store: FileStore, id: string) {
  await store.delete(keyOf(id));
  await db.run("DELETE FROM pending_files WHERE id = ? AND operation = 'remove'", id);
}

export async function dropFiles(db: Database, store: FileStore, files: readonly Attachment[]) {
  for (const { id } of files) {
    await removeObject(db, store, id).catch(() => console.error('A deleted attachment could not be removed from storage. Will retry.'));
  }
}

async function detach(db: Queries, id: string) {
  await db.run('DELETE FROM files WHERE id = ?', id);
  await db.run('DELETE FROM order_files WHERE id = ?', id);
  await db.run('DELETE FROM pending_files WHERE id = ?', id);
}

export async function deleteFile(db: Database, store: FileStore, id: string, order?: number) {
  await db.transaction(async (tx) => {
    const row = order === undefined
      ? await tx.first('SELECT 1 FROM files WHERE id = ?', id)
      : await tx.first('SELECT 1 FROM order_files WHERE id = ? AND order_id = ?', id, order);
    if (!row) throw fail(404, 'That file does not exist');
    await tx.run(
      `INSERT INTO pending_files (id, operation, started_at) VALUES (?, 'check', ?)
       ON CONFLICT (id) DO UPDATE SET started_at = excluded.started_at`,
      id, Date.now(),
    );
  });
  await store.delete(keyOf(id));
  await db.transaction((tx) => detach(tx, id));
}

async function resume(db: Database, store: FileStore, { id, operation, started_at }: Pending, cutoff: number) {
  if (operation === 'check') {
    const file = await store.get(keyOf(id));
    await file?.body.cancel();
    if (file && started_at >= cutoff) return;
    const changed = await db.transaction(async (tx) => {
      const checked = await tx.first(
        "DELETE FROM pending_files WHERE id = ? AND operation = 'check' AND started_at = ? RETURNING id",
        id, started_at,
      );
      if (!checked || file) return false;
      await detach(tx, id);
      return true;
    });
    if (changed) await db.announce('');
    return;
  }
  const claimed = await db.transaction((tx) => tx.first(
    `UPDATE pending_files SET operation = 'remove' WHERE id = ?1 AND operation = ?2 AND started_at = ?3
     AND NOT EXISTS (SELECT 1 FROM files WHERE id = ?1)
     AND NOT EXISTS (SELECT 1 FROM place_hints WHERE photo_id = ?1)
     AND NOT EXISTS (SELECT 1 FROM order_files WHERE id = ?1)
     AND NOT EXISTS (SELECT 1 FROM product_scans WHERE scan_id = ?1 OR still_id = ?1) RETURNING id`,
    id, operation, started_at,
  ));
  if (!claimed) return;
  await store.delete(`${keyOf(id)}.partial`);
  await removeObject(db, store, id);
}

export async function recoverFiles(db: Database, store: FileStore, now = Date.now()) {
  const cutoff = now - GRACE;
  const pending = await db.all<Pending>(
    `SELECT * FROM pending_files WHERE operation <> 'upload' OR started_at < ? ORDER BY started_at`,
    cutoff,
  );
  for (const file of pending) {
    await resume(db, store, file, cutoff).catch(() => console.error('An interrupted attachment change could not be finished. Will retry.'));
  }
}
