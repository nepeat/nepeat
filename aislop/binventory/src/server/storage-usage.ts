import { fail } from './context.js';
import { FIRST, requireHousehold } from './households.js';
import type { Queries } from './storage.js';

/** Every page loads all places, so their number decides how long everybody waits for the app. */
export const MOST_THINGS = 5_000;
/** What people type, with its history and indexes. That many things need about a tenth of it. */
export const MOST_BYTES = 200_000_000;

export async function requirePlace(db: Queries) {
  if (requireHousehold() === FIRST) return;
  const { count } = (await db.first<{ count: number }>('SELECT COUNT(*) AS count FROM things WHERE removed_at IS NULL'))!;
  if (count >= MOST_THINGS) throw fail(409, 'This household would have more than 5,000 things. Delete some before you add more.');
}

export async function requireRoom(db: Queries) {
  if (requireHousehold() === FIRST) return;
  const { bytes } = (await db.first<{ bytes: number }>(
    `SELECT CAST(SUM(pg_total_relation_size(oid)) AS BIGINT) AS bytes FROM pg_class
     WHERE relnamespace = current_schema()::regnamespace AND relkind = 'r'`,
  ))!;
  if (bytes >= MOST_BYTES) throw fail(409, 'This household has no room for more entries. Ask the person who runs inventory.');
}

export async function storedBytes(db: Queries, includeUnclaimed = false): Promise<number> {
  const total = await db.first<{ bytes: number }>(
    `SELECT CAST(COALESCE(SUM(size), 0) AS BIGINT) AS bytes FROM (
       SELECT size FROM files
       UNION ALL SELECT size FROM order_files
       UNION ALL SELECT size FROM place_hints WHERE photo_id IS NOT NULL
       UNION ALL SELECT scan_size + still_size FROM product_scans
       UNION ALL SELECT size FROM pending_files p WHERE operation = 'remove' OR
         (operation = 'upload' AND (? = 1 OR NOT EXISTS (SELECT 1 FROM assistant_uploads a WHERE a.file_id = p.id)))
     ) AS attachments`,
    Number(includeUnclaimed),
  );
  return total!.bytes;
}
