import { serve } from '@hono/node-server';
import { createApp, VERSION } from './app.js';
import { Auth, DEVICE_TOKEN_DAYS_MAX, type OidcSettings } from './auth.js';
import { createMetricsApp, metricsExporter, metricsWriter } from './metrics.js';
import { BOOTSTRAP_USER_ID, Store } from './store.js';

const env = process.env;
const token = env['SUGAR_TOKEN']?.trim() || undefined;

function readOidc(): OidcSettings | undefined {
  const issuer = env['OIDC_ISSUER']?.trim();
  const clientId = env['OIDC_CLIENT_ID']?.trim();
  const clientSecret = env['OIDC_CLIENT_SECRET']?.trim();
  const publicUrl = env['PUBLIC_URL']?.trim();
  if (!issuer && !clientId && !clientSecret) return undefined;
  if (!issuer || !clientId || !clientSecret) {
    console.error('OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET must all be set together');
    process.exit(1);
  }
  if (!publicUrl) {
    console.error('PUBLIC_URL must be set when OIDC sign-in is configured (e.g. https://sugar.owo.me)');
    process.exit(1);
  }
  const allowedEmails = (env['FIRST_USER_EMAILS'] ?? '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter((email) => email.includes('@'));
  return {
    issuer,
    clientId,
    clientSecret,
    publicUrl,
    trustEmails: env['OIDC_TRUST_EMAILS'] === '1' || env['OIDC_TRUST_EMAILS'] === 'true',
    allowedEmails,
    firstUserName: env['FIRST_USER']?.trim() || undefined,
    deviceTokenDays: readDeviceTokenDays(env['SUGAR_DEVICE_TOKEN_DAYS']),
  };
}

function readDeviceTokenDays(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const days = Number(raw);
  if (!/^\d+$/.test(raw.trim()) || !Number.isInteger(days) || days < 1 || days > DEVICE_TOKEN_DAYS_MAX) {
    console.error(`SUGAR_DEVICE_TOKEN_DAYS must be an integer between 1 and ${DEVICE_TOKEN_DAYS_MAX}, got ${JSON.stringify(raw)}`);
    process.exit(1);
  }
  return days;
}

if (!token) {
  const oidcConfigured = Boolean(env['OIDC_ISSUER'] || env['OIDC_CLIENT_ID'] || env['OIDC_CLIENT_SECRET']);
  if (!oidcConfigured) {
    console.error('Set SUGAR_TOKEN (legacy household bearer token for scripts) and/or OIDC_ISSUER/OIDC_CLIENT_ID/OIDC_CLIENT_SECRET');
    process.exit(1);
  }
}

const rawPort = env['PORT'] ?? '8080';
const port = Number(rawPort);
if (!/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`PORT must be an integer between 1 and 65535, got ${JSON.stringify(rawPort)}`);
  process.exit(1);
}

const hostname = env['HOST'] ?? '0.0.0.0';
const databaseFile = env['SUGAR_DB'] ?? 'data/sugar.sqlite';

const oidc = readOidc();
const store = new Store(databaseFile);
store.ensureBootstrapUser(Math.floor(Date.now() / 1000));
if (!token) {
  // No legacy token: the bootstrap user is only a migration anchor and cannot be used with a bearer token.
  // It still exists so the first OIDC admin can claim its sensors and readings.
  console.warn(`SUGAR_TOKEN is not set; the legacy ${BOOTSTRAP_USER_ID} bearer token is disabled and sign-in is OIDC only`);
}
const auth = new Auth({ store, legacyToken: token, oidc, now: () => Math.floor(Date.now() / 1000) });
const metrics = metricsWriter({ url: env['VM_URL'] });
const exporter = metricsExporter(store, metrics);
const app = createApp({ store, auth, metrics, exporter });

const server = serve({ fetch: app.fetch, hostname, port }, (info) => {
  console.log(`sugar server on ${hostname}:${info.port}`);
  void exporter.drain();
});

// The scrape endpoint has no sign-in, so it listens on its own port that the Service does not
// publish; only vmagent reaches it (VMPodScrape + NetworkPolicy).
const rawMetricsPort = env['METRICS_PORT'];
let metricsServer: { close: (callback?: (error?: Error) => void) => void } | null = null;
if (rawMetricsPort !== undefined && rawMetricsPort !== '') {
  const metricsPort = Number(rawMetricsPort);
  if (!/^\d+$/.test(rawMetricsPort) || !Number.isInteger(metricsPort) || metricsPort < 1 || metricsPort > 65535 || metricsPort === port) {
    console.error(`METRICS_PORT must be an integer between 1 and 65535 and differ from PORT, got ${JSON.stringify(rawMetricsPort)}`);
    process.exit(1);
  }
  const metricsApp = createMetricsApp({ store, now: () => Math.floor(Date.now() / 1000), version: VERSION });
  metricsServer = serve({ fetch: metricsApp.fetch, hostname, port: metricsPort }, (info) => {
    console.log(`sugar metrics on ${hostname}:${info.port}`);
  });
}

const shutdown = () => {
  server.close(() => {
    if (metricsServer) metricsServer.close();
    store.close();
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
