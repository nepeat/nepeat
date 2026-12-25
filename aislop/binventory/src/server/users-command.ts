import { openSqlite } from './sqlite.js';
import { readSignInSettings, readStorageSettings } from './settings.js';
import { approveEmail, describeAccount, listUserIds, removeLogin } from './users.js';

const USAGE = `Usage:
  users.js list
  users.js approve <user> <email> [provider]
  users.js remove-login <number>`;

const signIn = readSignInSettings(process.env);
if ('problems' in signIn) throw new Error(signIn.problems.join(', '));
const { providers } = signIn.settings;
const { database, migrations } = readStorageSettings(process.env);
const db = openSqlite(database, migrations);

function list() {
  for (const id of listUserIds(db)) {
    const { name, logins, approved } = describeAccount(db, id, providers);
    console.log(name);
    for (const login of logins) {
      const used = new Date(login.lastUsedAt).toISOString();
      console.log(`  login ${login.id}: ${login.provider}, ${login.email}, last used ${used}`);
    }
    for (const { provider, email } of approved) console.log(`  approved, not used yet: ${provider}, ${email}`);
  }
}

function approve(user: string, email: string, id = 'main') {
  const provider = providers.find((candidate) => candidate.id === id);
  if (!provider) throw new Error(`Unknown provider ${id}. Known: ${providers.map((known) => known.id).join(', ')}`);
  if (!email.includes('@')) throw new Error(`${email} is not an email address`);
  approveEmail(db, user, email, provider.key);
}

const [command, ...values] = process.argv.slice(2);
try {
  if (command === 'approve' && values[0] && values[1]) approve(values[0], values[1], values[2]);
  else if (command === 'remove-login' && Number(values[0])) removeLogin(db, Number(values[0]), { providers });
  else if (command !== 'list') throw new Error(USAGE);
  list();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  db.close();
}
