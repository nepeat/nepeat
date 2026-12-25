import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openDirectory } from './directory.js';
import { openPostgres } from './postgres.js';
import { openBucket } from './s3.js';
import type { StorageSettings } from './settings.js';
import { openSqlite, type SqliteDatabase } from './sqlite.js';
import type { Database } from './storage.js';

export const openFiles = (files: StorageSettings['files']) =>
  'bucket' in files ? openBucket(files.bucket) : openDirectory(files.directory);

export const sqlitePath = (directory: string) => join(directory, 'binventory.db');

export function openSqliteIn(directory: string): SqliteDatabase {
  mkdirSync(directory, { recursive: true });
  return openSqlite(sqlitePath(directory), resolve('migrations/sqlite'));
}

export const openDatabase = (database: StorageSettings['database']): Database =>
  'url' in database ? openPostgres(database.url, resolve('migrations/postgres')) : openSqliteIn(database.directory);
