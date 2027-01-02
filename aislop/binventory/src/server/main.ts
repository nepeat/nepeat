import { setTimeout as sleep } from 'node:timers/promises';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { keepAssets } from './assets.js';
import { expireAuthorizations } from './assistant-oauth.js';
import { describeClaude, openClaude, readClaudeSettings } from './claude.js';
import { inHousehold, openHouseholds } from './households.js';
import { keyInvites } from './invites.js';
import { forgetDismissed } from './invoices.js';
import { createMetrics } from './metrics.js';
import { openDatabase, openFiles } from './open.js';
import { papersApp, readPapersSettings, readPapersUrl, trustCluster } from './papers.js';
import { recoverFiles } from './pending-files.js';
import { createScriptRunner } from './script-runner.js';
import { readFirstUser, readSignInSettings, readStorageSettings } from './settings.js';
import { recheckLogins } from './login-checks.js';
import { sweepLogins } from './sign-in-scope.js';
import { closeSockets, createSocketServer } from './sockets.js';
import { DatabaseUnavailable } from './storage.js';
import { createFirstUser, hasUsers } from './users.js';

const STOP_SECONDS = 10;
const RETRY_SECONDS = 2;
const SITE = 'dist/client';
const KEEP_ASSETS_EVERY_HOURS = 12;
const KEEP_ASSETS_WAIT_SECONDS = 10;

const hostname = process.env['HOST'] || '127.0.0.1';
const storage = readStorageSettings(process.env);
const db = openDatabase(storage.database);
const metrics = createMetrics(db, process.env['COMMIT'] || undefined);

const signIn = readSignInSettings(process.env);
if ('problems' in signIn) {
  console.error(`Every request will be refused until sign-in is configured: ${signIn.problems.join(', ')}`);
}

const claude = readClaudeSettings(process.env);
console.log(describeClaude(claude));

const files = openFiles(storage.files);

async function tryKeepingAssets() {
  let hours = KEEP_ASSETS_EVERY_HOURS;
  try {
    await keepAssets(metrics.watchFiles(files), SITE);
  } catch {
    console.error('The files of this version could not be saved for its open pages. Trying again in a minute.');
    hours = 1 / 60;
  }
  setTimeout(() => void tryKeepingAssets(), hours * 60 * 60 * 1000).unref();
}
// Before the first request, because the old version still answers during an update and is asked for these files too.
await Promise.race([tryKeepingAssets(), sleep(KEEP_ASSETS_WAIT_SECONDS * 1000)]);

const app = createApp({
  db,
  files,
  metrics,
  runner: createScriptRunner(),
  site: SITE,
  splash: 'dist/splash',
  signIn: 'settings' in signIn ? signIn.settings : null,
  claude: 'settings' in claude ? openClaude(claude.settings, db) : null,
  allowNewHouseholds: process.env['ALLOW_NEW_HOUSEHOLDS'] === 'true',
  papersUrl: readPapersUrl(process.env),
});

const papers = readPapersSettings(process.env);
const fromPapers = papers && 'settings' in signIn
  ? papersApp({ db, files, metrics, providers: signIn.settings.providers, verify: trustCluster(papers) }) : null;

let stopping = false;
const sockets = createSocketServer();

const listen = (name: string, answer: typeof metrics.app.fetch, port: number, websocket?: { server: typeof sockets }) => {
  const fetch: typeof answer = async (...request) => {
    const response = await answer(...request);
    if (stopping) response.headers.set('connection', 'close');
    return response;
  };
  return serve({ fetch, hostname, port, ...(websocket && { websocket }) }, () => console.log(`${name} on ${hostname}:${port}`));
};

const servers = [
  listen('binventory', app.fetch, Number(process.env['PORT'] || 8080), { server: sockets }),
  listen('metrics', metrics.app.fetch, Number(process.env['METRICS_PORT'] || 9090)),
  ...(fromPapers ? [listen('invoices of papers', fromPapers.fetch, Number(process.env['PAPERS_PORT'] || 8081))] : []),
];

async function stop() {
  stopping = true;
  const dropConnections = () => servers.forEach((server) => 'closeAllConnections' in server && server.closeAllConnections());
  setTimeout(dropConnections, STOP_SECONDS * 1000).unref();
  closeSockets(sockets);
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  await db.close();
  console.log('binventory stopped');
  process.exit(0);
}
const onSignal = () => {
  stop().catch(() => {
    console.error('Could not shut down binventory cleanly.');
    process.exit(1);
  });
};
process.once('SIGINT', onSignal);
process.once('SIGTERM', onSignal);

async function prepareUsers() {
  if ((await hasUsers(db)) || 'problems' in signIn) return;
  const firstUser = readFirstUser(process.env);
  if (firstUser) await createFirstUser(db, firstUser, signIn.settings.providers[0]!.key);
  else console.error('Nobody can sign in yet. Set FIRST_USER and FIRST_USER_EMAILS and restart.');
}

async function waitForDatabase(work: () => Promise<void>) {
  for (;;) {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof DatabaseUnavailable)) throw error;
      console.error(`${error.message}. Trying again.`);
      await sleep(RETRY_SECONDS * 1000);
    }
  }
}
await waitForDatabase(prepareUsers);
console.log(`the ${db.kind} database is ready`);

async function hourlyMaintenance() {
  try {
    for (const id of await openHouseholds(db)) {
      await inHousehold(id, () => forgetDismissed(db, metrics.watchFiles(files))).catch(() => {
        console.error('Could not remove dismissed invoices. Will retry.');
      });
      await inHousehold(id, () => recoverFiles(db, metrics.watchFiles(files))).catch(() => {
        console.error('Could not check for interrupted attachment changes. Will retry.');
      });
    }
  } catch {
    console.error('Could not list spaces for attachment checks. Will retry.');
  }
  try {
    await db.transaction(expireAuthorizations);
    await db.transaction(sweepLogins);
  } catch {
    console.error('Could not expire assistant registrations. Will retry.');
  }
  if ('settings' in signIn) {
    const { clientSecret } = signIn.settings.providers[0]!;
    await db.transaction((tx) => keyInvites(tx, clientSecret)).catch(() => {
      console.error('Could not store the codes of earlier invites with a key. Will retry.');
    });
  }
  if (!stopping) setTimeout(() => void hourlyMaintenance(), 60 * 60 * 1000).unref();
}
void hourlyMaintenance();

async function askProviders() {
  if ('settings' in signIn) await recheckLogins(db, signIn.settings).catch(() => console.error('Could not ask the sign-in services about their people. Will retry.'));
  if (!stopping) setTimeout(() => void askProviders(), 60 * 1000).unref();
}
void askProviders();
