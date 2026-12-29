import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { openSqliteIn, sqlitePath } from '../src/server/open.js';
import { openPostgres } from '../src/server/postgres.js';

export interface Template {
  /** An empty database with every migration, to copy for the tests: its name on PostgreSQL, or its file. */
  source: string;
  /** What makes a used copy as empty as the template again, on PostgreSQL. */
  emptying: string;
}

declare module 'vitest' {
  interface ProvidedContext {
    template: Template;
  }
}

const EMPTYING = `
  SELECT concat(
    'SET session_replication_role = replica;',
    (SELECT string_agg(format('DELETE FROM %I.%I;', schemaname, tablename), '') FROM pg_tables
     WHERE schemaname IN ('public', current_user) AND tablename NOT IN ('migrations', 'attributes', 'printers', 'households')),
    'DELETE FROM attributes WHERE id > 4;',
    'DELETE FROM printers WHERE id <> 1;',
    'DO $$ DECLARE h RECORD; BEGIN
       FOR h IN SELECT id FROM public.households WHERE id <> 1 LOOP
         EXECUTE format(''DROP SCHEMA IF EXISTS %I CASCADE'', ''household_'' || h.id);
       END LOOP;
     END $$;',
    'DELETE FROM public.households WHERE id <> 1;',
    'UPDATE public.households SET name = ''Home'', country = ''United States'', item_label = ''serial'', premium = 1, paused = 0, closed_at = NULL, last_used_at = NULL;',
    'UPDATE public.households SET cat_name = ''Emma'', cat_seat = ''bin'', cat_fed_until = 0, cat_day = '''', cat_work = 0, cat_event = 0;',
    (SELECT string_agg(format('ALTER SEQUENCE %I.%I RESTART WITH %s;', schemaname, sequencename,
      CASE WHEN sequencename = 'attributes_id_seq' THEN 5 WHEN sequencename IN ('printers_id_seq', 'households_id_seq') THEN 2 ELSE 1 END), '') FROM pg_sequences WHERE schemaname IN ('public', current_user)),
    'SET session_replication_role = DEFAULT;') AS sql`;

async function onPostgres(server: string): Promise<[Template, () => Promise<void>]> {
  const source = `binventory_${randomUUID().slice(0, 8)}`;
  const admin = new pg.Client(server);
  await admin.connect();
  await admin.query(`CREATE DATABASE ${source}`);
  const db = openPostgres(Object.assign(new URL(server), { pathname: source }).href, 'migrations/postgres');
  const { sql } = (await db.first<{ sql: string }>(EMPTYING))!;
  await db.close();
  const remove = async () => {
    const { rows } = await admin.query<{ datname: string }>('SELECT datname FROM pg_database WHERE starts_with(datname, $1)', [source]);
    for (const { datname } of rows) await admin.query(`DROP DATABASE ${datname} WITH (FORCE)`);
    await admin.end();
  };
  return [{ source, emptying: sql }, remove];
}

async function onSqlite(): Promise<[Template, () => void]> {
  const directory = mkdtempSync(join(tmpdir(), 'binventory-template-'));
  await openSqliteIn(directory).close();
  return [{ source: sqlitePath(directory), emptying: '' }, () => rmSync(directory, { recursive: true })];
}

/** Runs the migrations once for all tests, because a copy of the result takes a tenth of the time. */
export default async function createTemplate({ vitest }: TestProject) {
  if ('template' in vitest.getProvidedContext()) return;
  const server = process.env['TEST_DATABASE_URL'];
  const [template, remove] = await (server ? onPostgres(server) : onSqlite());
  vitest.provide('template', template);
  return remove;
}
