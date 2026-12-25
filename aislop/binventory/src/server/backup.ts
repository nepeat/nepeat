import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { openLocalFile } from './directory.js';
import { openFiles, openSqliteIn } from './open.js';
import { readStorageSettings } from './settings.js';

const { database, files } = readStorageSettings(process.env);
if ('url' in database) {
  console.error('Nothing was backed up. This command covers only SQLite, and DATABASE_URL points to PostgreSQL.');
  process.exit(1);
}

const db = openSqliteIn(database.directory);
const now = new Date();
const snapshot = join(database.directory, 'backup.partial');
const key = `backups/${now.toISOString().replace(/[:.]/g, '-')}.db`;

try {
  await db.copyTo(snapshot);
  await openFiles(files).put(key, await openLocalFile(snapshot));
  await db.run('INSERT INTO backups (at) VALUES (?)', now.getTime());
  console.log(key);
} finally {
  await rm(snapshot, { force: true });
  await db.close();
}
