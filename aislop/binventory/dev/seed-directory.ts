import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readFirstUser, readSignInSettings } from '../src/server/settings.js';
import { openSqlite } from '../src/server/sqlite.js';
import { createFirstUser } from '../src/server/users.js';
import { seed } from './seed.js';

const directory = process.argv[2];
const signIn = readSignInSettings(process.env);
const firstUser = readFirstUser(process.env);
if (!directory || !firstUser || 'problems' in signIn) throw new Error('A directory and the sign-in settings are needed');

mkdirSync(directory, { recursive: true });
const db = openSqlite(join(directory, 'binventory.db'), 'migrations');
createFirstUser(db, firstUser, signIn.settings.providers[0]!.key);
seed(db);
db.close();
