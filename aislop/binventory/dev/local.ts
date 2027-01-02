import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createApp } from '../src/server/app.js';
import { openClaude } from '../src/server/claude.js';
import { openDirectory } from '../src/server/directory.js';
import { startHousehold } from '../src/server/households.js';
import { createMetrics } from '../src/server/metrics.js';
import { openDatabase } from '../src/server/open.js';
import { createScriptRunner } from '../src/server/script-runner.js';
import { papersApp, trustCluster } from '../src/server/papers.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { readDatabaseSettings, type Provider } from '../src/server/settings.js';
import { createSocketServer } from '../src/server/sockets.js';
import { approveEmail, createFirstUser, recognizeLogin } from '../src/server/users.js';
import { createTestClaude, EMPTY_ANSWER, EMPTY_RECEIPT, isAboutReceipt, reply, TEST_KEY } from './claude.js';
import { createTestCluster, PAPERS_ACCOUNT } from './cluster.js';
import { freePort, startDatabase, stopDatabase } from './database.js';
import { createTestIdp, DEMO_ACCOUNTS } from './idp.js';
import { seed } from './seed.js';

const HELP = `A local copy of the app with invented data.

  pnpm exec tsx dev/local.ts up [--postgres]   build it, start it signed in, and print its address
  pnpm exec tsx dev/local.ts up --households  two signed-in addresses on one PostgreSQL database
  pnpm exec tsx dev/local.ts down              stop it and delete its data

It keeps its data in a temporary directory, in SQLite, or in a PostgreSQL of its own: in a
container or, without Docker, the one installed on this computer.
Claude and Google are replaced by the ones in dev/. pnpm dev is the same with a sign-in page.`;

export interface LocalOptions {
  /** 0 takes a free one. */
  port?: number;
  /** Where the database settings come from. */
  env?: Record<string, string | undefined>;
  /** For the photos and receipts. */
  files: string;
  site?: string;
  splash?: string;
  /** Every request counts as signed in. */
  signedIn?: boolean;
  secondHome?: boolean;
  /** Offers a second sign-in service, which only has its buttons. */
  secondSignIn?: boolean;
  /** Takes invoices as from papers too, from a cluster that is pretended. The person of papers has the login of the demo. */
  papers?: { url: string; issuer?: string };
  /** How long the pretended Claude thinks, in milliseconds. */
  thinking?: number;
}

export async function startLocal(options: LocalOptions) {
  const port = options.port || (await freePort());
  const publicUrl = `http://127.0.0.1:${port}`;
  const provider: Provider = {
    id: 'main',
    name: 'Test sign-in',
    issuer: `${publicUrl}/test-idp`,
    key: `${publicUrl}/test-idp`,
    clientId: 'binventory',
    clientSecret: 'local',
    callback: '/auth/callback',
  };
  const second: Provider = {
    ...provider, id: 'authentik', name: 'Authentik', issuer: `${publicUrl}/test-authentik`, key: `${publicUrl}/test-authentik`, callback: '/auth/callback/authentik',
  };

  const db = openDatabase(readDatabaseSettings(options.env ?? process.env));
  const email = options.secondHome ? 'friend@example.com' : 'demo@example.com';
  if (options.secondHome) {
    const row = await db.first<{ id: number }>("INSERT INTO users (name, created_at) VALUES ('friend', ?) RETURNING id", Date.now());
    await startHousehold(db, 'Elm Street', row!.id);
    await approveEmail(db, 'friend', email, provider.key);
  } else {
    await createFirstUser(db, { name: 'demo', emails: [email] }, provider.key);
    await seed(db);
  }

  const idp = await createTestIdp({
    issuer: provider.issuer,
    clientId: provider.clientId,
    clientSecret: provider.clientSecret,
    redirectUri: publicUrl + provider.callback,
    accounts: DEMO_ACCOUNTS,
  });
  const testClaude = createTestClaude(async (request) => {
    await new Promise((resolve) => setTimeout(resolve, options.thinking ?? 1500));
    if (isAboutReceipt(request)) {
      return reply({
        ...EMPTY_RECEIPT,
        seller: 'example-surplus',
        orderNumber: '00-24680-13579',
        purchaseDate: '2025-06-02',
        paymentDate: '2025-06-03',
        shippingAddress: 'Sam Sample\n1 Invented Street\nSampletown',
        currency: 'EUR',
        lines: [
          { description: 'Example NC-2 network card 0ABCDE', quantity: 4, unitPrice: null, lineTotal: 320 },
          { description: 'Mounting screws, bag of 50', quantity: 2, unitPrice: 3.5, lineTotal: 7 },
        ],
        tax: 32.7,
        shipping: 15,
        fees: [{ name: 'Handling', amount: 4.5 }, { name: 'Coupon', amount: -10 }],
        total: 369.2,
      });
    }
    return reply({
      ...EMPTY_ANSWER,
      name: 'Cordless drill',
      description: 'Yellow 20 V drill with a keyless chuck.',
      vendor: 'Example Tools',
      model: 'ET-771',
      serialNumber: '0012345-AB',
      partNumbers: ['ET-771-KIT'],
      kind: 'asset',
    });
  });
  const claude = openClaude({
    baseUrl: `${publicUrl}/test-claude`,
    model: 'claude-haiku-5-5',
    receiptModel: 'claude-sonnet-5-6',
    signIn: { apiKey: TEST_KEY },
  }, db);
  const runner = createScriptRunner();
  const settings = {
    db,
    files: openDirectory(options.files),
    metrics: createMetrics(db),
    runner,
    splash: options.splash ?? 'dist/splash',
    signIn: { publicUrl, households: { key: randomBytes(32), privateHosts: [] }, providers: options.secondSignIn ? [{ ...provider, name: 'Google' }, second] : [provider] },
    signInFetch: async (url: string, init?: object) => idp.app.request(url, init as RequestInit),
    claude,
  };
  const papersUrl = options.papers?.url;
  let app = createApp({ ...settings, site: options.site ?? 'dist/client', papersUrl });
  const cluster = options.papers && await createTestCluster(`${publicUrl}/test-cluster`);
  const issuer = options.papers?.issuer;
  const fromPapers = cluster && papersApp({
    db, files: settings.files, metrics: settings.metrics,
    providers: issuer ? [{ ...provider, issuer, key: issuer.replace(/\/+$/, '') }] : [provider],
    verify: trustCluster({ account: PAPERS_ACCOUNT, cluster: `${publicUrl}/test-cluster` }),
  });

  let cookie: string | undefined;
  if (options.signedIn) {
    const identity = { subject: createHash('sha256').update(email).digest('hex'), email, verified: true };
    cookie = sessionCookie(await createSession(db, (await recognizeLogin(db, provider.key, identity))!));
  }

  const root = new Hono();
  root.all('/test-idp/*', (c) => idp.app.fetch(c.req.raw));
  root.route('/test-claude', testClaude.app);
  if (cluster) root.route('/test-cluster', cluster.app);
  root.all('*', (c) => {
    if (!cookie) return app.fetch(c.req.raw, c.env);
    const headers = new Headers(c.req.raw.headers);
    headers.set('cookie', cookie);
    return app.fetch(new Request(c.req.raw, { headers }), c.env);
  });
  const websocket = { server: createSocketServer() };
  const server = await new Promise<ReturnType<typeof serve>>((done) => {
    const started = serve({ fetch: root.fetch, hostname: '127.0.0.1', port, websocket }, () => done(started));
  });
  const papersPort = fromPapers && await freePort();
  const papersServer = fromPapers && serve({ fetch: fromPapers.fetch, hostname: '127.0.0.1', port: papersPort! });
  return {
    db,
    url: publicUrl,
    ...(cluster && { papers: { url: `http://127.0.0.1:${papersPort}`, cluster } }),
    /** Puts another build of the pages in place of this one. */
    show: (site: string, splash = settings.splash) => {
      app = createApp({ ...settings, site, splash, papersUrl });
    },
    close: async () => {
      papersServer?.close();
      if ('closeAllConnections' in server) server.closeAllConnections();
      await new Promise((done) => server.close(done));
      await runner.close();
      await db.close();
    },
  };
}

