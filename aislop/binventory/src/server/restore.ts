import { existsSync, mkdirSync } from 'node:fs';
import { saveLocalFile } from './directory.js';
import { openFiles } from './open.js';
import { readStorageSettings } from './settings.js';

const key = process.argv[2];
if (!key?.startsWith('backups/')) throw new Error('Name the backup to restore, such as backups/2026-01-31.db');

const { directory, database, files } = readStorageSettings(process.env);
if (existsSync(database)) throw new Error(`${database} already exists. Stop binventory and move it away first.`);

const snapshot = await openFiles(files).get(key);
if (!snapshot) throw new Error(`${key} does not exist`);
mkdirSync(directory, { recursive: true });
await saveLocalFile(database, snapshot);
console.log(`restored ${key} to ${database}`);
