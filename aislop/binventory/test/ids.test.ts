import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openSqlite } from '../src/server/sqlite.js';
import { isWholeId } from '../src/shared/codes.js';
import { migrationsBefore, SERVER } from './helpers.js';

/** Where a table refers to a thing, by the running number and by the ID. */
const REFERENCES = [
  ['things', 'parent', 'parent_id'],
  ['events', 'thing', 'thing_id'],
  ['events', 'from_place', 'from_id'],
  ['events', 'to_place', 'to_id'],
  ['files', 'thing', 'thing_id'],
  ['identifiers', 'thing', 'thing_id'],
  ['arrivals', 'thing', 'thing_id'],
  ['print_jobs', 'thing', 'thing_id'],
] as const;

it.skipIf(SERVER)('replaces every running number in a file with an ID, and keeps it to find the thing', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'binventory-ids-'));
  const earlier = migrationsBefore('0009');
  const open = (migrations: string) => openSqlite(join(directory, 'binventory.db'), migrations);

  const before = open(earlier);
  await before.run("INSERT INTO users (name, created_at) VALUES ('demo', 1)");
  // A thing can be older than the place that it is in.
  for (const [code, type, parent] of [
    ['ITM-0001', 'asset', null], ['BIN-001', 'location', null], ['BIN-002', 'bin', 'BIN-001'], ['ITM-0002', 'asset', 'BIN-002'],
  ] as const) {
    await before.run('INSERT INTO things (code, type, name, parent, portable, last_seen_at, created_at) VALUES (?, ?, ?, ?, 1, 1, 1)', code, type, code, parent);
  }
  await before.run("UPDATE things SET parent = 'BIN-002' WHERE code = 'ITM-0001'");
  await before.run("INSERT INTO events (at, actor, type, thing, from_place, to_place) VALUES (1, 1, 'moved', 'ITM-0001', 'BIN-001', 'BIN-002')");
  await before.run("INSERT INTO events (at, actor, type, thing) VALUES (1, 1, 'added', 'BIN-001')");
  await before.run("INSERT INTO files (id, thing, kind, name, content_type, size, created_at) VALUES ('f', 'ITM-0001', 'photo', 'a', 'image/png', 1, 1)");
  await before.run("INSERT INTO identifiers (thing, value, plain) VALUES ('ITM-0002', 'A-1', 'a1')");
  await before.run("INSERT INTO orders (created_at) VALUES (1)");
  await before.run("INSERT INTO order_lines (order_id, position, description, quantity) VALUES (1, 0, 'Card', 1)");
  await before.run("INSERT INTO arrivals (line, thing, quantity, created_at) VALUES (1, 'ITM-0002', 1, 1)");
  await before.run("INSERT INTO print_jobs (request, thing, length, picture, sent_by, created_at, asked_at, changed_at) VALUES ('r', 'BIN-002', 42, x'00', 1, 1, 1, 1)");
  const referring = Object.fromEntries(
    await Promise.all(REFERENCES.map(async ([table, code]) => [
      `${table}.${code}`, (await before.all<{ at: string | null }>(`SELECT ${code} AS at FROM ${table} ORDER BY rowid`)).map(({ at }) => at),
    ])),
  ) as Record<string, (string | null)[]>;
  await before.close();

  const after = open('migrations/sqlite');
  const things = await after.all<{ id: string; old_code: string }>('SELECT id, old_code FROM things ORDER BY rowid');
  expect(things.map(({ old_code }) => old_code)).toEqual(['ITM-0001', 'BIN-001', 'BIN-002', 'ITM-0002']);
  expect(things.every(({ id }) => isWholeId(id))).toBe(true);
  for (const [table, code, id] of REFERENCES) {
    const rows = await after.all<{ at: string | null }>(`SELECT t.old_code AS at FROM ${table} r LEFT JOIN things t ON t.id = r.${id} ORDER BY r.rowid`);
    expect([`${table}.${id}`, rows.map(({ at }) => at)]).toEqual([`${table}.${id}`, referring[`${table}.${code}`]]);
  }
  expect(await after.all('PRAGMA foreign_key_check')).toEqual([]);
  await expect(after.run("DELETE FROM things WHERE old_code = 'BIN-002'")).rejects.toThrow('FOREIGN KEY');
  await after.close();
  for (const each of [directory, earlier]) rmSync(each, { recursive: true });
});
