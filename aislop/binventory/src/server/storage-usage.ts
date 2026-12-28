import type { Queries } from './storage.js';

export async function storedBytes(db: Queries): Promise<number> {
  const total = await db.first<{ bytes: number }>(
    `SELECT CAST(COALESCE(SUM(size), 0) AS BIGINT) AS bytes FROM (
       SELECT size FROM files
       UNION ALL SELECT size FROM order_files
       UNION ALL SELECT size FROM place_hints WHERE photo_id IS NOT NULL
     ) AS attachments`,
  );
  return total!.bytes;
}
