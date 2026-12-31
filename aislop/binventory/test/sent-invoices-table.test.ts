import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openPostgres } from '../src/server/postgres.js';
import { openSqlite } from '../src/server/sqlite.js';
import { createStorage, migrationsBefore, SERVER } from './helpers.js';

it('keeps the files of orders when 0047 lets one wait without an order', async () => {
  const storage = await createStorage();
  const directory = migrationsBefore('0047');
  const open = () => (SERVER ? openPostgres(storage.env['DATABASE_URL']!, directory) : openSqlite(join(storage.directory, 'binventory.db'), directory));
  try {
    const before = open();
    const order = (await before.first<{ id: number }>("INSERT INTO orders (seller, created_at) VALUES ('Example', 1) RETURNING id"))!.id;
    await before.run("INSERT INTO order_files (id, order_id, name, content_type, size, created_at) VALUES ('kept', ?, 'a.pdf', 'application/pdf', 3, 4)", order);
    await before.close();

    cpSync(`migrations/${SERVER ? 'postgres' : 'sqlite'}/0047_sent_invoices.sql`, `${directory}/0047_sent_invoices.sql`);
    const db = open();
    expect(await db.all('SELECT * FROM order_files')).toEqual([
      { id: 'kept', order_id: order, name: 'a.pdf', content_type: 'application/pdf', size: 3, created_at: 4 },
    ]);
    await db.run("INSERT INTO order_files (id, name, content_type, size, created_at) VALUES ('waits', 'b.pdf', 'application/pdf', 5, 6)");
    await db.run("INSERT INTO sent_invoices (paper, title, kind, draft, file_id, file_hash, sent_by, sent_at) VALUES ('1', 'b', 'Bill', '{}', 'waits', 'x', 1, 1)");
    await db.run('DELETE FROM orders WHERE id = ?', order);
    expect(await db.all('SELECT id FROM order_files')).toEqual([{ id: 'waits' }]);
    await db.run("DELETE FROM order_files WHERE id = 'waits'");
    expect(await db.all('SELECT paper, file_id FROM sent_invoices')).toEqual([{ paper: '1', file_id: null }]);
    await db.close();
  } finally {
    await storage.remove();
  }
});
