import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openPostgres } from '../src/server/postgres.js';
import { openSqlite } from '../src/server/sqlite.js';
import type { Queries } from '../src/server/storage.js';
import { createStorage, SERVER } from './helpers.js';

const MIGRATIONS = `migrations/${SERVER ? 'postgres' : 'sqlite'}`;

/** Writes only the columns that the version before the setting knows. */
const insert = (db: Queries, code: string, type: string, parent: string | null = null) =>
  db.run(
    'INSERT INTO things (code, type, name, parent, portable, last_seen_at, created_at, quantity) VALUES (?, ?, ?, ?, 1, 1, 1, ?)',
    code,
    type,
    code,
    parent,
    type === 'consumable' ? 1 : null,
  );

it('lets the assets that already hold something keep doing so, and no others', async () => {
  const storage = await createStorage();
  const earlier = mkdtempSync(join(tmpdir(), 'binventory-migrations-'));
  for (const name of readdirSync(MIGRATIONS).filter((name) => name < '0006')) cpSync(join(MIGRATIONS, name), join(earlier, name));
  const open = (migrations: string) =>
    SERVER ? openPostgres(storage.env['DATABASE_URL']!, migrations) : openSqlite(join(storage.directory, 'binventory.db'), migrations);

  const before = open(earlier);
  await insert(before, 'BIN-001', 'bin');
  await insert(before, 'ITM-0001', 'asset', 'BIN-001');
  await insert(before, 'ITM-0002', 'asset', 'ITM-0001');
  await insert(before, 'ITM-0003', 'asset', 'BIN-001');
  await insert(before, 'ITM-0004', 'consumable', 'ITM-0003');

  const after = open(MIGRATIONS);
  const holding = async () =>
    (await after.all<{ code: string }>('SELECT code FROM things WHERE holds_things = 1 ORDER BY code')).map(({ code }) => code);
  expect(await holding()).toEqual(['ITM-0001', 'ITM-0003']);

  await insert(before, 'ITM-0005', 'asset', 'BIN-001');
  expect(await holding()).toEqual(['ITM-0001', 'ITM-0003']);

  await Promise.all([before.close(), after.close()]);
  await storage.remove();
  rmSync(earlier, { recursive: true });
});
