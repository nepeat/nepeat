import { PAIRING_NAMES } from '../shared/pairing.js';
import { NUMBERS } from './households.js';
import type { Queries } from './storage.js';

export async function addHousehold(db: Queries, id: number) {
  const schema = `household_${id}`;
  await db.run(`CREATE SCHEMA ${schema}`);
  const tables = await db.all<{ ddl: string }>(
    "SELECT format('CREATE TABLE %I.%I (LIKE %I INCLUDING ALL EXCLUDING INDEXES)', ?::text, tablename, tablename) AS ddl FROM pg_tables WHERE schemaname = current_user ORDER BY tablename",
    schema,
  );
  const functions = await db.all<{ ddl: string }>(
    `SELECT replace(pg_get_functiondef(oid), format('CREATE OR REPLACE FUNCTION %I.', current_user), 'CREATE FUNCTION ') AS ddl
     FROM pg_proc WHERE pronamespace = current_user::regnamespace ORDER BY proname`,
  );
  // Copied with their names, because a later migration drops or changes them by name. LIKE would choose new ones.
  const indexes = await db.all<{ ddl: string }>(
    `SELECT replace(pg_get_indexdef(i.indexrelid), format(' ON %I.', current_user), ' ON ') AS ddl FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     WHERE c.relnamespace = current_user::regnamespace
       AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conindid = i.indexrelid AND contype IN ('p', 'u', 'x')) ORDER BY c.relname`,
  );
  const links = await db.all<{ ddl: string }>(
    `SELECT format('ALTER TABLE %s ADD CONSTRAINT %I %s', conrelid::regclass, conname, pg_get_constraintdef(oid, true)) AS ddl
     FROM pg_constraint WHERE connamespace = current_user::regnamespace AND contype IN ('p', 'u', 'x', 'f') ORDER BY contype = 'f', conrelid, conname`,
  );
  const triggers = await db.all<{ ddl: string }>(
    `SELECT pg_get_triggerdef(t.oid, true) AS ddl FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
     WHERE c.relnamespace = current_user::regnamespace AND NOT t.tgisinternal AND t.tgname <> 'keep_code' ORDER BY t.tgrelid, t.tgname`,
  );
  for (const { ddl } of tables) await db.run(ddl);
  await db.run(`INSERT INTO ${schema}.migrations SELECT * FROM migrations`);
  await db.run(`SET LOCAL search_path = ${schema}, public`);
  for (const { ddl } of [...functions, ...indexes, ...links, ...triggers]) await db.run(ddl);
  await db.run('ALTER TABLE things ALTER COLUMN id SET DEFAULT new_thing_id()');
  await db.run(`CREATE TRIGGER keep_code AFTER INSERT ON things FOR EACH ROW EXECUTE FUNCTION public.keep_code('${id}')`);
  await db.run("INSERT INTO attributes (name, name_key, type) VALUES ('Scanned', 'scanned', 'boolean')");
  await db.run("INSERT INTO printers (name, kind, connection, dpi, media) VALUES ('SignMaker · WebUSB', 'signmaker', 'browser', 203, 'tape')");
  await db.run(
    "SELECT setval(format('%I.%I', schemaname, sequencename)::regclass, ?) FROM pg_sequences WHERE schemaname = ?",
    id * NUMBERS, schema,
  );
  for (const name of PAIRING_NAMES) {
    await db.run("INSERT INTO attributes (name, name_key, type) VALUES (?, ?, 'text')", name, name.toLowerCase());
  }
  await db.run('SET LOCAL search_path = "$user", public');
}
