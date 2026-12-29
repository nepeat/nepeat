import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inHousehold, inShared, startHousehold } from '../src/server/households.js';
import { createMetrics } from '../src/server/metrics.js';
import { openPostgres } from '../src/server/postgres.js';
import { openSqlite } from '../src/server/sqlite.js';
import type { Database, Queries, SqlValue } from '../src/server/storage.js';
import { hasUsers } from '../src/server/users.js';
import { createStorage, migrationsBefore, SERVER, startApp } from './helpers.js';
import { startProxy } from './proxy.js';

const MIGRATIONS = 'migrations/postgres';
/** What the version before the IDs reads and writes. SQLite never runs two versions at once, so nothing of it is left there. */
const ONLY_HERE = [
  'arrivals.thing',
  'events.from_place or null',
  'events.thing',
  'events.to_place or null',
  'files.thing',
  'identifiers.thing',
  'print_jobs.thing or null',
  'things.code',
  'things.parent or null',
];
const ID = /^[a-hjkmnp-z2-9]{26}$/;

describe.skipIf(!SERVER)('PostgreSQL', () => {
  let storage: Awaited<ReturnType<typeof createStorage>>;
  let url: string;
  let opened: Database[];
  const open = (address = url, migrations = MIGRATIONS) => {
    const db = openPostgres(address, migrations);
    opened.push(db);
    return db;
  };

  beforeEach(async () => {
    storage = await createStorage();
    url = storage.env['DATABASE_URL']!;
    opened = [];
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(opened.map((db) => db.close()));
    await storage.remove();
  });

  it('is prepared once when several servers start together', async () => {
    const servers = Array.from({ length: 6 }, () => open());
    expect(await Promise.all(servers.map(hasUsers))).toEqual(servers.map(() => false));
    expect(await servers[0]!.all('SELECT name FROM migrations ORDER BY name')).toEqual(
      readdirSync(MIGRATIONS).sort().map((name) => ({ name })),
    );
  });

  it('runs its queries without compiling them first', async () => {
    expect(await open().first('SHOW jit')).toEqual({ jit: 'off' });
  });

  it('keeps a connection for the next tap of the first household, and none for the others', async () => {
    const db = open();
    await db.run("INSERT INTO users (name, created_at) VALUES ('Demo', 0)");
    const second = await startHousehold(db, 'Elm', 1);
    const homes = { shared: inShared, first: <T>(work: () => T) => inHousehold(1, work), second: <T>(work: () => T) => inHousehold(second, work) };
    const connections = async () => Object.fromEntries(await Promise.all(Object.entries(homes).map(async ([name, inside]) =>
      [name, (await inside(() => db.first<{ pid: number }>('SELECT pg_backend_pid() AS pid')))!.pid] as const)));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await Promise.all(Array.from({ length: 5 }, () => db.first('SELECT pg_sleep(0.05)')));
      const before = await connections();
      vi.advanceTimersByTime(60_000);
      const after = await connections();
      expect(after).toMatchObject({ shared: before['shared'], first: before['first'] });
      expect(after['second']).not.toBe(before['second']);
    } finally {
      vi.useRealTimers();
    }
    await expect.poll(() => db.first("SELECT count(*) AS open FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'binventory'"))
      .toEqual({ open: 5 });
  });

  const plans = (db: Queries) => db.all<{ statement: string }>('SELECT statement FROM pg_prepared_statements WHERE NOT from_sql ORDER BY statement');

  it('plans a query once for each connection, also when it has a list of another length', async () => {
    const db = open();
    const find = 'SELECT name FROM users WHERE id IN (?, ?) AND name <> ?';
    await db.all(find, 1, 2, 'a');
    await db.all(find.replace('?, ?', '?'), 1, 'a');
    await db.all(find.replace('?, ?', '?,?, ?, ?'), 1, 2, 3, 4, 'a');
    expect((await plans(db)).filter(({ statement }) => statement.includes('users')))
      .toEqual([{ statement: 'SELECT name FROM users WHERE id = ANY($1) AND name <> $2' }]);
    await db.run("INSERT INTO users (name, created_at) VALUES ('Ann', 0), ('Ben', 0), ('Cid', 0)");
    const names = (sql: string, ...values: SqlValue[]) => db.all<{ name: string }>(`SELECT name FROM users WHERE ${sql} ORDER BY id`, ...values).then((rows) => rows.map(({ name }) => name));
    expect(await names('name IN (?, ?) AND created_at = ?', 'Ann', 'Cid', 0)).toEqual(['Ann', 'Cid']);
    expect(await names('id NOT IN (?, ?)', 1, 3)).toEqual(['Ben']);
    expect(await names('id IN (?2, ?1) AND name <> ?3', 1, 3, 'Ann')).toEqual(['Cid']);
    expect(await names('id IN (?, ?) AND name <> ?3', 1, 3, 'Ann')).toEqual(['Cid']);
    expect(await names('name IN (?)', 'a "quoted", {odd} \\ name')).toEqual([]);
  });

  it('keeps plans only up to a limit, because they need memory on every connection', async () => {
    const db = open();
    const pid = async () => (await db.first<{ pid: number }>('SELECT pg_backend_pid() AS pid'))!.pid;
    const long = (length: number, i: number) => `SELECT ${i}`.padEnd(length, ' ');
    const kept = async () => (await plans(db)).filter(({ statement }) => /^SELECT \d/.test(statement)).length;
    const before = await pid();
    for (let i = 0; i < 10; i++) await db.first(long(9_000, i % 5));
    await db.first(long(11_000, 9));
    expect([await pid(), await kept()]).toEqual([before, 5]);

    await db.transaction(async (tx) => {
      for (let i = 0; i < 12; i++) await tx.first(long(9_000, i));
      expect(await tx.first('SELECT pg_backend_pid() AS pid')).toEqual({ pid: before });
    });
    expect(await pid()).not.toBe(before);
    expect(await kept()).toBe(0);
    for (let i = 0; i < 12; i++) await db.first(long(9_000, i));
    expect(await kept()).toBeLessThan(5);
  });

  it('asks again after a migration has changed a table, and changes nothing twice', async () => {
    const db = open();
    await db.run("INSERT INTO users (name, created_at) VALUES ('Demo', 0)");
    const second = await startHousehold(db, 'Elm', 1);
    const homes = [
      { table: 'vendors', inside: <T>(work: () => T) => inHousehold(1, work) },
      { table: 'vendors', inside: <T>(work: () => T) => inHousehold(second, work) },
      { table: 'users', inside: inShared },
    ];
    const read = (from: Queries, table: string) => from.all<Record<string, unknown>>(`SELECT * FROM ${table} WHERE name <> ? ORDER BY id`, '');
    let changes = 0;
    let added = 0;
    const change = (table: string) => db.transaction(async (tx) => {
      changes++;
      await read(tx, table);
      return tx.first(`INSERT INTO ${table} (name, created_at) VALUES (?, ?) RETURNING *`, `New ${++added}`, 1);
    });
    const onEveryConnection = <T>(work: () => Promise<T>) => Promise.all(Array.from({ length: 4 }, work));
    const directory = migrationsBefore('999');
    try {
      for (const [i, column] of ['read_first', 'changed_first'].entries()) {
        for (const { table, inside } of homes) {
          await inside(() => onEveryConnection(() => read(db, table)));
          await inside(() => onEveryConnection(() => change(table)));
        }
        writeFileSync(join(directory, `999${i}_sample.sql`), `ALTER TABLE vendors ADD COLUMN ${column} integer NOT NULL DEFAULT 7;`);
        writeFileSync(join(directory, `999${i}_sample_shared.sql`), `ALTER TABLE users ADD COLUMN ${column} integer NOT NULL DEFAULT 7;`);
        await open(url, directory).run('SELECT 1');

        changes = 0;
        for (const { table, inside } of homes) {
          const readAll = () => inside(() => onEveryConnection(() => read(db, table)));
          const changeAll = () => inside(() => onEveryConnection(() => change(table)));
          const count = 4 * (column === 'read_first' ? 1 : 3) + (table === 'users' ? 1 : 0);
          if (column === 'read_first') for (const rows of await readAll()) expect(rows.map((row) => row[column])).toEqual(Array(count).fill(7));
          for (const row of await changeAll()) expect(row).toMatchObject({ [column]: 7 });
          for (const rows of await readAll()) expect(rows.map((row) => row[column])).toEqual(Array(count + 4).fill(7));
        }
        expect(changes).toBe(homes.length * 4);
      }
    } finally {
      rmSync(directory, { recursive: true });
    }
  });

  it('can be used again after a table was changed by hand', async () => {
    const db = open();
    const read = (tx: Queries) => tx.all('SELECT * FROM vendors WHERE name <> ?', '');
    await db.transaction(read);
    await open().run('ALTER TABLE vendors ADD COLUMN sample integer');
    await expect(db.transaction(read)).rejects.toThrow('The database cannot be used');
    expect(await db.transaction(read)).toEqual([]);
  });

  it('has the same tables and columns as SQLite', async () => {
    const sqlite = openSqlite(':memory:', 'migrations/sqlite');
    const columns = await sqlite.all<{ name: string }>(
      `SELECT m.name || '.' || c.name || CASE WHEN c."notnull" OR c.pk THEN '' ELSE ' or null' END AS name
       FROM sqlite_master m JOIN pragma_table_info(m.name) c
       WHERE m.type = 'table' AND m.name NOT IN ('sqlite_sequence', 'backups') ORDER BY 1`,
    );
    const onPostgres = await open().all<{ name: string }>(
      `SELECT (table_name || '.' || column_name || CASE is_nullable WHEN 'NO' THEN '' ELSE ' or null' END) COLLATE "C" AS name
       FROM information_schema.columns
       WHERE table_schema IN ('public', current_user) AND table_name <> 'migrations' ORDER BY 1`,
    );
    const names = (rows: { name: string }[]) => rows.map(({ name }) => name);
    expect(names(onPostgres)).toEqual([...names(columns), ...ONLY_HERE].sort());
    await sqlite.close();
  });

  it('gives everything an ID, and keeps the old key for the version that still uses it', async () => {
    const earlier = mkdtempSync(join(tmpdir(), 'binventory-migrations-'));
    for (const name of readdirSync(MIGRATIONS).filter((name) => name < '0009')) cpSync(join(MIGRATIONS, name), join(earlier, name));
    const addOld = (db: Database, code: string, type: string, parent: string | null = null) =>
      db.run(
        'INSERT INTO things (code, type, name, parent, portable, last_seen_at, created_at) VALUES (?, ?, ?, ?, 1, 1, 1)',
        code, type, code, parent,
      );
    const noteOld = async (db: Database, thing: string, from: string | null, to: string | null) => {
      await db.run('INSERT INTO events (at, actor, type, thing, from_place, to_place) VALUES (1, 1, ?, ?, ?, ?)', 'moved', thing, from, to);
      await db.run('INSERT INTO files (id, thing, kind, name, content_type, size, created_at) VALUES (?, ?, ?, ?, ?, 1, 1)', `f-${thing}`, thing, 'photo', 'a', 'image/png');
      await db.run('INSERT INTO identifiers (thing, value, plain) VALUES (?, ?, ?)', thing, 'A-1', 'a1');
    };
    const before = open(url, earlier);
    await before.run("INSERT INTO users (name, created_at) VALUES ('demo', 1)");
    await addOld(before, 'BIN-001', 'location');
    await addOld(before, 'BIN-002', 'bin', 'BIN-001');
    await addOld(before, 'ITM-0001', 'asset', 'BIN-002');
    await noteOld(before, 'ITM-0001', null, 'BIN-002');

    const after = open();
    await after.first('SELECT 1');
    // The version before goes on beside it.
    await addOld(before, 'ITM-0002', 'asset', 'BIN-002');
    await noteOld(before, 'ITM-0002', 'BIN-001', 'BIN-002');
    await before.run("UPDATE things SET parent = 'BIN-001' WHERE code = 'ITM-0001'");

    const rows = () =>
      after.all<{ id: string; code: string; old_code: string | null; parent: string | null; parent_id: string | null }>(
        'SELECT id, code, old_code, parent, parent_id FROM things ORDER BY code',
      );
    const old = await rows();
    const idOf = Object.fromEntries(old.map(({ code, id }) => [code, id]));
    expect(new Set(Object.values(idOf)).size).toBe(4);
    for (const { id, code, old_code } of old) {
      expect(id).toMatch(ID);
      expect(id.slice(0, 6)).toMatch(/[a-z].*\d|\d.*[a-z]/);
      expect(old_code).toBe(code);
    }

    // What the next version writes, which does not know the old columns.
    const added = 'k7f3qx'.padEnd(26, 'a');
    const tote = 't7f3qx'.padEnd(26, 'a');
    const addNew = (id: string, type: string, parent: string) =>
      after.run('INSERT INTO things (id, type, name, parent_id, portable, last_seen_at, created_at) VALUES (?, ?, ?, ?, 1, 1, 1)', id, type, 'New', parent);
    await addNew(tote, 'bin', idOf['BIN-001']!);
    await addNew(added, 'asset', tote);
    await after.run('INSERT INTO events (at, actor, type, thing_id, from_id, to_id) VALUES (1, 1, ?, ?, ?, ?)', 'moved', added, tote, idOf['BIN-002']!);
    await after.run('INSERT INTO identifiers (thing_id, value, plain) VALUES (?, ?, ?)', added, 'A-1', 'a1');
    await after.run('UPDATE things SET parent_id = ? WHERE id = ?', idOf['BIN-002']!, added);
    await after.run('UPDATE things SET parent_id = NULL WHERE id = ?', idOf['ITM-0002']!);
    // Again the version before, which counts what is there.
    await addOld(before, 'ITM-0004', 'asset', 'BIN-003');

    expect((await rows()).map(({ code, old_code, parent }) => [code, old_code, parent])).toEqual([
      ['BIN-001', 'BIN-001', null],
      ['BIN-002', 'BIN-002', 'BIN-001'],
      ['BIN-003', null, 'BIN-001'],
      ['ITM-0001', 'ITM-0001', 'BIN-001'],
      ['ITM-0002', 'ITM-0002', null],
      ['ITM-0003', null, 'BIN-002'],
      ['ITM-0004', 'ITM-0004', 'BIN-003'],
    ]);
    const REFERENCES = [
      ['things', 'parent', 'parent_id'],
      ['events', 'thing', 'thing_id'],
      ['events', 'from_place', 'from_id'],
      ['events', 'to_place', 'to_id'],
      ['files', 'thing', 'thing_id'],
      ['identifiers', 'thing', 'thing_id'],
    ] as const;
    for (const [table, code, id] of REFERENCES) {
      const apart = `SELECT 1 FROM ${table} r LEFT JOIN things t ON t.code = r.${code} WHERE t.id IS DISTINCT FROM r.${id}`;
      expect(await after.all(apart), `${table}.${id}`).toEqual([]);
    }
    // The six characters that people see are never given out twice, also when the rest is different.
    await expect(addNew('k7f3qx'.padEnd(26, 'b'), 'asset', tote)).rejects.toThrow('idx_things_short_id');
    rmSync(earlier, { recursive: true });
  });

  it('keeps nothing of a migration that fails, and refuses a database from a newer version', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'binventory-migrations-'));
    const write = (name: string, sql: string) => writeFileSync(join(directory, name), sql);
    write('0001_first.sql', 'CREATE TABLE first (id BIGINT);');
    write('0002_second.sql', 'CREATE TABLE second (id BIGINT); SELECT 1 / 0;');
    await expect(open(url, directory).run('SELECT 1')).rejects.toThrow('division by zero');
    write('0002_second.sql', 'CREATE TABLE second (id BIGINT);');
    await open(url, directory).run('INSERT INTO second VALUES (1)');
    rmSync(join(directory, '0002_second.sql'));
    await expect(open(url, directory).run('SELECT 1')).rejects.toThrow('newer version');
    rmSync(directory, { recursive: true });
  });

  it('uses a separate lock per household and resolves no inventory without one', async () => {
    const db = open();
    await db.run("INSERT INTO users (name, created_at) VALUES ('Demo', 0)");
    const second = await startHousehold(db, 'Elm', 1);
    await inShared(async () => {
      await expect(db.first('SELECT 1 FROM things')).rejects.toMatchObject({ code: '42P01' });
      await expect(db.run('DELETE FROM things WHERE false')).rejects.toMatchObject({ code: '42P01' });
    });
    await db.transaction(async () => {
      await inHousehold(second, () => db.transaction((tx) => tx.run("INSERT INTO vendors (name, created_at) VALUES ('Sample', 1)")));
    });
    expect(await db.all('SELECT name FROM vendors')).toEqual([]);
    expect(await inHousehold(second, () => db.all('SELECT name FROM vendors'))).toEqual([{ name: 'Sample' }]);
    expect(await db.all(
      `SELECT c.conname FROM pg_constraint c JOIN pg_class target ON target.oid = c.confrelid
       WHERE c.connamespace = 'household_2'::regnamespace AND target.relnamespace = current_user::regnamespace`,
    )).toEqual([]);
  });

  it('gives a new home exactly the tables of the first, so that a later migration fits both', async () => {
    const db = open();
    await db.run("INSERT INTO users (name, created_at) VALUES ('Demo', 0)");
    const added = await startHousehold(db, 'Elm', 1);
    const shapeOf = async (schema: string) => {
      const rows = await inShared(() => db.all<{ part: string }>(
        `SELECT concat_ws(' ', c.relname, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, a.attidentity, a.attcollation, pg_get_expr(d.adbin, d.adrelid)) AS part
         FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
         WHERE c.relnamespace = ?1::regnamespace AND c.relkind = 'r'
         UNION ALL SELECT pg_get_indexdef(oid) FROM pg_class WHERE relnamespace = ?1::regnamespace AND relkind = 'i'
         UNION ALL SELECT concat_ws(' ', conrelid::regclass, conname, pg_get_constraintdef(oid)) FROM pg_constraint WHERE connamespace = ?1::regnamespace
         UNION ALL SELECT pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = ?1::regnamespace AND NOT t.tgisinternal
         UNION ALL SELECT pg_get_functiondef(oid) FROM pg_proc WHERE pronamespace = ?1::regnamespace
         UNION ALL SELECT concat_ws(' ', relname, relkind) FROM pg_class WHERE relnamespace = ?1::regnamespace`, schema,
      ));
      return rows.map(({ part }) => part.replaceAll(`${schema}.`, '').replace(/keep_code\('\d+'\)/, 'keep_code')).sort();
    };
    const { first } = (await db.first<{ first: string }>('SELECT current_user AS first'))!;
    const shape = await shapeOf(first);
    expect(shape.length).toBeGreaterThan(300);
    expect(await shapeOf(`household_${added}`)).toEqual(shape);

    const directory = migrationsBefore('9999');
    try {
      writeFileSync(join(directory, '9999_sample.sql'), 'DROP INDEX idx_things_parent_id; ALTER TABLE things DROP CONSTRAINT things_id_key CASCADE;');
      await open(url, directory).run('SELECT 1');
      expect(await db.first("SELECT count(*) AS left FROM pg_indexes WHERE indexname IN ('idx_things_parent_id', 'things_id_key')")).toEqual({ left: 0 });
    } finally {
      rmSync(directory, { recursive: true });
    }
  });

  it('runs later migrations together, once per home or once in public, including closed homes', async () => {
    const db = open();
    await db.run("INSERT INTO users (name, created_at) VALUES ('Demo', 0)");
    const other = await startHousehold(db, 'Elm', 1);
    await db.run('UPDATE households SET closed_at = 1 WHERE id = ?', other);
    const directory = migrationsBefore('9998');
    try {
      writeFileSync(join(directory, '9998_sample_shared.sql'), 'CREATE TABLE registry (id integer);');
      const file = join(directory, '9999_sample.sql');
      writeFileSync(file, "CREATE TABLE samples (id integer); SELECT 1 / (current_schema() <> 'household_2')::int;");
      await expect(open(url, directory).run('SELECT 1')).rejects.toThrow('division by zero');
      expect(await db.first("SELECT to_regclass('registry') AS shared, to_regclass('samples') AS local")).toEqual({ shared: null, local: null });
      writeFileSync(file, 'CREATE TABLE samples (id integer);');
      await open(url, directory).run('SELECT 1');
      expect(await db.all(
        "SELECT tablename AS name, schemaname = 'public' AS shared FROM pg_tables WHERE tablename IN ('registry', 'samples') ORDER BY 1",
      )).toEqual([{ name: 'registry', shared: true }, { name: 'samples', shared: false }, { name: 'samples', shared: false }]);
      expect(await inHousehold(other, () => db.all("SELECT name FROM migrations WHERE name LIKE '999%' ORDER BY name"))).toEqual([
        { name: '9998_sample_shared.sql' }, { name: '9999_sample.sql' },
      ]);
    } finally {
      rmSync(directory, { recursive: true });
    }
  });

  it('stays alive without its database and carries on when it is back', async () => {
    const proxy = await startProxy(new URL(url));
    await proxy.down();
    const db = open(proxy.url);
    const running = await startApp();
    const metrics = createMetrics(db);
    const pod = running.open({ db, metrics });
    const answers = async () =>
      Promise.all(['/healthz', '/readyz', '/api/session'].map(async (path) => (await running.request(path, {}, pod)).status));
    const measured = async () => (await metrics.app.request('/metrics')).text();

    expect(await answers()).toEqual([200, 503, 503]);
    expect(await measured()).toContain('binventory_database_up 0');
    expect(await measured()).not.toMatch(/^binventory_(database_size_bytes|bins)/m);

    await proxy.up();
    expect(await answers()).toEqual([200, 200, 401]);
    expect(await measured()).toMatch(/^binventory_database_size_bytes [1-9]/m);

    await proxy.down();
    expect(await answers()).toEqual([200, 503, 503]);
    await proxy.up();
    expect(await answers()).toEqual([200, 200, 401]);
    await db.close();
    opened = [];
    await proxy.down();
    await running.close();
  });

  it('hears the other servers, and says when it may have missed one', async () => {
    const proxy = await startProxy(new URL(url));
    const [db, other] = [open(proxy.url), open()];
    const heard: (string | null)[] = [];
    const stop = db.listen((page) => heard.push(page));
    await expect.poll(() => heard).toEqual([null]);
    await other.announce('first');
    await expect.poll(() => heard).toEqual([null, 'first']);

    await proxy.down();
    await other.announce('missed');
    await proxy.up();
    await expect.poll(() => heard, { timeout: 8000 }).toEqual([null, 'first', null]);
    await other.announce('second');
    await expect.poll(() => heard).toEqual([null, 'first', null, 'second']);

    await other.all("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'binventory listener' AND datname = current_database()");
    await expect.poll(() => heard, { timeout: 8000 }).toEqual([null, 'first', null, 'second', null]);

    stop();
    await other.announce('third');
    await db.first('SELECT 1');
    expect(heard).toHaveLength(5);
    await db.close();
    opened = [other];
    await proxy.down();
  }, 20_000);

  it('undoes a change that loses its connection half way', async () => {
    const db = open();
    const insert = "INSERT INTO users (name, created_at) VALUES ('half', 0)";
    const change = db.transaction(async (db) => {
      await db.run(insert);
      await db.run('SELECT pg_terminate_backend(pg_backend_pid())');
    });
    await expect(change).rejects.toThrow('The database cannot be used');
    expect(await hasUsers(db)).toBe(false);
    await db.run(insert);
    expect(await hasUsers(db)).toBe(true);
  });

  it('returns large whole numbers as numbers and stores text it cannot represent', async () => {
    const db = open();
    const at = Date.UTC(2100, 0);
    await db.run('INSERT INTO users (name, created_at) VALUES (?, ?)', 'nul\0byte', at);
    expect(await db.first('SELECT name, created_at FROM users')).toEqual({ name: 'nul\uFFFDbyte', created_at: at });
  });
});
