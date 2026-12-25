import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { describeClaude, openClaude, readClaudeSettings } from './claude.js';
import { createMetrics } from './metrics.js';
import { openStorage } from './open.js';
import { readFirstUser, readSignInSettings, readStorageSettings } from './settings.js';
import { createFirstUser, hasUsers } from './users.js';

const STOP_SECONDS = 10;

const hostname = process.env['HOST'] || '127.0.0.1';
const { db, files } = openStorage(readStorageSettings(process.env));
const metrics = createMetrics(db, process.env['COMMIT'] || undefined);

const signIn = readSignInSettings(process.env);
if ('problems' in signIn) {
  console.error(`Every request will be refused until sign-in is configured: ${signIn.problems.join(', ')}`);
} else if (!hasUsers(db)) {
  const firstUser = readFirstUser(process.env);
  if (firstUser) createFirstUser(db, firstUser, signIn.settings.providers[0]!.key);
  else console.error('Nobody can sign in yet. Set FIRST_USER and FIRST_USER_EMAILS and restart.');
}

const claude = readClaudeSettings(process.env);
console.log(describeClaude(claude));

const app = createApp({
  db,
  files,
  metrics,
  site: 'dist/client',
  signIn: 'settings' in signIn ? signIn.settings : null,
  claude: 'settings' in claude ? openClaude(claude.settings) : null,
});

const listen = (name: string, fetch: typeof app.fetch, port: number) =>
  serve({ fetch, hostname, port }, () => console.log(`${name} on ${hostname}:${port}`));

const servers = [
  listen('binventory', app.fetch, Number(process.env['PORT'] || 8080)),
  listen('metrics', metrics.app.fetch, Number(process.env['METRICS_PORT'] || 9090)),
];

async function stop() {
  const dropConnections = () => servers.forEach((server) => 'closeAllConnections' in server && server.closeAllConnections());
  setTimeout(dropConnections, STOP_SECONDS * 1000).unref();
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  db.close();
  console.log('binventory stopped');
  process.exit(0);
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
