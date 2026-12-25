import { serveStatic } from '@hono/node-server/serve-static';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import type { CustomFetch } from 'openid-client';
import type { Overview, OwnAccount, Session, ThingDetail } from '../shared/types.js';
import {
  countInput,
  liquidateInput,
  moveInput,
  pickInput,
  productInput,
  restockInput,
  thingInput,
  thingPatch,
} from '../shared/inputs.js';
import { readSample, scriptInput, trialInput, type Trial } from '../shared/scripts.js';
import { FILE_KINDS, LISTS } from '../shared/types.js';
import type { Claude } from './claude.js';
import { codeParam, fail, readBody, type Actor, type AppEnv } from './context.js';
import { recordCount } from './counts.js';
import { addFile, deleteFile, listFiles, readFile } from './files.js';
import { listHistory } from './history.js';
import type { Metrics } from './metrics.js';
import { createProduct, getProduct, listProducts, listVendors, removeProduct, updateProduct } from './products.js';
import type { ScriptRunner } from './script-runner.js';
import { createScript, getScript, listScripts, removeScript, runScript, updateScript } from './scripts.js';
import { scan, search } from './search.js';
import type { SignInSettings } from './settings.js';
import { readSession } from './sessions.js';
import { signInRoutes } from './sign-in.js';
import { DatabaseUnavailable, type Database, type FileStore } from './storage.js';
import { suggestionRoutes } from './suggestions.js';
import {
  countLists,
  createThing,
  getThing,
  liquidateThing,
  listContents,
  listPlaces,
  listThings,
  moveThing,
  pickThing,
  removeThing,
  requireEmpty,
  restockThing,
  updateThing,
} from './things.js';
import { describeAccount, removeLogin } from './users.js';

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

const securityHeaders = createMiddleware(async (c, next) => {
  await next();
  c.header('x-content-type-options', 'nosniff');
  c.header('referrer-policy', 'same-origin');
  c.header('permissions-policy', 'camera=(self), microphone=(), geolocation=()');
  c.header('content-security-policy', CONTENT_SECURITY_POLICY);
  if (!c.res.headers.has('cache-control')) c.header('cache-control', 'no-store');
});

const requireOwnRequests = createMiddleware(async (c, next) => {
  const isRead = c.req.method === 'GET' || c.req.method === 'HEAD';
  if (!isRead && c.req.header('x-requested-with') !== 'XMLHttpRequest') {
    throw fail(403, 'Changes must come from the binventory app');
  }
  return next();
});

const isPage = (c: Context) =>
  c.req.method === 'GET' &&
  c.req.header('accept')?.includes('text/html') === true &&
  !/^\/(api|files|assets)(\/|$)/.test(c.req.path);

const MAX_JSON_BYTES = 1024 * 1024;

export interface AppOptions {
  db: Database;
  files: FileStore;
  metrics: Metrics;
  runner: ScriptRunner;
  site: string;
  signIn: SignInSettings | null;
  signInFetch?: CustomFetch;
  claude?: Claude | null;
}

