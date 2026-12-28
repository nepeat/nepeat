import { hash } from 'node:crypto';
import type { Context } from 'hono';
import { z } from 'zod';
import { MAX_STILL_BYTES, STILL_SIDE } from '../shared/scan3d.js';
import { changeOnce, fail, fingerprint, savedChange, type Actor } from './context.js';
import { claimFile, MAX_FILE_BYTES, stageFile } from './files.js';
import { BadScan, readScan, readWebP } from './glb.js';
import { dropFiles, queueRemovals } from './pending-files.js';
import { canAddScans, detachScan, scanOf } from './scans3d.js';
import type { Database, FileStore, Queries } from './storage.js';

async function readForm(c: Context) {
  const invalid = () => fail(400, 'Send one scan and its picture.');
  if (c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'multipart/form-data') throw invalid();
  const form = await c.req.formData().catch(() => { throw invalid(); });
  const [scan, still, replaces] = ['scan', 'still', 'replaces'].map((name) => form.get(name));
  if ([...form.keys()].sort().join() !== 'replaces,scan,still' || !(scan instanceof File) || !(still instanceof File)) throw invalid();
  const replaced = z.uuid().or(z.literal('')).safeParse(replaces);
  if (!replaced.success) throw invalid();
  if (scan.size > MAX_FILE_BYTES) throw fail(413, 'Files can be at most 15 MB');
  if (still.size > MAX_STILL_BYTES) throw fail(413, 'That picture is too large');
  return { scan: Buffer.from(await scan.arrayBuffer()), still: Buffer.from(await still.arrayBuffer()), replaces: replaced.data || null };
}

function inspect(scan: Buffer, still: Buffer) {
  try {
    const { width, height } = readWebP(still);
    if (Math.max(width, height) > STILL_SIDE) throw new BadScan('That picture is too large');
    return readScan(scan);
  } catch (error) {
    if (error instanceof BadScan) throw fail(415, error.message);
    throw error;
  }
}

async function requirePremium(db: Queries) {
  if (!await canAddScans(db)) throw fail(403, '3D scans cannot be added in this household.');
}

const stored = (bytes: Buffer) => ({ size: bytes.length, body: new Blob([new Uint8Array(bytes)]).stream() });

export async function saveScan(actor: Actor, store: FileStore, product: number, c: Context): Promise<void> {
  const { db, now } = actor;
  await requirePremium(db);
  const { scan, still, replaces } = await readForm(c);
  const { size: [width, height, depth], credit } = inspect(scan, still);
  const operation = ['3D scan', product, replaces, hash('sha256', scan), hash('sha256', still)];
  if (await savedChange(actor, fingerprint(operation))) return;
  const staged: { id: string }[] = [];
  let old: { id: string }[] = [];
  let isUsed = false;
  try {
    for (const bytes of [scan, still]) staged.push({ id: await stageFile(db, store, stored(bytes)) });
    const [first, second] = staged as [{ id: string }, { id: string }];
    const kept = await changeOnce(actor, operation, async ({ db: tx }) => {
      await requirePremium(tx);
      if (!await tx.first('SELECT 1 FROM products WHERE id = ?', product)) throw fail(404, 'That type does not exist');
      const current = await scanOf(tx, product);
      if ((current?.id ?? null) !== replaces) throw fail(409, 'The 3D scan of this type changed. Open the type again to see it.');
      old = await detachScan(tx, product);
      for (const { id } of staged) if (!await claimFile(tx, id)) throw fail(409, 'This took too long. Save it again.');
      await tx.run(
        `INSERT INTO product_scans (product, scan_id, scan_size, still_id, still_size, width, height, depth, credit, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        product, first.id, scan.length, second.id, still.length, width, height, depth, JSON.stringify(credit), now,
      );
      return first.id;
    });
    isUsed = kept === first.id;
  } finally {
    if (!isUsed) await discard(db, store, staged);
  }
  await dropFiles(db, store, old);
}

/** Whether they were attached is asked again, because a commit can go through although its answer is lost. */
async function discard(db: Database, store: FileStore, files: { id: string }[]) {
  const unused = await db.transaction(async (tx) => {
    const left = [];
    for (const { id } of files) if (await claimFile(tx, id)) left.push({ id });
    await queueRemovals(tx, left);
    return left;
  }).catch(() => []);
  await dropFiles(db, store, unused);
}

export async function removeScan(db: Database, store: FileStore, product: number, scan: string): Promise<void> {
  const files = await db.transaction((tx) => detachScan(tx, product, scan));
  if (!files.length) throw fail(404, 'That 3D scan does not exist');
  await dropFiles(db, store, files);
}
