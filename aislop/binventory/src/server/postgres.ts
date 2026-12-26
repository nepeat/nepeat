import pg from 'pg';
import { pendingMigrations } from './migrations.js';
import { DatabaseUnavailable, storable, type Database, type Queries, type SqlValue } from './storage.js';

const SECOND = 1000;
const WRITE_LOCK = 20261225;
const OUT_OF_REACH = /^(08|53|57)|^25006$/;

const getTypeParser = ((oid: number, format?: 'text' | 'binary') =>
  oid === pg.types.builtins.INT8 ? Number : pg.types.getTypeParser(oid, format)) as typeof pg.types.getTypeParser;

function unavailable(error: unknown): DatabaseUnavailable {
  const { message, code } = error as NodeJS.ErrnoException;
  return new DatabaseUnavailable(`The database cannot be used: ${message || code}`, { cause: error });
}

function explain(error: unknown): unknown {
  if (!(error instanceof pg.DatabaseError) || OUT_OF_REACH.test(error.code ?? '')) return unavailable(error);
  // It quotes the whole row, which can hold an address, and errors are logged.
  delete error.detail;
  return error;
}

function numberParameters(sql: string): string {
  let last = 0;
  return sql.replace(/\?(\d*)/g, (_, number: string) => `$${number || ++last}`);
}

function queriesOn(connection: pg.Pool | pg.PoolClient): Queries {
  const all = async <T>(sql: string, ...values: SqlValue[]): Promise<T[]> => {
    try {
      return (await connection.query(numberParameters(sql), values.map(storable))).rows as T[];
    } catch (error) {
      throw explain(error);
    }
  };
  return {
    all,
    first: async <T>(sql: string, ...values: SqlValue[]) => (await all<T>(sql, ...values))[0],
    run: async (sql, ...values) => {
      await all(sql, ...values);
    },
  };
}

export function openPostgres(url: string, migrations: string): Database {
  const pool = new pg.Pool({
    connectionString: url,
    application_name: 'binventory',
    types: { getTypeParser },
    keepAlive: true,
    connectionTimeoutMillis: 5 * SECOND,
    statement_timeout: 8 * SECOND,
    idle_in_transaction_session_timeout: 8 * SECOND,
    query_timeout: 10 * SECOND,
  });
  pool.on('connect', (client) => {
    client.on('error', (error) => console.error('A database connection was lost:', error.message));
  });
  pool.on('error', () => undefined);

  const transaction = async <T>(work: (db: Queries) => Promise<T>): Promise<T> => {
    const client = await pool.connect().catch((error: unknown) => {
      throw explain(error);
    });
    const db = queriesOn(client);
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE').catch((error: unknown) => {
        throw unavailable(error);
      });
      await db.run('SELECT pg_advisory_xact_lock(?)', WRITE_LOCK);
      const result = await work(db);
      await db.run('COMMIT');
      client.release();
      return result;
    } catch (error) {
      const lost = error instanceof DatabaseUnavailable || (await db.run('ROLLBACK').then(() => false, () => true));
      client.release(lost);
      throw error;
    }
  };

  const migrate = () =>
    transaction(async (db) => {
      await db.run(`CREATE TABLE IF NOT EXISTS migrations (
        name       TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      const { applied } = (await db.first<{ applied: number }>('SELECT COUNT(*) AS applied FROM migrations'))!;
      for (const { name, sql } of pendingMigrations(migrations, applied)) {
        await db.run(sql);
        await db.run('INSERT INTO migrations (name) VALUES (?)', name);
      }
    });

  let migrated: Promise<void> | undefined;
  const whenMigrated = () =>
    (migrated ??= migrate().catch((error: unknown) => {
      migrated = undefined;
      throw error;
    }));

  const queries = queriesOn(pool);
  return {
    kind: 'postgres',
    all: (sql, ...values) => whenMigrated().then(() => queries.all(sql, ...values)),
    first: (sql, ...values) => whenMigrated().then(() => queries.first(sql, ...values)),
    run: (sql, ...values) => whenMigrated().then(() => queries.run(sql, ...values)),
    transaction: (work) => whenMigrated().then(() => transaction(work)),
    close: () => pool.end(),
  };
}