export function createApp({ db, metrics, runner, site, signIn, signInFetch, ...options }: AppOptions): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const files = metrics.watchFiles(options.files);

  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
    if (error instanceof DatabaseUnavailable) {
      console.error(error.message);
      return c.json({ error: 'The database is not available right now. Try again in a minute.' }, 503);
    }
    console.error(error);
    return c.json({ error: 'Something went wrong' }, 500);
  });

  app.use(metrics.measureRequests, securityHeaders);

  app.get('/healthz', (c) => c.json({ ok: true }));

  app.get('/readyz', async (c) => {
    try {
      await db.transaction((db) => db.first('SELECT code FROM things LIMIT 1'));
      return c.json({ ok: true });
    } catch (error) {
      console.error(error instanceof DatabaseUnavailable ? error.message : error);
      return c.json({ ok: false }, 503);
    }
  });

  if (!signIn) {
    app.all('*', () => {
      throw fail(503, 'Sign-in is not configured, so binventory is closed');
    });
    return app;
  }

  const { providers, publicUrl } = signIn;
  app.use(requireOwnRequests);
  app.route('/auth', signInRoutes({ db, settings: signIn, onFailure: metrics.signInFailed, fetch: signInFetch }));

  app.use(async (c, next) => {
    const session = await readSession(c, db, providers);
    if (session) {
      c.set('session', session);
      return next();
    }
    if (!isPage(c)) throw fail(401, 'You are not signed in');
    const { pathname, search: query } = new URL(c.req.url);
    return c.redirect(`/auth/sign-in?to=${encodeURIComponent(pathname + query)}`);
  });

  app.route('/api/suggestions', suggestionRoutes(options.claude ?? null, metrics));

  const isUpload = (c: Context) => c.req.method === 'POST' && c.req.path.endsWith('/files');
  const limitJson = bodyLimit({ maxSize: MAX_JSON_BYTES });
  app.use('/api/*', (c, next) => (isUpload(c) ? next() : limitJson(c, next)));

  const actor = (c: Context<AppEnv>): Actor => ({
    db,
    userId: c.get('session').userId,
    now: Date.now(),
  });

  app.get('/api/session', (c) => c.json<Session>({ name: c.get('session').userName, publicUrl }));
  app.get('/api/account', async (c) => {
    const { userId, loginId } = c.get('session');
    return c.json<OwnAccount>({
      ...(await describeAccount(db, userId, providers)),
      currentLogin: loginId,
    });
  });
  app.delete('/api/logins/:id', async (c) => {
    await removeLogin(db, Number(c.req.param('id')), { userId: c.get('session').userId, providers });
    return c.body(null, 204);
  });
  app.get('/api/overview', async (c) =>
    c.json<Overview>({ places: await listPlaces(db), lists: await countLists(db) }),
  );
  app.get('/api/search', async (c) => c.json(await search(db, c.req.query('q') ?? '')));
  app.get('/api/scan', async (c) => c.json(await scan(db, c.req.query('code') ?? '')));

  app.get('/api/history', async (c) => {
    const before = Number(c.req.query('before'));
    return c.json(await listHistory(db, before > 0 ? { before } : {}));
  });

  app.get('/api/vendors', async (c) => c.json(await listVendors(db)));
  app.get('/api/products', async (c) => c.json(await listProducts(db)));
  app.post('/api/products', async (c) =>
    c.json(await createProduct(db, await readBody(c, productInput), Date.now()), 201),
  );
  app.get('/api/products/:id', async (c) => c.json(await getProduct(db, Number(c.req.param('id')))));
  app.put('/api/products/:id', async (c) =>
    c.json(await updateProduct(db, Number(c.req.param('id')), await readBody(c, productInput), Date.now())),
  );
  app.delete('/api/products/:id', async (c) => {
    await removeProduct(db, Number(c.req.param('id')));
    return c.body(null, 204);
  });

  app.get('/api/things', async (c) => {
    const list = LISTS.find((name) => name === c.req.query('list'));
    if (!list) throw fail(400, 'Unknown list');
    return c.json(await listThings(db, list));
  });

  app.post('/api/things', async (c) => {
    const code = await createThing(actor(c), await readBody(c, thingInput));
    return c.json(await getThing(db, code), 201);
  });

  app.get('/api/things/:code', async (c) => {
    const code = codeParam(c);
    return c.json<ThingDetail>({
      now: Date.now(),
      thing: await getThing(db, code),
      contents: await listContents(db, code),
      files: await listFiles(db, code),
      history: await listHistory(db, { thing: code, limit: 20 }),
    });
  });

  app.patch('/api/things/:code', async (c) => {
    await updateThing(db, codeParam(c), await readBody(c, thingPatch));
    return c.json(await getThing(db, codeParam(c)));
  });

  app.delete('/api/things/:code', async (c) => {
    const { code } = await requireEmpty(db, codeParam(c));
    for (const file of await listFiles(db, code)) await deleteFile(db, files, file.id);
    await removeThing(actor(c), code);
    return c.body(null, 204);
  });

  app.post('/api/things/:code/move', async (c) => {
    await moveThing(actor(c), codeParam(c), await readBody(c, moveInput));
    return c.json(await getThing(db, codeParam(c)));
  });

  app.post('/api/things/:code/pick', async (c) => {
    await pickThing(actor(c), codeParam(c), await readBody(c, pickInput));
    return c.json(await getThing(db, codeParam(c)));
  });

  app.post('/api/things/:code/restock', async (c) => {
    await restockThing(actor(c), codeParam(c), await readBody(c, restockInput));
    return c.json(await getThing(db, codeParam(c)));
  });

  app.post('/api/things/:code/liquidate', async (c) => {
    await liquidateThing(actor(c), codeParam(c), await readBody(c, liquidateInput));
    return c.json(await getThing(db, codeParam(c)));
  });

  app.post('/api/things/:code/count', async (c) =>
    c.json(await recordCount(actor(c), codeParam(c), await readBody(c, countInput))),
  );

  app.post('/api/things/:code/files', async (c) => {
    const kind = FILE_KINDS.find((name) => name === c.req.query('kind'));
    if (!kind) throw fail(400, 'Unknown file kind');
    if (!c.req.raw.body) throw fail(400, 'The file is empty');
    const id = await addFile(actor(c), files, codeParam(c), {
      kind,
      name: c.req.query('name') || kind,
      contentType: (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase(),
      size: Number(c.req.header('content-length') ?? Number.NaN),
      body: c.req.raw.body,
    });
    return c.json({ id }, 201);
  });

  app.delete('/api/files/:id', async (c) => {
    await deleteFile(db, files, c.req.param('id'));
    return c.body(null, 204);
  });

  app.get('/api/scripts', async (c) => c.json(await listScripts(db)));
  app.post('/api/scripts', async (c) => c.json(await createScript(db, await readBody(c, scriptInput)), 201));
  app.post('/api/scripts/try', async (c) => {
    const { source, sample } = await readBody(c, trialInput);
    const trial = await runScript(runner, source, readSample(sample)).then(
      (findings): Trial => ({ findings }),
      (error: Error): Trial => ({ problem: error.message }),
    );
    return c.json(trial);
  });
  app.get('/api/scripts/:id{[0-9]{1,9}}', async (c) => c.json(await getScript(db, Number(c.req.param('id')))));
  app.put('/api/scripts/:id{[0-9]{1,9}}', async (c) =>
    c.json(await updateScript(db, Number(c.req.param('id')), await readBody(c, scriptInput))),
  );
  app.delete('/api/scripts/:id{[0-9]{1,9}}', async (c) => {
    await removeScript(db, Number(c.req.param('id')));
    return c.body(null, 204);
  });

  app.get('/files/:id', (c) => readFile(db, files, c.req.param('id')));

  app.all('/api/*', () => {
    throw fail(404, 'Not found');
  });

  app.get(
    '/assets/*',
    serveStatic({
      root: site,
      onFound: (_, c) => c.header('cache-control', 'private, max-age=31536000, immutable'),
    }),
    () => {
      throw fail(404, 'Not found');
    },
  );
  app.get('*', serveStatic({ root: site }));
  app.get('*', (c, next) => {
    if (!isPage(c)) throw fail(404, 'Not found');
    return next();
  });
  app.get('*', serveStatic({ root: site, path: 'index.html' }));

  return app;
}
