import { SCAN_TYPE, STILL_TYPE, type Credit, type Scan3d } from '../shared/scan3d.js';
import { requireHousehold } from './households.js';
import { queueRemovals } from './pending-files.js';
import type { Queries } from './storage.js';

interface Row {
  scan_id: string;
  still_id: string;
  width: number;
  height: number;
  depth: number;
  credit: string;
}

const filesOf = ({ scan_id, still_id }: Pick<Row, 'scan_id' | 'still_id'>) => [{ id: scan_id }, { id: still_id }];

export async function scanOf(db: Queries, product: number): Promise<Scan3d | undefined> {
  const row = await db.first<Row>('SELECT * FROM product_scans WHERE product = ?', product);
  return row && { id: row.scan_id, still: row.still_id, size: [row.width, row.height, row.depth], credit: JSON.parse(row.credit) as Credit };
}

export async function canAddScans(db: Queries): Promise<boolean> {
  return Boolean(await db.first('SELECT 1 FROM households WHERE id = ? AND premium = 1', requireHousehold()));
}

/** Its files go with the type. Gives what is left to remove from the store. */
export async function detachScan(db: Queries, product: number, scan?: string) {
  const row = await db.first<Row>(
    `DELETE FROM product_scans WHERE product = ?${scan === undefined ? '' : ' AND scan_id = ?'} RETURNING scan_id, still_id`,
    product, ...(scan === undefined ? [] : [scan]),
  );
  const files = row ? filesOf(row) : [];
  await queueRemovals(db, files);
  return files;
}

/** The file with this ID, if it belongs to a scan. The type never comes from what was sent. */
export const scanFile = (db: Queries, id: string) => db.first<{ name: string; content_type: string }>(
  `SELECT CASE WHEN scan_id = ?1 THEN 'scan.glb' ELSE 'scan.webp' END AS name,
          CASE WHEN scan_id = ?1 THEN '${SCAN_TYPE}' ELSE '${STILL_TYPE}' END AS content_type
   FROM product_scans WHERE scan_id = ?1 OR still_id = ?1`,
  id,
);
