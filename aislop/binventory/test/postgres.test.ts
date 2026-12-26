import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMetrics } from '../src/server/metrics.js';
import { openPostgres } from '../src/server/postgres.js';
import { openSqlite } from '../src/server/sqlite.js';
import type { Database } from '../src/server/storage.js';
import { hasUsers } from '../src/server/users.js';
import { createStorage, SERVER, startApp } from './helpers.js';
import { startProxy } from './proxy.js';

const MIGRATIONS = 'migrations/postgres';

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

  it('has the same tables and columns as SQLite', async () => {
    const sqlite = openSqlite(':memory:', 'migrations/sqlite');
    const columns = await sqlite.all(
      `SELECT m.name || '.' || c.name || CASE WHEN c."notnull" OR c.pk THEN '' ELSE ' or null' END AS name
       FROM sqlite_master m JOIN pragma_table_info(m.name) c
       WHERE m.type = 'table' AND m.name NOT IN ('sqlite_sequence', 'backups') ORDER BY 1`,
    );
    const onPostgres = await open().all(
      `SELECT (table_name || '.' || column_name || CASE is_nullable WHEN 'NO' THEN '' ELSE ' or null' END) COLLATE "C" AS name
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name <> 'migrations' ORDER BY 1`,
    );
    expect(onPostgres).toEqual(columns);
    await sqlite.close();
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
