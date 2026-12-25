import { mkdirSync } from 'node:fs';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createApp } from '../src/server/app.js';
import { openDirectory } from '../src/server/directory.js';
import { createMetrics } from '../src/server/metrics.js';
import type { Provider } from '../src/server/settings.js';
import { openSqlite } from '../src/server/sqlite.js';
import { createFirstUser } from '../src/server/users.js';
import { createTestIdp, DEMO_ACCOUNTS } from './idp.js';
import { seed } from './seed.js';

const port = Number(process.env['PORT'] || 8791);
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

mkdirSync('.data', { recursive: true });
const db = openSqlite('.data/binventory.db', 'migrations');
createFirstUser(db, { name: 'demo', emails: ['demo@example.com'] }, provider.key);
seed(db);

const idp = await createTestIdp({
  issuer: provider.issuer,
  clientId: provider.clientId,
  clientSecret: provider.clientSecret,
  redirectUri: publicUrl + provider.callback,
  accounts: DEMO_ACCOUNTS,
});
const app = createApp({
  db,
  files: openDirectory('.data'),
  metrics: createMetrics(db),
  site: 'dist/client',
  signIn: { publicUrl, providers: [provider] },
  signInFetch: async (url, options) => idp.app.request(url, options as RequestInit),
});

const root = new Hono();
root.all('/test-idp/*', (c) => idp.app.fetch(c.req.raw));
root.all('*', (c) => app.fetch(c.req.raw));
serve({ fetch: root.fetch, hostname: '127.0.0.1', port }, () => console.log(`binventory: ${publicUrl}`));