const NOTE = '.data/local.json';

function down(): void {
  if (!existsSync(NOTE)) return;
  const { pid, directory, database } = JSON.parse(readFileSync(NOTE, 'utf8')) as { pid: number; directory: string; database: string };
  try {
    process.kill(pid);
  } catch {}
  if (database) stopDatabase(database);
  rmSync(directory, { recursive: true, force: true });
  rmSync(NOTE);
}

async function up(postgres: boolean, households: boolean): Promise<void> {
  down();
  const directory = mkdtempSync(join(tmpdir(), 'binventory-local-'));
  const port = await freePort();
  const database = postgres ? `binventory-local-${port}` : '';
  const env: Record<string, string> = { DATA_DIR: directory, DATABASE_URL: '', LOCAL_PORT: String(port), LOCAL_HOUSEHOLDS: households ? '2' : '1' };
  if (database) env['DATABASE_URL'] = await startDatabase(database);
  const vite = (...args: string[]) => execFileSync('node_modules/.bin/vite', ['build', '--logLevel', 'error', ...args]);
  vite('--outDir', join(directory, 'client'));
  vite('--config', 'vite.splash.config.ts', '--outDir', join(directory, 'splash'));
  mkdirSync('.data', { recursive: true });
  const log = openSync(join(directory, 'log'), 'w');
  const child = spawn('node_modules/.bin/tsx', ['dev/local.ts', 'serve', directory], { detached: true, stdio: ['ignore', log, log], env: { ...process.env, ...env } });
  child.unref();
  writeFileSync(NOTE, JSON.stringify({ pid: child.pid, directory, database }));
  for (let tries = 0; tries < 100; tries++) {
    const addresses = readFileSync(join(directory, 'log'), 'utf8').match(/^http:\/\/127\.0\.0\.1:\d+$/gm);
    if (addresses?.length === (households ? 2 : 1)) {
      console.log(`${addresses[0]}  signed in as demo, ${postgres ? env['DATABASE_URL'] : 'SQLite'}, log in ${directory}/log`);
      if (households) console.log(`${addresses[1]}  signed in as friend, Elm Street`);
      return;
    }
    await new Promise((next) => setTimeout(next, 100));
  }
  console.log(readFileSync(join(directory, 'log'), 'utf8').slice(0, 2000));
  down();
  process.exitCode = 1;
}

if (process.argv[1]?.endsWith('dev/local.ts')) {
  const [what, directory] = process.argv.slice(2);
  const households = process.argv.includes('--households');
  if (what === 'up') await up(households || process.argv.includes('--postgres'), households);
  else if (what === 'down') down();
  else if (what === 'serve') {
    const port = Number(process.env['LOCAL_PORT']);
    const options = { files: directory!, site: join(directory!, 'client'), splash: join(directory!, 'splash'), signedIn: true };
    console.log((await startLocal({ ...options, port })).url);
    if (process.env['LOCAL_HOUSEHOLDS'] === '2') console.log((await startLocal({ ...options, secondHome: true })).url);
  } else console.log(HELP);
}
