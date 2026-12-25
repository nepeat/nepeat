import { existsSync, mkdirSync } from 'node:fs';
import { saveLocalFile } from './directory.js';
import { openFiles, sqlitePath } from './open.js';
import { readStorageSettings } from './settings.js';

const { database, files } = readStorageSettings(process.env);
if ('url' in database) {
  console.error('Nothing was restored. This command covers only SQLite, and DATABASE_URL points to PostgreSQL.');
  process.exit(1);
}

const key = process.argv[2];
if (!key?.startsWith('backups/')) throw new Error('Name the backup to restore, such as backups/2026-01-31.db');

const path = sqlitePath(database.directory);
if (existsSync(path)) throw new Error(`${path} already exists. Stop binventory and move it away first.`);

const snapshot = await openFiles(files).get(key);
if (!snapshot) throw new Error(`${key} does not exist`);
mkdirSync(database.directory, { recursive: true });
await saveLocalFile(path, snapshot);
console.log(`restored ${key} to ${path}`);
