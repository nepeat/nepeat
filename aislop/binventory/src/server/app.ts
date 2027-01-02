import { readFile as readPage } from 'node:fs/promises';
import { BlockList } from 'node:net';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import type { CustomFetch } from 'openid-client';
import { z } from 'zod';
import { activityOf } from '../shared/activity.js';
import { today } from '../shared/lots.js';
import { adminPages } from '../shared/operator.js';
import type { Overview, OwnAccount, Session, ThingDetail } from '../shared/types.js';
import {
  attributeInput,
  attributeName,
  attributeRemoval,
  countInput,
  disposal,
  lotInput,
  restoration,
  liquidateInput,
  moveInput,
  moveItemsInput,
  noteChange,
  noteItemsInput,
  pickInput,
  productInput,
  productUpdate,
  restockInput,
  shelvesInput,
  stockChanges,
  thingInput,
  organizerInput,
  splitInput,
  thingPatch,
  undoMoveInput,
  undoRestockInput,
  stockCount,
  undoUseInput,
} from '../shared/inputs.js';
import { ATTRIBUTE_HISTORY_HEADER, CHANGES_PATH, DAY_HEADER, LOT_HISTORY_HEADER, PAGE_HEADER, SUBJECT_HISTORY_HEADER } from '../shared/changes.js';
import { SOCKET_PATH } from '../shared/printing.js';
import { MAX_STILL_BYTES } from '../shared/scan3d.js';
import { FILE_KINDS, isBin, isPlaceType, isUsedUp, LISTS } from '../shared/types.js';
import { ASSET_CACHE, readKeptAsset } from './assets.js';
import { assistantRoutes } from './assistants.js';
import { consentRoutes, oauthRoutes } from './assistant-oauth.js';
import { createAttribute, listAttributes, removeAttribute, renameAttribute, thingAttributes } from './attributes.js';
import { announceChanges, changeRoutes } from './change-routes.js';
import { catChange, changeCat, readCat, visitCat } from './cat.js';
import type { Claude } from './claude.js';
import { actorFor, fail, listLimit, listResponse, readBody, readUpload, requireSameAccount, type AppEnv } from './context.js';
import { recordCount } from './counts.js';
import { currentAddress } from './current-address.js';
import { daemonRoutes } from './daemon.js';
import { factoryLogin, loginRevision } from './factory-login.js';
import { addFile, hasFile, listFiles, MAX_FILE_BYTES, readFile } from './files.js';
import { getHint, saveHint, searchHints } from './hints.js';
import { chooseSuggestions, suggestionChoice, suggestionCount, suggestions } from './suggestions.js';
import { listHistory } from './history.js';
import { activityHistory, subjectHistory } from './subject-history.js';
import { pace } from './pace.js';
import { removedRoutes } from './login-checks.js';
import { householdSignInRoutes } from './household-sign-in.js';
import { asMember, chooseHousehold, FIRST, inHousehold, keepHousehold, mayWrite, membershipsOf } from './households.js';
import { loanRoutes } from './loan-routes.js';
import { lendingDetails, loanCount } from './loans.js';
import { householdRoutes, isAdmin } from './invites.js';
import { changeHouseholdTag, listTags, manageTag, undoTags } from './household-tags.js';
import { invoiceRoutes } from './invoices.js';
import { readLabelFont } from './label-font.js';
import { labelRoutes } from './label-routes.js';
import { limitAttachments, takeTurn } from './limit-calls.js';
import { lookupRoutes } from './lookup-routes.js';
import { changeLot, dateCounts, discard, restockLots, restore, undoRestock, undoUse } from './lots.js';
import { manualLink, manualLinks, productManuals, setManual } from './manuals.js';
import { mcpRoutes } from './mcp.js';
import type { Metrics } from './metrics.js';
import { orderRoutes } from './order-routes.js';
import { pickRoutes } from './pick-routes.js';
import { listOrdersOf } from './orders.js';
import { openReturns, returnAttention, setReturnCheck } from './return-checks.js';
import { returnCheckInput } from '../shared/return-checks.js';
import { deleteFile, dropFiles } from './pending-files.js';
import { printRoutes } from './print-routes.js';
import { createProduct, getProductDetail, listProducts, listVendors, removeProduct, updateProduct } from './products.js';
import { correction, correctRack, saveRackPhoto, undoRackPhoto } from './rack-photos.js';
import { receiptRoutes } from './receipt-routes.js';
import { requireRights } from './rights.js';
import { removeScan, saveScan } from './scan3d-uploads.js';
import { scanOf } from './scans3d.js';
import { scriptRoutes } from './script-routes.js';
import type { ScriptRunner } from './script-runner.js';
import { scan, search } from './search.js';
import type { SignInSettings } from './settings.js';
import { isRecent, readSession } from './sessions.js';
import { securityEvent } from './security-events.js';
import { confirmPath, LIMITED, rememberedProvider, signInRoutes } from './sign-in.js';
import { logFailure } from './request-failure.js';
import { requireOwnSocket } from './sockets.js';
import { openSplash } from './splash.js';
import { DatabaseUnavailable, type Database, type FileStore } from './storage.js';
import {
  changeNote,
  countLists,
  createShelves,
  createThing,
  datedThings,
  deleteVersion,
  editVersion,
  getThing,
  hasNestedPlace,
  liquidateThing,
  allPlaces,
  listContents,
  arrangeBin,
  nearbyDrawers,
  splitBin,
  splitDetails,
  listKinds,
  nextToCount,
  listRacks,
  listShelves,
  listOfType,
  listThings,
  moveThing,
  noteItems,
  moveItems,
  pickThing,
  removeThing,
  restockThing,
  thingParam,
  countStock,
  undoCorrection,
  undoLiquidation,
  undoMove,
  updateThing,
} from './things.js';
import { describeAccount, removeLogin } from './users.js';
import { isOperator, operatorRoutes } from './operator.js';
import { zebraRoutes } from './zebra-routes.js';

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** Only for the app itself. The viewer of 3D scans takes the textures out of a file and loads them from such an address. */
const APP_CONNECTIONS = "connect-src 'self' blob:";

