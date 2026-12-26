import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openPostgres } from '../src/server/postgres.js';
import { openSqlite } from '../src/server/sqlite.js';
import type { Queries } from '../src/server/storage.js';
import { createStorage, SERVER } from './helpers.js';

const MIGRATIONS = `migrations/${SERVER ? 'postgres' : 'sqlite'}`;

/** Writes only the columns that the version before the tiers knows. */
const insert = (db: Queries, code: string, type: string, parent: string | null = null) =>
  db.run(
    'INSERT INTO things (code, type, name, parent, portable, last_seen_at, created_at) VALUES (?, ?, ?, ?, 1, 1, 1)',
    code,
    type,
    code,
    parent,
  );

it('adds the tiers next to a version that does not know them', async () => {
  const storage = await createStorage();
  const earlier = mkdtempSync(join(tmpdir(), 'binventory-migrations-'));
  for (const name of readdirSync(MIGRATIONS).filter((name) => name < '0008')) cpSync(join(MIGRATIONS, name), join(earlier, name));
  const open = (migrations: string) =>
    SERVER ? openPostgres(storage.env['DATABASE_URL']!, migrations) : openSqlite(join(storage.directory, 'binventory.db'), migrations);

  const before = open(earlier);
  for (const code of ['BIN-001', 'BIN-002']) await insert(before, code, 'bin');
  await insert(before, 'ITM-0001', 'asset', 'BIN-001');

  const after = open(MIGRATIONS);
  const setTier = (code: string, tier: number) => after.run('UPDATE things SET tier = ? WHERE code = ?', tier, code);
  expect(await after.all('SELECT code FROM things WHERE tier IS NOT NULL')).toEqual([]);
  await setTier('BIN-001', 0);
  for (const code of ['BIN-003', 'BIN-004']) await insert(before, code, 'bin', 'BIN-001');
  await insert(before, 'BIN-005', 'bin', 'BIN-002');

  await setTier('BIN-003', 1);
  await setTier('BIN-005', 1);
  await expect(setTier('BIN-004', 1)).rejects.toThrow();
  await expect(setTier('BIN-004', -1)).rejects.toThrow();
  await expect(setTier('ITM-0001', 1)).rejects.toThrow();
  await setTier('BIN-004', 2);

  const setLook = (code: string) => after.run("UPDATE things SET look = 'steel' WHERE code = ?", code);
  await setLook('BIN-001');
  for (const code of ['BIN-002', 'BIN-003', 'ITM-0001']) await expect(setLook(code)).rejects.toThrow();

  await Promise.all([before.close(), after.close()]);
  await storage.remove();
  rmSync(earlier, { recursive: true });
});
