import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createApp } from '../src/server/app.js';
import { openClaude } from '../src/server/claude.js';
import { openDirectory } from '../src/server/directory.js';
import { createMetrics } from '../src/server/metrics.js';
import { openDatabase } from '../src/server/open.js';
import { createSocketServer } from '../src/server/print-routes.js';
import { createScriptRunner } from '../src/server/script-runner.js';
import { readDatabaseSettings, type Provider } from '../src/server/settings.js';
import { createFirstUser } from '../src/server/users.js';
import { createTestClaude, EMPTY_ANSWER, EMPTY_RECEIPT, isAboutReceipt, reply, TEST_KEY } from './claude.js';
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

const db = openDatabase(readDatabaseSettings(process.env));
await createFirstUser(db, { name: 'demo', emails: ['demo@example.com'] }, provider.key);
await seed(db);

const idp = await createTestIdp({
  issuer: provider.issuer,
  clientId: provider.clientId,
  clientSecret: provider.clientSecret,
  redirectUri: publicUrl + provider.callback,
  accounts: DEMO_ACCOUNTS,
});
const testClaude = createTestClaude(async (request) => {
  await new Promise((resolve) => setTimeout(resolve, 1500));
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
        { description: 'Example NC-2 network card 0ABCDE', numbers: ['0ABCDE'], quantity: 4, unitPrice: null, lineTotal: 320 },
        { description: 'Mounting screws, bag of 50', numbers: [], quantity: 2, unitPrice: 3.5, lineTotal: 7 },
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
});
const app = createApp({
  db,
  files: openDirectory('.data'),
  metrics: createMetrics(db),
  runner: createScriptRunner(),
  site: 'dist/client',
  signIn: { publicUrl, providers: [provider] },
  signInFetch: async (url, options) => idp.app.request(url, options as RequestInit),
  claude,
});

const root = new Hono();
root.all('/test-idp/*', (c) => idp.app.fetch(c.req.raw));
root.route('/test-claude', testClaude.app);
root.all('*', (c) => app.fetch(c.req.raw, c.env));
const websocket = { server: createSocketServer() };
serve({ fetch: root.fetch, hostname: '127.0.0.1', port, websocket }, () => console.log(`binventory: ${publicUrl}`));