const DRAWING = ['/assets/', '/api/print/font', '/api/print/fold'];

function useHsts(publicUrl?: string) {
  if (!publicUrl) return false;
  const { protocol, hostname } = new URL(publicUrl);
  if (protocol !== 'https:' || /(^|\.)localhost\.?$/.test(hostname)) return false;
  const loopback = new BlockList();
  loopback.addSubnet('127.0.0.0', 8);
  loopback.addAddress('::1', 'ipv6');
  return hostname.startsWith('[') ? !loopback.check(hostname.slice(1, -1), 'ipv6') : !loopback.check(hostname);
}

const securityHeaders = (hsts: boolean) => createMiddleware(async (c, next) => {
  await next();
  if (hsts) c.header('strict-transport-security', 'max-age=31536000');
  c.header('x-content-type-options', 'nosniff');
  // A picture that the browser kept is shown without asking the server, so the browser has to refuse it to other sites.
  c.header('cross-origin-resource-policy', 'same-origin');
  c.header('referrer-policy', ['/auth/invite', '/oauth/authorize', '/connect'].includes(c.req.path) ? 'no-referrer' : 'same-origin');
  c.header('permissions-policy', 'camera=(self), usb=(self), microphone=(), geolocation=()');
  const own = c.res.headers.get('content-security-policy');
  c.header('content-security-policy', own ? `${CONTENT_SECURITY_POLICY}; ${own}` : CONTENT_SECURITY_POLICY);
  if (!c.res.headers.has('cache-control')) c.header('cache-control', 'no-store');
});

const requireOwnRequests = createMiddleware(async (c, next) => {
  const isRead = c.req.method === 'GET' || c.req.method === 'HEAD';
  if (!isRead && c.req.header('x-requested-with') !== 'XMLHttpRequest') {
    throw fail(403, 'Changes must come from the binventory app');
  }
  return next();
});

/** Browsers say where a request comes from, and no page can change that. Another site may only lead somebody here. */
function isReadFromElsewhere(c: Context): boolean {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return false;
  const source = c.req.header('sec-fetch-site');
  const isVisit = c.req.header('sec-fetch-mode') === 'navigate' && c.req.header('sec-fetch-dest') === 'document';
  return source !== undefined && source !== 'same-origin' && source !== 'none' && !isVisit;
}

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
  splash: string;
  signIn: SignInSettings | null;
  signInFetch?: CustomFetch;
  claude?: Claude | null;
  allowNewHouseholds?: boolean;
  /** Where papers is for people. */
  papersUrl?: string | undefined;
}

