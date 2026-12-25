import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import type { Database } from './storage.js';

function migrate(db: Database, directory: string): void {
  const applied = db.first<{ user_version: number }>('PRAGMA user_version')!.user_version;
  const migrations = readdirSync(directory)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  if (applied > migrations.length) throw new Error('The database was created by a newer version of binventory');
  for (const [index, name] of migrations.entries()) {
    if (index < applied) continue;
    db.transaction(() => {
      for (const sql of readFileSync(join(directory, name), 'utf8').split(/;\s*$/m)) {
        if (sql.trim()) db.run(sql);
      }
      db.run(`PRAGMA user_version = ${index + 1}`);
    });
  }
}

export function openSqlite(path: string, migrations: string): Database {
  const sqlite = new DatabaseSync(path);
  sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');

  const db: Database = {
    all: <T>(sql: string, ...values: (string | number | null)[]) => sqlite.prepare(sql).all(...values) as T[],
    first: <T>(sql: string, ...values: (string | number | null)[]) =>
      sqlite.prepare(sql).get(...values) as T | undefined,
    run: (sql, ...values) => {
      sqlite.prepare(sql).run(...values);
    },
    transaction: (work) => {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const result = work();
        sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    copyTo: async (target) => {
      await backup(sqlite, target);
    },
    close: () => sqlite.close(),
  };
  migrate(db, migrations);
  return db;
}
