import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openSqlite } from '../src/server/sqlite.js';
import { seed } from './seed.js';

const directory = process.argv[2];
if (!directory) throw new Error('Name the data directory to fill');
mkdirSync(directory, { recursive: true });
const db = openSqlite(join(directory, 'binventory.db'), 'migrations');
seed(db);
db.close();
