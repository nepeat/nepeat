import { Hono, type MiddlewareHandler } from 'hono';
import { matchedRoutes } from 'hono/route';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from '@prometheus-io/client';
import { version } from '../../package.json';
import { GONE_STATES, ITEM_TYPES, PLACE_TYPES } from '../shared/types.js';
import { CLAUDE_FAILURES, type ClaudeFailure } from './claude.js';
import { inHousehold, openHouseholds } from './households.js';
import type { Database, FileStore } from './storage.js';

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const DATABASE_SIZE = {
  sqlite: 'SELECT page_count * page_size AS size FROM pragma_page_count(), pragma_page_size()',
  postgres: 'SELECT pg_database_size(current_database()) AS size',
};
const PLACE_STATES = ['active', 'unverified', 'lost'];
const ITEM_STATES = [...PLACE_STATES, 'in_use', 'for_sale', ...GONE_STATES];

const SIGN_IN_FAILURES = ['expired', 'invalid', 'login_taken', 'not_allowed', 'other_session', 'provider', 'too_many'] as const;
export type SignInFailure = (typeof SIGN_IN_FAILURES)[number];

/** What is measured of the process. Only once, because its timers never stop. */
let ofProcess: Registry | undefined;
function measureProcess(): Registry {
  if (!ofProcess) collectDefaultMetrics({ register: (ofProcess = new Registry()) });
  return ofProcess;
}

export function createMetrics(db: Database, commit = 'unknown') {
  const registry = new Registry();
  const registers = [registry];

  new Gauge({
    name: 'binventory_build_info',
    help: 'Version and commit of the running build',
    labelNames: ['version', 'commit'],
    registers,
  }).set({ version, commit }, 1);

  const requests = new Counter({
    name: 'binventory_http_requests_total',
    help: 'HTTP requests answered',
    labelNames: ['method', 'route', 'status'],
    registers,
  });
  const durations = new Histogram({
    name: 'binventory_http_request_duration_seconds',
    help: 'Time until the response was ready to send',
    labelNames: ['method', 'route', 'status'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers,
  });
  const signInFailures = new Counter({
    name: 'binventory_sign_in_failures_total',
    help: 'Sign-ins that were refused',
    labelNames: ['reason'],
    registers,
  });
  for (const reason of SIGN_IN_FAILURES) signInFailures.inc({ reason }, 0);

  const fileStoreErrors = new Counter({
    name: 'binventory_file_store_errors_total',
    help: 'Failed calls to the file store',
    labelNames: ['operation'],
    registers,
  });
  for (const operation of ['put', 'get', 'delete', 'list']) fileStoreErrors.inc({ operation }, 0);

  const aiCalls = new Counter({
    name: 'binventory_ai_calls_total',
    help: 'Calls to the AI service by result, where anything but ok is a failure',
    labelNames: ['result'],
    registers,
  });
  for (const result of ['ok', ...CLAUDE_FAILURES]) aiCalls.inc({ result }, 0);
  const aiDurations = new Histogram({
    name: 'binventory_ai_call_duration_seconds',
    help: 'Time until the AI service answered or failed',
    buckets: [0.5, 1, 2.5, 5, 10, 20, 45, 60],
    registers,
  });

  new Gauge({
    name: 'binventory_database_up',
    help: 'Whether the database answers',
    registers,
    async collect() {
      this.set(await db.first('SELECT 1').then(() => 1, () => 0));
    },
  });
  new Gauge({
    name: 'binventory_database_size_bytes',
    help: 'Size of the database',
    registers,
    async collect() {
      const row = await db.first<{ size: number }>(DATABASE_SIZE[db.kind]).catch(() => undefined);
      if (row) this.set(row.size);
      else this.remove();
    },
  });
  if (db.kind === 'sqlite') {
    new Gauge({
      name: 'binventory_last_backup_timestamp_seconds',
      help: 'Time of the last successful backup, or 0 before the first one',
      registers,
      async collect() {
        const row = await db.first<{ at: number | null }>('SELECT MAX(at) AS at FROM backups').catch(() => undefined);
        if (row) this.set((row.at ?? 0) / 1000);
        else this.remove();
      },
    });
  }

  const countThings = (name: string, help: string, types: readonly string[], states: readonly string[]) =>
    new Gauge({
      name,
      help,
      labelNames: ['type', 'state'],
      registers,
      async collect() {
        const totals = (id: number) => inHousehold(id, () => db.all<{ type: string; state: string; total: number }>(
          `SELECT type,
                  CASE WHEN misses = 1 THEN 'unverified' WHEN misses > 1 THEN 'lost'
                       WHEN state = 'stored' THEN 'active' ELSE state END AS state,
                  COUNT(*) AS total
           FROM things
           WHERE removed_at IS NULL AND type IN (${types.map(() => '?').join(', ')})
           GROUP BY 1, 2`,
          ...types,
        ));
        const counted = await openHouseholds(db).then((ids) => Promise.all(ids.map(totals))).catch(() => null);
        this.reset();
        if (!counted) return;
        for (const type of types) for (const state of states) this.set({ type, state }, 0);
        for (const { type, state, total } of counted.flat()) this.inc({ type, state }, total);
      },
    });
  countThings('binventory_bins', 'Locations and bins by state', PLACE_TYPES, PLACE_STATES);
  countThings('binventory_items', 'Assets and consumables by state', ITEM_TYPES, ITEM_STATES);

  const measureRequests: MiddlewareHandler = async (c, next) => {
    const start = performance.now();
    await next();
    const labels = {
      method: METHODS.has(c.req.method) ? c.req.method : 'other',
      route: matchedRoutes(c).find((route) => route.method !== 'ALL')?.path ?? 'none',
      status: c.res.status,
    };
    requests.inc(labels);
    durations.observe(labels, (performance.now() - start) / 1000);
  };

  const watchFiles = (files: FileStore): FileStore => {
    const watch = <T>(operation: string, call: Promise<T>) =>
      call.catch((error: unknown) => {
        fileStoreErrors.inc({ operation });
        throw error;
      });
    return {
      put: (key, file) => watch('put', files.put(key, file)),
      get: (key) => watch('get', files.get(key)),
      delete: (key) => watch('delete', files.delete(key)),
      list: (folder) => watch('list', files.list(folder)),
    };
  };

  const all = Registry.merge([registry, measureProcess()]);
  const app = new Hono();
  app.get('/metrics', async (c) => c.body(await all.metrics(), 200, { 'content-type': all.contentType }));

  return {
    app,
    measureRequests,
    watchFiles,
    signInFailed: (reason: SignInFailure) => signInFailures.inc({ reason }),
    aiCalled: (result: ClaudeFailure | 'ok', seconds: number) => {
      aiCalls.inc({ result });
      aiDurations.observe(seconds);
    },
  };
}

export type Metrics = ReturnType<typeof createMetrics>;
