import { randomUUID } from 'node:crypto';
import type { FactoryLogin } from '../shared/inputs.js';
import type { ThingType } from '../shared/types.js';
import { fail } from './context.js';
import { FIRST, requireHousehold } from './households.js';
import type { Queries } from './storage.js';

export const holdsLogin = (description: string) => /ilo factory defaults,/i.test(description);

export async function loginRevision(db: Queries, id: string) {
  const row = await db.first<{ revision: string }>('SELECT revision FROM factory_logins WHERE thing_id = ?', id);
  return row?.revision;
}

export const factoryLogin = (db: Queries, id: string) =>
  db.first<FactoryLogin>(
    `SELECT username, password, hostname FROM factory_logins JOIN things ON things.id = thing_id
     WHERE thing_id = ? AND type = 'asset' AND removed_at IS NULL`,
    id,
  );

export async function saveFactoryLogin(db: Queries, id: string, type: ThingType, patch: Partial<FactoryLogin> | null) {
  if (patch === null) {
    await db.run('DELETE FROM factory_logins WHERE thing_id = ?', id);
    return;
  }
  if (type !== 'asset') throw fail(400, 'Only an asset can have a factory login.');
  const current = await factoryLogin(db, id);
  const { username = '', password = '', hostname = '' } = { ...current, ...patch };
  if (!username && !password && !hostname) {
    await db.run('DELETE FROM factory_logins WHERE thing_id = ?', id);
    return;
  }
  if (requireHousehold() !== FIRST) throw fail(403, 'Factory logins are not available in this household.');
  if (current && username === current.username && password === current.password && hostname === current.hostname) return;
  await db.run(
    `INSERT INTO factory_logins (thing_id, username, password, hostname, revision) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (thing_id) DO UPDATE SET username = excluded.username, password = excluded.password,
       hostname = excluded.hostname, revision = excluded.revision`,
    id, username, password, hostname, randomUUID(),
  );
}
