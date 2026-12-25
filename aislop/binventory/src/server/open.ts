import { mkdirSync } from 'node:fs';
import { openDirectory } from './directory.js';
import { openBucket } from './s3.js';
import type { StorageSettings } from './settings.js';
import { openSqlite } from './sqlite.js';

export const openFiles = (files: StorageSettings['files']) =>
  'bucket' in files ? openBucket(files.bucket) : openDirectory(files.directory);

export function openStorage({ directory, database, migrations, files }: StorageSettings) {
  mkdirSync(directory, { recursive: true });
  return { db: openSqlite(database, migrations), files: openFiles(files) };
}
