import { createHmac, randomUUID } from 'node:crypto';
import type { Context } from 'hono';
import { WRITERS_ONLY } from '../shared/households.js';
import { chargeAssistant, requireAssistant, type Assistant } from './assistants.js';
import { preparePhoto } from './assistant-photos.js';
import { changeOnce, fail, readUpload, type Actor } from './context.js';
import { attachFile, claimFile, listFiles, stageFile } from './files.js';
import { recordEvent } from './history.js';
import { requireHousehold, roleIn } from './households.js';
import { limitAssistantUploads } from './limit-calls.js';
import { attachOrderFile, getOrder } from './orders.js';
import { keyOf } from './pending-files.js';
import { hash } from './sessions.js';
import type { SignInSettings } from './settings.js';
import { isConfigured } from './sign-in-scope.js';
import type { Database, FileStore, Queries } from './storage.js';
import { getThing } from './things.js';

const lifetime = 15 * 60_000;
const unavailable = () => fail(404, 'Upload missing, expired or already used. Request a new upload.');

export async function offerUpload(actor: Actor, assistant: Assistant, publicUrl: string) {
  const { upload, expiresAt } = await changeOnce(actor, ['upload'], async ({ db, now }) => {
    await requireAssistant(db, assistant.id);
    const upload = randomUUID();
    const expiresAt = now + lifetime;
    await db.run('DELETE FROM assistant_uploads WHERE expires_at <= ?', now);
    await db.run(
      'INSERT INTO assistant_uploads (handle, token_id, put_hash, expires_at) VALUES (?, ?, ?, ?)',
      upload, assistant.id, hash(ticket(assistant.operationKey, upload)), expiresAt,
    );
    return { upload, expiresAt };
  });
  if (expiresAt <= Date.now()) throw unavailable();
  // Proxies log addresses, so the secret goes into a header.
  const put = `${publicUrl}/mcp/photo` + (assistant.household === 1 ? '' : `?household=${assistant.household}`);
  return { upload, expiresAt, put, headers: { Authorization: `Bearer ${ticket(assistant.operationKey, upload)}` } };
}

const ticket = (token: string, handle: string) => createHmac('sha256', token).update(handle).digest('base64url');

export async function putPhoto(c: Context, db: Database, files: FileStore, settings: SignInSettings) {
  const digest = hash(/^Bearer ([\w-]{43})$/i.exec(c.req.header('authorization') ?? '')?.[1] ?? '');
  const upload = await db.first<{ token_id: number; person: number; issuer: string; only: number | null }>(
    `SELECT u.token_id, l.user_id AS person, l.issuer, l.only_household_id AS "only" FROM assistant_uploads u JOIN assistant_tokens a ON a.id = u.token_id
     JOIN logins l ON l.id = a.login_id WHERE u.put_hash = ? AND u.expires_at > ? AND u.file_id IS NULL AND a.access = 'change'
     AND a.resource = ? AND a.household_id = ?`,
    digest, Date.now(), `${settings.publicUrl}/mcp`, requireHousehold(),
  );
  if (!upload || !isConfigured(upload, settings.providers)) throw unavailable();
  const requireWriter = async (db: Queries) => {
    if (await roleIn(db, requireHousehold(), upload.person) === 'member') throw fail(403, WRITERS_ONLY);
  };
  await requireWriter(db);
  await requireAssistant(db, upload.token_id);
  return limitAssistantUploads(c, async () => {
    await chargeAssistant(db, upload.token_id, 3);
    const file = await preparePhoto(readUpload(c, 'photo'));
    const id = await stageFile(db, files, file);
    await db.transaction(async (tx) => {
      await requireAssistant(tx, upload.token_id);
      await requireWriter(tx);
      const saved = await tx.first(
        `UPDATE assistant_uploads SET file_id = ?, size = ?
         WHERE put_hash = ? AND expires_at > ? AND file_id IS NULL RETURNING handle`,
        id, file.size, digest, Date.now(),
      );
      if (!saved) throw unavailable();
    });
    return c.body(null, 204);
  });
}

async function pendingPhoto(db: Queries, tokenId: number, handle: string) {
  const file = await db.first<{ id: string; size: number }>(
    `SELECT file_id AS id, size FROM assistant_uploads
     WHERE token_id = ? AND handle = ? AND expires_at > ? AND file_id IS NOT NULL`,
    tokenId, handle, Date.now(),
  );
  if (!file) throw unavailable();
  return file;
}

export async function uploadedPhoto(db: Queries, files: FileStore, tokenId: number, handle: string) {
  const file = await files.get(keyOf((await pendingPhoto(db, tokenId, handle)).id));
  if (!file) throw unavailable();
  return file;
}

export async function attachPhoto(actor: Actor, tokenId: number, target: string | number, handle: string, name: string) {
  const { db, now } = actor;
  const file = await pendingPhoto(db, tokenId, handle);
  const photo = { name, kind: 'photo', contentType: 'image/jpeg' } as const;
  const thing = typeof target === 'string' ? await getThing(db, target) : null;
  const existing = typeof target === 'number' ? (await getOrder(db, target)).files : await listFiles(db, target);
  const destination = { name, ...(thing ? { code: thing.code } : { order: target }) };
  if (existing.some((old) => old.name === name)) return { ...destination, skipped: 'Name already attached' };
  const attach = typeof target === 'number' ? attachOrderFile(target, photo, now) : attachFile(target, photo, now);
  if (!await claimFile(db, file.id) || !await attach(db, file.id, file.size)) throw unavailable();
  if (thing) await recordEvent(actor, { type: 'attached', thing: thing.id });
  else if (actor.meal) {
    actor.meal.bites.push('attached');
    actor.meal.unlisted++;
  }
  return { ...destination, size: file.size };
}
