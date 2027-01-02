import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { metricsExporter, metricsWriter } from './metrics.js';
import { Store } from './store.js';

const token = process.env['SUGAR_TOKEN'];
if (!token) {
  console.error('SUGAR_TOKEN must be set to a non-empty bearer token');
  process.exit(1);
}

const rawPort = process.env['PORT'] ?? '8080';
const port = Number(rawPort);
if (!/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`PORT must be an integer between 1 and 65535, got ${JSON.stringify(rawPort)}`);
  process.exit(1);
}

const hostname = process.env['HOST'] ?? '0.0.0.0';
const databaseFile = process.env['SUGAR_DB'] ?? 'data/sugar.sqlite';

const store = new Store(databaseFile);
const metrics = metricsWriter({ url: process.env['VM_URL'] });
const exporter = metricsExporter(store, metrics);
const app = createApp({ store, token, metrics, exporter });

const server = serve({ fetch: app.fetch, hostname, port }, (info) => {
  console.log(`sugar server on ${hostname}:${info.port}`);
  void exporter.drain();
});

const shutdown = () => {
  server.close(() => {
    store.close();
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
