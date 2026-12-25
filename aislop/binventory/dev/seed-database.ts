import { openDatabase } from '../src/server/open.js';
import { readDatabaseSettings, readFirstUser, readSignInSettings } from '../src/server/settings.js';
import { createFirstUser } from '../src/server/users.js';
import { seed } from './seed.js';

const signIn = readSignInSettings(process.env);
const firstUser = readFirstUser(process.env);
if (!firstUser || 'problems' in signIn) throw new Error('The sign-in settings are needed');

const db = openDatabase(readDatabaseSettings(process.env));
await createFirstUser(db, firstUser, signIn.settings.providers[0]!.key);
await seed(db);
await db.close();