export function createApp({ db, metrics, runner, site, signIn, signInFetch, ...options }: AppOptions): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const files = metrics.watchFiles(options.files);

  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
    logFailure(c, 'Request failed:', error);
    if (error instanceof DatabaseUnavailable) {
      return c.json({ error: 'The database is not available right now. Try again in a minute.' }, 503);
    }
    return c.json({ error: 'Something went wrong' }, 500);
  });

  app.use(metrics.measureRequests, securityHeaders(useHsts(signIn?.publicUrl)));

  app.get('/healthz', (c) => c.json({ ok: true }));

  app.get('/readyz', async (c) => {
    try {
      await inHousehold(FIRST, () => db.first('SELECT id FROM things LIMIT 1'));
      return c.json({ ok: true });
    } catch (error) {
      logFailure(c, 'Readiness check failed:', error);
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
  const { host, origin } = new URL(publicUrl);
  app.route('/mcp', mcpRoutes(db, files, signIn));
  app.route('/', oauthRoutes(db, signIn));
  app.use((c, next) => {
    if (c.req.method === 'POST' && (c.req.path === '/auth/invite' || c.req.path.startsWith('/auth/home/'))) {
      const origin = c.req.header('origin');
      const source = c.req.header('sec-fetch-site');
      const local = origin === publicUrl || ((!origin || origin === 'null') && source === 'same-origin') || (!source && !origin);
      if (!local) throw fail(403, c.req.path === '/auth/invite' ? 'Open the invite in this browser.' : 'Open the sign-in page in this browser.');
      return next();
    }
    return requireOwnRequests(c, next);
  });
  const splash = openSplash(options.splash, providers, (c) => rememberedProvider(c, db, signIn));
  app.route('/splash', splash.files);
  app.get('/about', splash.about);
  for (const file of ['icon.svg', 'apple-touch-icon.png', 'manifest.webmanifest']) {
    app.get(`/${file}`, serveStatic({ root: site, path: file }));
  }
  app.use('/auth/*', bodyLimit({ maxSize: 4096 }));
  const allowNewHouseholds = options.allowNewHouseholds === true && db.kind === 'postgres';
  app.route('/auth', signInRoutes({ db, allowNewHouseholds, settings: signIn, splash, onFailure: metrics.signInFailed, fetch: signInFetch }));
  app.use('/api/daemon/*', bodyLimit({ maxSize: 16 * 1024 }));
  const zebra = zebraRoutes(db);
  app.route('/api/daemon', daemonRoutes(db, publicUrl, signIn.trustTraefik).route('/zebra', zebra.daemon));

  const sockets = [SOCKET_PATH, CHANGES_PATH];
  for (const path of sockets) app.use(path, requireOwnSocket(publicUrl));

  app.use(async (c, next) => {
    const session = await readSession(c, db, providers);
    if (session) {
      // The origin of a WebSocket is already checked, and browsers differ in what else they say about one.
      if (!sockets.includes(c.req.path) && isReadFromElsewhere(c)) throw fail(403, 'This request came from another site');
      requireSameAccount(c, session);
      c.set('session', session);
      const now = Date.now();
      if (now - session.lastUsedAt >= 60_000 && (isPage(c) || c.req.path.startsWith('/api/'))) {
        await db.run('UPDATE logins SET last_used_at = ? WHERE id = ? AND last_used_at <= ?', now, session.loginId, now - 60_000);
      }
      return next();
    }
    if (!isPage(c)) {
      if (c.req.header('x-binventory-household')) c.header('x-binventory-access', 'ended');
      throw fail(401, 'You are not signed in');
    }
    const { pathname, search: query } = new URL(c.req.url);
    if (pathname === '/' && c.req.query('ended')) return splash.askToSignIn(c, {
      returnTo: '/', notice: { status: 403, reason: 'Your access has ended', detail: 'Sign in again or ask an owner for an invite.' },
    });
    if (pathname === '/' || pathname === '/printer') return splash.askToSignIn(c, { returnTo: pathname + query });
    return c.redirect(`/auth/sign-in?to=${encodeURIComponent(pathname + query)}`);
  });

  const usedAt = new Map<number, number>();
  const admin = adminPages.dashboard;
  app.route(`/api${admin}`, operatorRoutes(db, publicUrl, allowNewHouseholds, providers[0]!.clientSecret, { claude: Boolean(options.claude), canHaveOwn: signIn.households !== undefined }));
  app.on('GET', Object.values(adminPages), async (c, next) => {
    const { userId } = c.get('session');
    if (!await isOperator(db, c.get('session'))) return next();
    const page = await readPage(join(site, 'index.html'), 'utf8');
    const service = `<html data-user="${userId}" data-service="/api${admin}" data-admin="${admin}" `;
    if (c.req.path !== adminPages.preview && c.req.path !== adminPages.game) return c.html(page.replace('<html ', service));
    // The browser lets it reach nothing that is real, except how a label is drawn, which takes the font of the household.
    const homes = await membershipsOf(db, c.get('session'));
    const home = homes.find(({ id }) => id === FIRST) ?? homes[0];
    const { origin } = new URL(c.req.url);
    c.header('content-security-policy', `connect-src blob: ${[`/api${admin}/build`, ...DRAWING].map((path) => origin + path).join(' ')}`);
    return c.html(page.replace('<html ', home ? `${service}data-household="${home.id}" ` : service));
  });

  app.use(async (c, next) => {
    const session = c.get('session');
    const { userId } = session;
    const households = await membershipsOf(db, session);
    const household = await chooseHousehold(c, db, households, isPage(c));
    if (!household && !households.length && await isOperator(db, session)) {
      if (isPage(c)) return c.redirect(adminPages.households);
      if (c.req.method === 'GET' && c.req.path.startsWith('/assets/')) return next();
    }
    if (!household) {
      if (!isPage(c)) throw fail(403, 'You are not in any space. Ask for an invite.');
      const notice = {
        status: 403 as const, reason: 'This space is no longer available',
        detail: 'It may have closed, or you may no longer be a member.',
      };
      return households.length ? splash.sendBack(c, notice, { href: '/', text: 'Open my inventory' })
        : splash.askToSignIn(c, { returnTo: '/', notice });
    }
    const now = Date.now();
    if ((isPage(c) || c.req.path.startsWith('/api/')) && now - (usedAt.get(household.id) ?? 0) >= 60_000) {
      await db.run(
        'UPDATE households SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)',
        now, household.id, now - 60_000,
      );
      usedAt.set(household.id, now);
    }
    c.set('memberships', households);
    c.set('household', household);
    return asMember(household.id, userId, household.role, next, session.only !== null);
  });
  app.use(requireRights);

  app.route('/oauth', consentRoutes(db, publicUrl, splash));
  app.use('/api/*', announceChanges(db));
  app.route(CHANGES_PATH, changeRoutes(db));

  app.route('/api/labels', labelRoutes({ db, runner, claude: options.claude ?? null, metrics, host }));
  app.route('/api/receipt-reading', receiptRoutes({ db, claude: options.claude ?? null, metrics }));

  app.post('/api/things/:thing/hint', limitAttachments, bodyLimit({ maxSize: MAX_FILE_BYTES + 64 * 1024 }), async (c) => {
    await saveHint(actorFor(c, db), files, await thingParam(c, db), c);
    return c.body(null, 204);
  });

  app.post('/api/things/:thing/rack-photo', limitAttachments, bodyLimit({ maxSize: MAX_FILE_BYTES + 256 * 1024 }), async (c) => {
    const photo = await saveRackPhoto(actorFor(c, db), files, await thingParam(c, db), c);
    return c.json({ photo });
  });

  const productParam = (c: Context) => {
    const product = z.coerce.number().int().positive().safeParse(c.req.param('id'));
    if (!product.success) throw fail(400, 'Invalid type');
    return product.data;
  };
  const scanLimit = bodyLimit({
    maxSize: MAX_FILE_BYTES + MAX_STILL_BYTES + 64 * 1024,
    onError: () => { throw fail(413, 'Files can be at most 15 MB'); },
  });
  app.put('/api/products/:id/scan', limitAttachments, scanLimit, async (c) => {
    await saveScan(actorFor(c, db), files, productParam(c), c);
    return c.body(null, 204);
  });

  const isUpload = (c: Context) => c.req.method === 'POST' && c.req.path.endsWith('/files');
  const limitJson = bodyLimit({ maxSize: MAX_JSON_BYTES });
  app.use('/api/*', (c, next) => (isUpload(c) ? limitAttachments(c, next) : limitJson(c, () => takeTurn(c, next))));
  app.route('/api/lookup', lookupRoutes(db, options.claude ?? null, metrics));

  app.get('/api/print/font', async () => {
    const font = await readLabelFont(files);
    if (!font) throw fail(404, 'There is no label font');
    return font;
  });
  app.route('/api/print/zebra', zebra.admin);
  app.route('/api/print', printRoutes(db, publicUrl, files));
  app.route('/api/orders', orderRoutes({ db, files, host, papersUrl: options.papersUrl }));
  app.route('/api/invoices', invoiceRoutes({ db, files, papersUrl: options.papersUrl }));
  app.route('/api/picks', pickRoutes(db));
  app.route('/api/loans', loanRoutes(db));

  const actor = (c: Context<AppEnv>) => actorFor(c, db);
  app.get('/api/cat', async (c) => c.json({ cat: await readCat(actor(c)) }));
  app.put('/api/cat/visit', async (c) => {
    await readBody(c, z.strictObject({}));
    const { cat, snack, up } = await visitCat(actor(c));
    if (snack) await db.announce(c.req.header(PAGE_HEADER) ?? '');
    return c.json({ cat, snack, up });
  });
  app.put('/api/cat', async (c) => {
    await changeCat(actor(c), await readBody(c, catChange));
    return c.body(null, 204);
  });

  app.get('/api/session', (c) => c.json<Session>({ name: c.get('session').userName, publicUrl, households: c.get('memberships') }));
  app.put('/api/session/household/:id', (c) => {
    const home = c.get('memberships').find(({ id }) => String(id) === c.req.param('id'));
    if (!home) throw fail(403, 'You are not a member of this space.');
    keepHousehold(c, home.id);
    return c.body(null, 204);
  });
  app.route('/api/household/removed', removedRoutes(db, signIn));
  app.route('/api/household/sign-in', householdSignInRoutes({
    db, settings: signIn, fetch: signInFetch, confirmPath: (session, to) => confirmPath(session, providers, to),
  }));
  app.route('/api/household', householdRoutes(db, publicUrl, providers[0]!.clientSecret));
  app.route('/api/assistants', assistantRoutes(db));
  app.get('/api/account', async (c) => {
    const session = c.get('session');
    const { userId, loginId } = session;
    return c.json<OwnAccount>({
      ...(await describeAccount(db, userId, providers, session)),
      currentLogin: loginId,
      limited: session.only !== null,
      admin: await isAdmin(db, userId),
    });
  });
  app.delete('/api/logins/:id', async (c) => {
    const session = c.get('session');
    if (session.only !== null) throw fail(403, LIMITED);
    if (!isRecent(session)) return c.json({ location: confirmPath(session, providers) });
    await removeLogin(db, Number(c.req.param('id')), { userId: session.userId, providers });
    return c.body(null, 204);
  });
  const localDay = (c: Context) => z.iso.date().safeParse(c.req.header(DAY_HEADER)).data ?? today();
  app.get('/api/return-checks', async (c) => c.json(await openReturns(db, localDay(c))));
  app.post('/api/orders/:id/checks', async (c) => {
    const order = z.coerce.number().int().positive().safeParse(c.req.param('id'));
    if (!order.success) throw fail(400, 'Invalid order');
    await setReturnCheck(actor(c), order.data, await readBody(c, returnCheckInput));
    return c.body(null, 204);
  });
  app.get('/api/overview', async (c) => {
    const day = localDay(c);
    const dates = await dateCounts(db, day);
    return c.json<Overview>({
      empty: !(await db.first('SELECT 1 FROM things LIMIT 1')),
      ...(c.req.query('home') === undefined ? await allPlaces(db) : await nextToCount(db)), lists: await countLists(db, dates.past), dates,
      ...await returnAttention(db, day), loans: await loanCount(db),
      ...(mayWrite() && { suggestions: await suggestionCount(db) }),
    });
  });
  app.get('/api/tags', async (c) => c.json(await listTags(db)));
  app.post('/api/tags/:id', async (c) => {
    await changeHouseholdTag(actor(c), c.req.param('id'), await readBody(c, manageTag));
    return c.body(null, 204);
  });
  app.post('/api/things/:thing/tags/undo', async (c) => {
    const { undo } = await readBody(c, z.strictObject({ undo: z.int().positive() }));
    await undoTags(actor(c), await thingParam(c, db), undo);
    return c.body(null, 204);
  });
  app.get('/api/search', async (c) =>
    listResponse(c, await search(db, c.req.query('q') ?? '', {
      scanned: c.req.query('scanned') !== undefined, oneOffs: c.req.query('oneOffs') !== undefined, host,
      places: c.req.query('places') !== undefined, except: c.req.query('except'), limit: listLimit(c), tag: c.req.query('tag'),
    })),
  );
  app.get('/api/scan', async (c) => c.json(await scan(db, c.req.query('code') ?? '', host)));
  app.post('/api/search', async (c) => {
    const { query, exact, ...options } = await readBody(c, z.strictObject({
      query: z.string().max(4000), tag: z.string().trim().min(1).max(80).optional(), exact: z.boolean().optional(), scanned: z.boolean().optional(),
      oneOffs: z.boolean().optional(), places: z.boolean().optional(), except: z.string().optional(),
    }));
    if (!query && !options.tag) throw fail(400, 'Give a query or a tag.');
    if (exact && options.tag) throw fail(400, 'Use a tag with search, not a scan.');
    if (exact) return c.json(await scan(db, query, host));
    return listResponse(c, await search(db, query, { ...options, host, limit: listLimit(c) }));
  });
  app.get('/api/hints', async (c) => listResponse(c, await searchHints(db, c.req.query('q') ?? '', listLimit(c))));
  app.get('/api/suggestions', async (c) => c.json(await suggestions(db)));
  app.post('/api/suggestions', async (c) => {
    await chooseSuggestions(actor(c), await readBody(c, suggestionChoice));
    return c.body(null, 204);
  });

  app.get('/api/pace', async (c) => c.json(await pace(actor(c), c.req.query('timeZone') ?? 'UTC')));
  const historySupport = (c: Context) => ({
    olderPage: Boolean(c.req.header(PAGE_HEADER) && !c.req.header(ATTRIBUTE_HISTORY_HEADER)),
    hideDisposals: Boolean(c.req.header(PAGE_HEADER) && !c.req.header(LOT_HISTORY_HEADER)),
  });
  app.get('/api/history', async (c) => {
    const before = Number(c.req.query('before'));
    const subjects = !c.req.header(PAGE_HEADER) || !!c.req.header(SUBJECT_HISTORY_HEADER);
    return c.json(await activityHistory(db, {
      ...(Number.isSafeInteger(before) && before !== 0 && { before }),
      ...historySupport(c),
      disposals: c.req.query('disposals') === '1',
      activity: activityOf(c.req.query('activity')),
      userId: c.get('session').userId,
    }, subjects));
  });
  app.post('/api/disposals', async (c) => c.json(await discard(actor(c), await readBody(c, disposal))));
  app.get('/api/dates', async (c) => c.json(await datedThings(db, localDay(c))));
  app.post('/api/disposals/undo', async (c) => {
    await restore(actor(c), (await readBody(c, restoration)).events);
    return c.body(null, 204);
  });

  app.get('/api/attributes', async (c) => c.json(await listAttributes(db)));
  app.post('/api/attributes', async (c) => c.json(await createAttribute(actor(c), await readBody(c, attributeInput)), 201));
  app.patch('/api/attributes/:id', async (c) => {
    const { name } = await readBody(c, attributeName);
    return c.json(await renameAttribute(actor(c), Number(c.req.param('id')), name));
  });
  app.delete('/api/attributes/:id', async (c) => {
    const { things } = await readBody(c, attributeRemoval);
    await removeAttribute(actor(c), Number(c.req.param('id')), things);
    return c.body(null, 204);
  });

  app.get('/api/vendors', async (c) => c.json(await listVendors(db)));
  app.get('/api/kinds', async (c) => c.json(await listKinds(db)));
  app.on(['PUT', 'DELETE'], '/api/manuals', async (c) => {
    await setManual(actor(c), await readBody(c, manualLink), c.req.method === 'PUT');
    return c.body(null, 204);
  });
  app.get('/api/products/:id/manuals', async (c) => {
    return c.json(await productManuals(db, productParam(c)));
  });
  app.delete('/api/products/:id/scan/:scan', async (c) => {
    await removeScan(db, files, productParam(c), c.req.param('scan'));
    return c.body(null, 204);
  });
  app.get('/api/products', async (c) => c.json(await listProducts(db)));
  app.post('/api/products', async (c) =>
    c.json(await createProduct(actor(c), await readBody(c, productInput)), 201),
  );
  app.get('/api/products/:id', async (c) => c.json(await getProductDetail(db, Number(c.req.param('id')))));
  app.get('/api/products/:id/history', async (c) =>
    listResponse(c, await subjectHistory(db, 'type', Number(c.req.param('id')), listLimit(c))),
  );
  app.get('/api/products/:id/things', async (c) =>
    listResponse(c, await listOfType(db, Number(c.req.param('id')), listLimit(c))),
  );
  app.put('/api/products/:id', async (c) =>
    c.json(await updateProduct(actor(c), Number(c.req.param('id')), await readBody(c, productUpdate))),
  );
  app.delete('/api/products/:id', async (c) => {
    await dropFiles(db, files, await removeProduct(actor(c), Number(c.req.param('id')), c.req.query('version')));
    return c.body(null, 204);
  });

  app.get('/api/things', async (c) => {
    const list = LISTS.find((name) => name === c.req.query('list'));
    if (!list) throw fail(400, 'Unknown list');
    return listResponse(c, await listThings(db, list, localDay(c), listLimit(c)));
  });

  app.post('/api/things', async (c) => {
    const id = await createThing(actor(c), await readBody(c, thingInput));
    return c.json(await getThing(db, id), 201);
  });

  app.post('/api/shelves', async (c) => {
    const input = await readBody(c, shelvesInput);
    const ids = await createShelves(actor(c), input);
    return c.json(await listShelves(db, ids, input.tiers), 201);
  });

  app.post('/api/things/:thing/rack-photo/undo', async (c) => {
    const { photo } = await readBody(c, z.strictObject({ photo: z.uuid() }));
    await undoRackPhoto(actor(c), files, await thingParam(c, db), photo);
    return c.body(null, 204);
  });

  app.post('/api/things/:thing/rack-photo/adjust', async (c) => {
    await correctRack(actor(c), await thingParam(c, db), await readBody(c, correction));
    return c.body(null, 204);
  });

  app.get('/api/things/:thing', async (c) => {
    const id = await thingParam(c, db);
    const now = Date.now();
    const thing = await getThing(db, id);
    const attachments = await listFiles(db, id);
    const all = await listContents(db, id);
    const contents = all.filter((child) => !child.hidden || child.slot);
    const reservedDrawers = all.flatMap((child) => child.hidden && child.drawer ? [child.drawer] : []);
    const split = isBin(thing) && await splitDetails(db, thing, all);
    const scan = thing.product && await scanOf(db, thing.product.id);
    const attributes = await thingAttributes(db, thing);
    const login = thing.type === 'asset' ? await loginRevision(db, id) : undefined;
    const limit = listLimit(c);
    const history = await listHistory(db, { thing: id, limit: limit ?? 20, ...historySupport(c) });
    return c.json<ThingDetail>({
      now,
      thing,
      hint: isPlaceType(thing.type) ? await getHint(db, id) : null,
      suggestions: mayWrite() ? await suggestions(db, 's.thing_id = ?', [id]) : [],
      attributes,
      ...await manualLinks(db, thing),
      ...(scan && { scan }),
      ...(split && { splitVersion: split.splitVersion, slotContents: split.slotContents.filter((child) => !child.hidden) }),
      ...(reservedDrawers.length && { reservedDrawers }),
      ...await nearbyDrawers(db, thing),
      ...await lendingDetails(db, thing),
      version: editVersion(thing, all, attributes, login),
      deleteVersion: await deleteVersion(db, thing, attachments, attributes, login),
      hasFactoryLogin: mayWrite() && Boolean(login),
      contents,
      files: attachments,
      history: history.rows,
      ...(limit && { historyTotal: history.total }),
      orders: await listOrdersOf(db, id),
      racks: await listRacks(db, thing, contents),
      hasPlaces: isPlaceType(thing.type) && (contents.some((item) => isPlaceType(item.type)) ||
        (contents.some((item) => item.contentCount > 0) && await hasNestedPlace(db, id))),
    });
  });

  app.get('/api/things/:thing/factory-login', async (c) => {
    if (c.req.header('x-requested-with') !== 'XMLHttpRequest') throw fail(403, 'Open the factory login in binventory.');
    const thingId = await thingParam(c, db);
    const login = await factoryLogin(db, thingId);
    if (!login) throw fail(404, 'There is no factory login.');
    securityEvent(c.get('session').userId, { event: 'factory-login-opened', thingId });
    return c.json(login);
  });

  app.post('/api/things/:thing/organizer', async (c) => {
    await arrangeBin(actor(c), await thingParam(c, db), await readBody(c, organizerInput));
    return c.body(null, 204);
  });

  app.post('/api/things/:thing/split', async (c) => {
    await dropFiles(db, files, await splitBin(actor(c), await thingParam(c, db), await readBody(c, splitInput)));
    return c.body(null, 204);
  });

  app.post('/api/notes', async (c) => c.json(await noteItems(actor(c), await readBody(c, noteItemsInput))));

  app.post('/api/things/:thing/note', async (c) => {
    await changeNote(actor(c), await thingParam(c, db), await readBody(c, noteChange));
    return c.body(null, 204);
  });

  app.patch('/api/things/:thing', async (c) => {
    const id = await thingParam(c, db);
    await dropFiles(db, files, await updateThing(actor(c), id, await readBody(c, thingPatch)));
    return c.json(await getThing(db, id));
  });

  app.delete('/api/things/:thing', async (c) => {
    await dropFiles(db, files, await removeThing(actor(c), c.req.param('thing'), c.req.query('version')));
    return c.body(null, 204);
  });

  app.post('/api/moves', async (c) => {
    await moveItems(actor(c), await readBody(c, moveItemsInput));
    return c.body(null, 204);
  });

  app.post('/api/things/:thing/move', async (c) =>
    c.json(await moveThing(actor(c), await thingParam(c, db), await readBody(c, moveInput))),
  );

  app.post('/api/things/:thing/move/undo', async (c) => {
    const id = await thingParam(c, db);
    await undoMove(actor(c), id, await readBody(c, undoMoveInput));
    return c.json(await getThing(db, id));
  });

  const stockAnswer = async (id: string, changedAt: number) => {
    const thing = await getThing(db, id);
    return isUsedUp(thing) && thing.lastSeenAt === changedAt ? { ...thing, usedAt: changedAt } : thing;
  };

  app.post('/api/things/:thing/pick', async (c) => {
    const id = await thingParam(c, db);
    const changedAt = await pickThing(actor(c), id, await readBody(c, pickInput));
    return c.json(await stockAnswer(id, changedAt));
  });

  app.post('/api/things/:thing/lot', async (c) => {
    const id = await thingParam(c, db);
    const input = await readBody(c, lotInput);
    if (input.action !== 'restock') return c.json(await stockAnswer(id, await changeLot(actor(c), id, input)));
    const stowedAt = await restockLots(actor(c), id, input);
    const thing = await getThing(db, id);
    return c.json(thing.lastSeenAt === stowedAt ? { ...thing, stowedAt } : thing);
  });
  app.post('/api/things/:thing/stock', async (c) => {
    const id = await thingParam(c, db);
    const current = actor(c);
    let changedAt = 0;
    for (const { by, key } of await readBody(c, stockChanges)) {
      const action = { ...current, requestId: key };
      if (by < 0) changedAt = await pickThing(action, id, { take: -by }) || changedAt;
      else await restockThing(action, id, { add: by });
    }
    return c.json(await stockAnswer(id, changedAt));
  });

  app.post('/api/things/:thing/stock/count', async (c) => {
    const id = await thingParam(c, db);
    return c.json(await stockAnswer(id, await countStock(actor(c), id, await readBody(c, stockCount))));
  });

  app.post('/api/things/:thing/stock/undo', async (c) => {
    const id = await thingParam(c, db);
    const input = await readBody(c, z.union([undoUseInput, undoRestockInput, z.strictObject({ correction: z.int().positive() })]));
    if ('correction' in input) await undoCorrection(actor(c), id, input.correction);
    else if ('usedAt' in input) await undoUse(actor(c), id, input);
    else await undoRestock(actor(c), id, input);
    return c.json(await getThing(db, id));
  });

  app.post('/api/things/:thing/restock', async (c) => {
    const id = await thingParam(c, db);
    await restockThing(actor(c), id, await readBody(c, restockInput));
    return c.json(await getThing(db, id));
  });

  app.post('/api/things/:thing/liquidate', async (c) => {
    const id = await thingParam(c, db);
    await liquidateThing(actor(c), id, await readBody(c, liquidateInput));
    return c.json(await getThing(db, id));
  });

  app.post('/api/things/:thing/liquidate/undo', async (c) => {
    const { event } = await readBody(c, z.strictObject({ event: z.number().int().positive() }));
    await undoLiquidation(actor(c), await thingParam(c, db), event);
    return c.body(null, 204);
  });

  app.post('/api/things/:thing/count', async (c) =>
    c.json(await recordCount(actor(c), await thingParam(c, db), await readBody(c, countInput))),
  );

  app.post('/api/things/:thing/files', async (c) => {
    const kind = FILE_KINDS.find((name) => name === c.req.query('kind'));
    if (!kind) throw fail(400, 'Unknown file kind');
    const id = await addFile(actor(c), files, await thingParam(c, db), { kind, ...readUpload(c, kind) });
    return c.json({ id }, 201);
  });

  app.delete('/api/files/:id', async (c) => {
    await deleteFile(db, files, c.req.param('id'));
    return c.body(null, 204);
  });

  app.route('/api/scripts', scriptRoutes({ db, runner, claude: options.claude ?? null, metrics }));

  app.get('/files/:id', async (c) => {
    const { id: first } = c.get('household');
    const { userId, only } = c.get('session');
    for (const { id, role } of c.get('memberships').filter(({ id }) => id !== first)) {
      const inside = <T>(work: () => T) => asMember(id, userId, role, work, only !== null);
      if (await inside(() => hasFile(db, c.req.param('id')))) return inside(() => readFile(db, files, c.req.param('id')));
    }
    return readFile(db, files, c.req.param('id'));
  });

  app.all('/api/*', () => {
    throw fail(404, 'Not found');
  });

  app.get(
    '/assets/*',
    serveStatic({
      root: site,
      onFound: (_, c) => c.header('cache-control', ASSET_CACHE),
    }),
    async (c) => {
      const kept = await readKeptAsset(files, c.req.path.slice('/assets/'.length));
      if (!kept) throw fail(404, 'Not found');
      return kept;
    },
  );
  app.get('*', async (c, next) => {
    await next();
    if (!c.res.headers.get('content-type')?.startsWith('text/html')) return;
    const homes = c.get('memberships');
    const multiple = homes.length > 1 ? ` data-multiple="${encodeURIComponent(JSON.stringify(homes))}"` : '';
    const { userId } = c.get('session');
    const operator = await isOperator(db, c.get('session')) ? ` data-admin="${admin}"` : '';
    const page = (await c.res.text()).replace('<html ', `<html data-user="${userId}" data-household="${c.get('household').id}" data-role="${c.get('household').role}" data-origin="${origin}"${multiple}${operator} `);
    c.res = new Response(page, { headers: { 'content-type': 'text/html; charset=UTF-8', 'content-security-policy': APP_CONNECTIONS } });
    c.res.headers.delete('content-length');
  });
  app.get('*', serveStatic({ root: site }));
  app.get('*', async (c, next) => {
    if (!isPage(c)) throw fail(404, 'Not found');
    const current = await currentAddress(db, new URL(c.req.url));
    return current ? c.redirect(current) : next();
  });
  app.get('*', serveStatic({ root: site, path: 'index.html' }));

  return app;
}
