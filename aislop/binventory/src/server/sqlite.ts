import { backup, DatabaseSync } from 'node:sqlite';
import { requireMember } from './households.js';
import { randomId } from './ids.js';
import { pendingMigrations } from './migrations.js';
import { storable, type Database, type Queries, type SqlValue } from './storage.js';

function migrate(sqlite: DatabaseSync, directory: string): void {
  sqlite.exec('BEGIN IMMEDIATE');
  try {
    const { user_version: applied } = sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    const pending = pendingMigrations(directory, applied);
    for (const { sql } of pending) sqlite.exec(sql);
    sqlite.exec(`PRAGMA user_version = ${applied + pending.length}`);
    sqlite.exec('COMMIT');
  } catch (error) {
    sqlite.exec('ROLLBACK');
    throw error;
  }
}

function addPostgresFunctions(sqlite: DatabaseSync): void {
  const options = { deterministic: true };
  sqlite.function('lower', options, (text) => (typeof text === 'string' ? text.toLowerCase() : text));
  sqlite.function('regexp_replace', options, (text, pattern, replacement, flags) =>
    String(text).replace(new RegExp(String(pattern), String(flags)), String(replacement)));
  sqlite.function('strpos', options, (text, part) => String(text).indexOf(String(part)) + 1);
  sqlite.function('new_thing_id', randomId);
}

export interface SqliteDatabase extends Database {
  copyTo(path: string): Promise<void>;
}

export function openSqlite(path: string, migrations: string): SqliteDatabase {
  const sqlite = new DatabaseSync(path);
  sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');
  addPostgresFunctions(sqlite);
  migrate(sqlite, migrations);

  const queries: Queries = {
    all: async <T>(sql: string, ...values: SqlValue[]) => sqlite.prepare(sql).all(...values.map(storable)) as T[],
    first: async <T>(sql: string, ...values: SqlValue[]) =>
      sqlite.prepare(sql).get(...values.map(storable)) as T | undefined,
    run: async (sql, ...values) => {
      sqlite.prepare(sql).run(...values.map(storable));
    },
  };

  const listeners = new Set<(page: string) => void>();
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => T | Promise<T>): Promise<T> => {
    const result = last.then(work);
    last = result.catch(() => undefined);
    return result;
  };

  return {
    kind: 'sqlite',
    all: (sql, ...values) => inTurn(() => queries.all(sql, ...values)),
    first: (sql, ...values) => inTurn(() => queries.first(sql, ...values)),
    run: (sql, ...values) => inTurn(() => queries.run(sql, ...values)),
    transaction: (work) =>
      inTurn(async () => {
        sqlite.exec('BEGIN IMMEDIATE');
        try {
          await requireMember(queries);
          const result = await work(queries);
          sqlite.exec('COMMIT');
          return result;
        } catch (error) {
          sqlite.exec('ROLLBACK');
          throw error;
        }
      }),
    announce: async (page) => listeners.forEach((hear) => hear(page)),
    listen: (hear) => {
      listeners.add(hear);
      return () => listeners.delete(hear);
    },
    addHousehold: async () => {
      throw new Error('Several households need PostgreSQL');
    },
    copyTo: async (target) => {
      await backup(sqlite, target);
    },
    close: () => inTurn(() => sqlite.close()),
  };
}
