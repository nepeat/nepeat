import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { openLocalFile } from './directory.js';
import { openStorage } from './open.js';
import { readStorageSettings } from './settings.js';

const settings = readStorageSettings(process.env);
const { db, files } = openStorage(settings);
const now = new Date();
const snapshot = join(settings.directory, 'backup.partial');
const key = `backups/${now.toISOString().replace(/[:.]/g, '-')}.db`;

try {
  await db.copyTo(snapshot);
  await files.put(key, await openLocalFile(snapshot));
  db.run('INSERT INTO backups (at) VALUES (?)', now.getTime());
  console.log(key);
} finally {
  await rm(snapshot, { force: true });
  db.close();
}
