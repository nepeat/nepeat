import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { metricsWriter } from './metrics.js';
import { Store } from './store.js';

const token = process.env['SUGAR_TOKEN'];
if (!token) {
  console.error('SUGAR_TOKEN must be set to a non-empty bearer token');
  process.exit(1);
}

const port = Number(process.env['PORT'] ?? 8080);
const hostname = process.env['HOST'] ?? '0.0.0.0';
const databaseFile = process.env['SUGAR_DB'] ?? 'data/sugar.sqlite';

const store = new Store(databaseFile);
const metrics = metricsWriter({ url: process.env['VM_URL'] });
const app = createApp({ store, token, metrics });

const server = serve({ fetch: app.fetch, hostname, port }, (info) => {
  console.log(`sugar server on ${hostname}:${info.port}`);
});

const shutdown = () => {
  server.close(() => {
    store.close();
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
