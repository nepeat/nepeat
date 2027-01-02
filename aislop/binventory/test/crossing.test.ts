import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { tools } from '../src/server/assistant-tools.js';
import { reserveReading } from '../src/server/claude-usage.js';
import { openDirectory } from '../src/server/directory.js';
import { inHousehold, requireHousehold, startHousehold } from '../src/server/households.js';
import { stripJpeg } from '../src/server/jpeg.js';
import * as reader from '../src/server/package-reader.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { PAGE_HEADER } from '../src/shared/changes.js';
import { cleanCode } from '../src/shared/invite-code.js';
import type { InvalidCodes, Thing } from '../src/shared/types.js';
import { APART, OPEN, calls, nobody, type Call } from './crossing-calls.js';
import { ask, fill, json, newLogin, png, type Home, type Site } from './crossing-data.js';
import { catalog, separate, shared, snapshot } from './crossing-tables.js';
import { SERVER, startApp, type TestApp } from './helpers.js';
import { JPEG, PROGRESSIVE_JPEG } from './photos.js';
import { startPod } from './printing.js';

let app: TestApp;
let site: Site;
let ours: Home;
let theirs: Home;
let old: Thing;
let tables: Awaited<ReturnType<typeof catalog>>;
let firstSchema: string;
let alone: Map<string, string>;
let together: Map<string, string>;
let secrets: Map<Home, string[]>;
const logged: string[] = [];

const schemaOf = (home: Home) => home === ours ? firstSchema : `household_${home.household}`;
const watch = (home: Home) => snapshot(app, tables, schemaOf(home), home);
const household = (home: Home) => ({ 'x-binventory-household': String(home.household) });
const methodOf = (route: string) => route.split(' ')[0]!;

function privateValues(home: Home) {
  return [home.marker, home.assetCode, home.binCode, home.bin, home.place, home.shelf, home.asset, home.food,
    home.manual, home.lent, home.scan, home.scanStill, home.file, home.hintPhoto, home.orderFile, home.request, home.stationKey, home.assistant, ...secrets.get(home)!];
}

/** Every text in the tables of a home, so that a new column or table is looked for without anybody adding it here. */
async function textsOf(home: Home) {
  const schema = schemaOf(home);
  const own = tables.filter((table) => table.schema === schema && table.name !== 'migrations').map(({ table }) =>
    `SELECT each.value FROM ${table} t, jsonb_each_text(to_jsonb(t)) AS each WHERE length(each.value) BETWEEN 5 AND 200 AND each.value !~ '^[-0-9.:]+$|["\\\\]'`);
  return (await app.db.all<{ value: string }>(own.join(' UNION '))).map(({ value }) => value);
}

function revealed(text: string, home: Home, asked = '') {
  return privateValues(home).filter((value) => text.includes(value) && !asked.includes(value));
}

async function answer(who: Home, call: Call, from = site) {
  const response = await ask(from, who.cookie, methodOf(call.route), call.path, call.body, call);
  let body = await response.text();
  const missing = /^{"error":"(#?[a-z0-9-]+) does not exist"}$/.exec(body)?.[1];
  if (response.status === 404 && missing && (call.path + JSON.stringify(call.body)).includes(missing.replace(/^#/, ''))) {
    body = body.replace(missing, '?');
  }
  return { status: response.status, location: response.headers.get('location'), cookie: response.headers.get('set-cookie'), body };
}

async function reads(who: Home, from = site) {
  const results = new Map<string, string>();
  for (const call of calls(who, who)) {
    if (methodOf(call.route) === 'GET') results.set(call.path, JSON.stringify(await answer(who, call, from)));
  }
  return results;
}

describe.skipIf(!SERVER)('Household isolation on PostgreSQL', () => {
  beforeAll(async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    for (const kind of ['debug', 'error', 'info', 'log', 'warn'] as const) {
      vi.spyOn(console, kind).mockImplementation((...values: unknown[]) => void logged.push(values.map(String).join(' ')));
    }
    vi.stubGlobal('fetch', async () => { throw new Error('No network in this test'); });
    app = await startApp();
    site = app.open();
    firstSchema = (await app.db.first<{ name: string }>('SELECT current_user AS name'))!.name;
    ours = await fill(app, site, 'KINGFISHER', 1, 1, app.loginId);
    old = await inHousehold(ours.household, () => app.addOld('BIN-001', `${ours.marker} toolbox`));
    alone = await reads(ours);

    const { userId, loginId } = await newLogin(app, 'friend');
    const second = await startHousehold(app.db, 'Elm Street', userId);
    const schema = await inHousehold(second, () => app.db.first('SELECT current_schema() AS schema'));
    expect(schema, 'New household search path').toEqual({ schema: `household_${second}` });
    theirs = await fill(app, site, 'WOLVERINE', second, userId, loginId);
    together = await reads(ours);
    tables = await catalog(app);
    const [first, other] = [await textsOf(ours), await textsOf(theirs)];
    secrets = new Map([
      [ours, ['demo@example.com', ...first.filter((text) => !other.includes(text))]],
      [theirs, ['friend@example.com', ...other.filter((text) => !first.includes(text))]],
    ]);
  });

  afterAll(async () => {
    await app?.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('accounts for every route, including the method-independent MCP endpoint', () => {
    const middleware = new Set(['/*', '/mcp/*', '/auth/*', '/api/daemon/*', '/api/print/socket', '/api/changes',
      '/oauth/*', '/api/*', '/api/print/zebra/*', '/api/print/*', '/api/household/*', '/api/household/sign-in/*', '/api/household/removed/*', '/api/admin/*']);
    const routes = site.routes.filter(({ method, path }) => method !== 'ALL' || !middleware.has(path));
    const covered = [...calls(ours, theirs).map(({ route }) => route), ...OPEN, ...APART];
    expect([...new Set(covered)].sort()).toEqual([...new Set(routes.map(({ method, path }) => `${method} ${path}`))].sort());
  });

  it('keeps the same private tables in each home and shares only reviewed tables and views', async () => {
    const names = (schema: string) => tables.filter((t) => t.schema === schema).map((t) => t.name).sort();
    expect(new Set(tables.map((t) => t.schema))).toEqual(new Set(['public', firstSchema, schemaOf(theirs)]));
    expect(names('public')).toEqual(shared);
    expect(names(firstSchema)).toEqual(separate);
    expect(names(schemaOf(theirs))).toEqual(names(firstSchema));
    const row = await inHousehold(ours.household, () => app.db.first('SELECT current_schema() AS schema'));
    expect(row).toEqual({ schema: firstSchema });
  });

  it('keeps the original file keys and puts new homes in their own folders', async () => {
    const files = openDirectory(app.directory);
    const first = await files.get(`files/${ours.file}`);
    const second = await files.get(`files/${theirs.household}/${theirs.file}`);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    await Promise.all([first?.body.cancel(), second?.body.cancel()]);
    expect(await files.get(`files/${theirs.file}`)).toBeNull();
    const saved = await ask(site, theirs.cookie, 'POST', '/api/things', {
      type: 'asset', name: 'Rack server', factoryLogin: { username: 'Example' },
    });
    expect(saved.status).toBe(403);
  });

  it('shows the same answers before and after a second home exists', () => {
    for (const [path, before] of alone) expect(together.get(path), path).toBe(before);
  });

  it('answers each home as a server does that has served nobody else', async () => {
    for (const home of [ours, theirs]) {
      const apart = await reads(home, app.open());
      const shared = await reads(home);
      for (const [path, expected] of apart) expect(shared.get(path), path).toBe(expected);
    }
  });

  it('believes no household that somebody only names, and does not say whether there is one', async () => {
    const page = { accept: 'text/html' };
    const kept = (id: number) => `${ours.cookie}; __Host-binventory-household=${id}`;
    const tell = async (response: Response) => ({
      status: response.status, headers: [...response.headers].filter(([name]) => name !== 'date'), body: await response.text(),
    });
    for (const path of ['/api/overview', '/api/things?list=in_use', `/api/things/${theirs.bin}`, `/files/${theirs.file}`, '/', `/${theirs.binCode}`, `/orders/${theirs.order}`]) {
      const read = async (cookie: string, headers: Record<string, string>, query = '') =>
        tell(await ask(site, cookie, 'GET', path + (query && (path.includes('?') ? '&' : '?') + query), undefined, { headers }));
      for (const headers of path.startsWith('/api') || path.startsWith('/files') ? [{}] : [page]) {
        const [named, nobodys] = [theirs.household, 900_000_000];
        expect(await read(kept(named), headers), path).toEqual(await read(ours.cookie, headers));
        const asked = await read(ours.cookie, headers, `household=${named}`);
        expect(asked.status, path).toBe(403);
        expect(asked, path).toEqual(await read(ours.cookie, headers, `household=${nobodys}`));
        const header = (id: number) => ({ ...headers, 'x-binventory-household': String(id) });
        expect(await read(ours.cookie, header(named)), path).toEqual(await read(ours.cookie, header(nobodys)));
      }
    }
  });

  for (const direction of ['first to second', 'second to first']) {
    it(`answers as for missing IDs and leaves the other home untouched: ${direction}`, async () => {
      const [us, them] = direction === 'first to second' ? [ours, theirs] : [theirs, ours];
      const none = nobody(them);
      const absent = calls(us, none);
      const contents = watch(them);
      const before = await contents();
      for (const [index, call] of calls(us, them).entries()) {
        const other = absent[index]!;
        const label = `${call.route} (${call.path})`;
        const compare = async (call: Call) => {
          if (call.route.startsWith('POST /api/lookup')) await app.db.run('DELETE FROM public.lookup_calls');
          const result = await answer(us, call);
          expect(await contents(), label).toEqual(before);
          return result;
        };
        const expected = await compare(other);
        const actual = await compare(call);
        const asked = call.path + JSON.stringify(call.body ?? '') + (call.route === 'POST /api/labels' ? them.serial : '');
        expect(revealed(JSON.stringify(actual), them, asked), label).toEqual([]);
        expect(actual.status, label).toBeLessThan(500);
        if (call.route === 'POST /api/household/invites') {
          expect([actual.status, expected.status], label).toEqual([201, 201]);
        } else {
          expect.soft(actual, label).toEqual(expected);
        }
      }
    }, 90_000);
  }

  it('rejects another household number on every signed-in route', async () => {
    const contents = watch(theirs);
    const before = await contents();
    for (const call of calls(ours, theirs)) {
      const response = await ask(site, ours.cookie, methodOf(call.route), call.path, call.body,
        { ...call, headers: { ...call.headers, ...household(theirs) } });
      expect.soft(response.status, call.route).toBe(call.route === 'POST /auth/add-login' ? 400 : 403);
    }
    expect(await contents()).toEqual(before);
  });

  it('reveals no private values on public routes', async () => {
    const first = watch(ours);
    const second = watch(theirs);
    const before = [await first(), await second()];
    for (const route of OPEN) {
      const [method, pattern] = route.split(' ') as [string, string];
      const path = pattern.replace('/assets/*', `/assets/${theirs.binCode}`).replace(/:file\{.*$/, `${theirs.binCode}.js`).replace(/:household\{.*$/, String(theirs.household));
      const body = method === 'GET' ? undefined : { code: theirs.binCode, id: theirs.station, household: theirs.household };
      const response = await ask(site, null, method, `${path}?code=${theirs.binCode}&id=${theirs.station}&household=${theirs.household}`, body);
      const text = [await response.text(), response.headers.get('location') ?? ''].join(' ');
      expect(revealed(text, theirs, theirs.binCode), route).toEqual([]);
      expect(revealed(text, ours), route).toEqual([]);
    }
    await expect.poll(() => app.db.first('SELECT attempts FROM invalid_invite_codes WHERE code = ?', cleanCode(theirs.binCode)))
      .toEqual({ attempts: 1 });
    expect([await first(), await second()]).toEqual(before);
  });

  it('allows only operators, never household owners, to see the service or change another home', async () => {
    const root = '/api/admin';
    const path = root + '/invalid-codes';
    const code = 'Try3Again';
    const previous = await app.get<{ recentMistypes: number }>(root);
    await ask(site, null, 'POST', '/auth/invite', undefined, { raw: new URLSearchParams({ code }) });
    await expect.poll(async () => (await app.get<InvalidCodes>(path)).codes).toContainEqual(expect.objectContaining({ code, attempts: 1 }));
    const dashboard = await ask(site, ours.cookie, 'GET', root);
    const text = await dashboard.text();
    expect(text).toContain('Elm Street');
    expect(JSON.parse(text)).toMatchObject({ people: 2, recentMistypes: previous.recentMistypes + 1 });
    for (const home of [ours, theirs]) expect(revealed(text, home)).toEqual([]);
    const people = await (await ask(site, ours.cookie, 'GET', root + '/people')).text();
    for (const home of [ours, theirs]) {
      expect(revealed(people, home, 'demo@example.com friend@example.com')).toEqual([]);
    }
    expect(await (await ask(site, ours.cookie, 'GET', root + '/invites')).json()).toEqual({ enabled: false, invites: [], total: 0 });
    expect((await ask(site, ours.cookie, 'GET', `/api/things/${theirs.bin}`, undefined, { headers: household(theirs) })).status).toBe(403);
    const check = async () => {
      for (const [method, address, body] of [
        ['GET', root], ['GET', path], ['POST', root + '/invites'], ['DELETE', root + '/invites/' + ours.invite],
        ['GET', root + '/build'], ['GET', root + '/people'], ['GET', root + '/invites'],
        ['PUT', root + '/homes/' + ours.household + '/premium', { premium: false }],
        ['PUT', root + '/homes/' + theirs.household + '/premium', { premium: true }],
        ['PUT', root + '/homes/' + theirs.household + '/sign-in', { allowed: true }],
        ['PUT', root + '/homes/' + ours.household, { action: 'pause' }],
      ] as const) {
        const response = await ask(site, theirs.cookie, method, address, body);
        expect(response.status, address).toBe(404);
        expect(await response.json()).toEqual({ error: 'Not found' });
      }
      const account = await ask(site, theirs.cookie, 'GET', '/api/account');
      expect(await account.text()).not.toContain('/admin');
      const page = (url: string) => ask(site, theirs.cookie, 'GET', url, undefined, { headers: { accept: 'text/html' } });
      const missing = await page('/nothing-here');
      const body = await missing.text();
      expect(body).not.toContain('admin');
      for (const suffix of ['', '/households', '/people', '/invite-codes', '/ux-preview', '/ux-preview/game']) {
        const response = await page('/admin' + suffix);
        expect(response.status).toBe(missing.status);
        expect(await response.text()).toBe(body);
      }
    };
    const before = await watch(ours)();
    await check();
    expect(await watch(ours)()).toEqual(before);
    await app.db.run("INSERT INTO members (household_id, user_id, role, joined_at) VALUES (?, ?, 'owner', 1), (?, ?, 'member', 1)",
      ours.household, theirs.userId, theirs.household, ours.userId);
    try {
      await check();
      const fromElsewhere = await ask(site, ours.cookie, 'GET', path, undefined, { headers: household(theirs) });
      expect(await fromElsewhere.text()).toContain(code);
      await app.db.run('UPDATE users SET is_operator = 0 WHERE id = ?', ours.userId);
      expect((await ask(site, ours.cookie, 'GET', path)).status).toBe(404);
    } finally {
      await app.db.run('UPDATE users SET is_operator = 1 WHERE id = ?', ours.userId);
      await app.db.run('DELETE FROM members WHERE (household_id, user_id) IN ((?, ?), (?, ?))',
        ours.household, theirs.userId, theirs.household, ours.userId);
    }
  });

  it('keeps simultaneous package photos, crops and product matches in their own homes', async () => {
    const scan = vi.spyOn(reader, 'scanPackage').mockImplementation(async (photo) => {
      const home = photo.equals(stripJpeg(JPEG)!.bytes) ? ours : theirs;
      expect(requireHousehold()).toBe(home.household);
      return {
        codes: [{ text: '0ABCDE', format: 'Code128', box: { x: 0, y: 0, width: 1, height: 1 } }],
        extras: [{ field: 'lotNumber', value: home.marker, crop: photo.toString('base64') }],
      };
    });
    const read = async (home: Home, other: Home, photo: Uint8Array<ArrayBuffer>) => {
      const raw = new FormData();
      raw.set('request', JSON.stringify({ mode: 'package', codes: [] }));
      raw.set('photo', new File([photo], 'test.jpg'));
      const response = await ask(site, home.cookie, 'POST', '/api/labels', undefined, { raw });
      expect(response.status).toBe(200);
      const result = await response.json();
      expect(result).toMatchObject({
        extras: [{ value: home.marker, crop: stripJpeg(photo)!.bytes.toString('base64') }],
        products: [{ name: `${home.marker} card` }],
      });
      expect(JSON.stringify(result)).not.toContain(other.marker);
    };
    try {
      await Promise.all([read(ours, theirs, JPEG), read(theirs, ours, PROGRESSIVE_JPEG)]);
      expect(scan).toHaveBeenCalledTimes(2);
    } finally {
      scan.mockRestore();
    }
  });

  it('keeps Claude readings and premium with the home through membership and ownership changes', async () => {
    const before = await watch(ours)();
    await app.db.run("INSERT INTO members (household_id, user_id, role, joined_at) VALUES (?, ?, 'member', 3)", theirs.household, ours.userId);
    try {
      const reading = await inHousehold(theirs.household, () => reserveReading(app.db, true, 8192));
      expect(reading.sonnet).toBe(false);
      expect(await watch(ours)()).toEqual(before);
      expect(await app.db.first('SELECT household_id, pooled FROM claude_calls WHERE nanodollars IS NULL')).toEqual({
        household_id: theirs.household, pooled: 1,
      });
      await reading.cancel();
      await app.db.run("UPDATE members SET role = 'owner' WHERE household_id = ? AND user_id = ?", theirs.household, ours.userId);
      const check = async (home: Home, expected: boolean) => {
        const call = await inHousehold(home.household, () => reserveReading(app.db, true, 8192));
        expect(call.sonnet).toBe(expected);
        await call.cancel();
      };
      await check(theirs, false);
      await check(ours, true);
      expect((await app.send('PUT', `/api/admin/homes/${theirs.household}/premium`, { premium: true })).status).toBe(204);
      await check(theirs, true);
      await app.db.run('DELETE FROM members WHERE household_id = ? AND user_id = ?', theirs.household, ours.userId);
      await check(theirs, true);
      expect(await watch(ours)()).toEqual(before);
    } finally {
      await app.db.run('UPDATE households SET premium = 0 WHERE id = ?', theirs.household);
      await app.db.run('DELETE FROM members WHERE household_id = ? AND user_id = ?', theirs.household, ours.userId);
    }
  });

  it('routes old and current labels for members only, even when another home is open', async () => {
    const page = async (cookie: string | null, code: string) => {
      const response = await ask(site, cookie, 'GET', `/${code}`, undefined, { headers: { accept: 'text/html' } });
      return {
        status: response.status, location: response.headers.get('location')?.replaceAll(code, '?'),
        cookie: response.headers.get('set-cookie'), size: (await response.text()).length,
      };
    };
    for (const [code, missing] of [['BIN-001', 'BIN-999'], ['b1', 'b9'], [ours.binCode.toUpperCase(), 'BIN-N4THAG']] as const) {
      for (const cookie of [null, theirs.cookie]) expect(await page(cookie, code)).toEqual(await page(cookie, missing));
    }
    expect((await ask(site, theirs.cookie, 'GET', '/api/things/BIN-001')).status).toBe(404);
    const member = await newLogin(app, 'traveler');
    await app.db.run("INSERT INTO members (household_id, user_id, role, joined_at) VALUES (?, ?, 'member', 1), (?, ?, 'member', 2)",
      theirs.household, member.userId, ours.household, member.userId);
    const cookie = sessionCookie(await createSession(app.db, member.loginId));
    expect((await ask(site, cookie, 'GET', `/api/things/${theirs.bin}`)).status).toBe(200);
    for (const code of ['BIN-001', 'b1', old.id]) expect((await page(cookie, code)).location).toBe(`/${old.code}`);
    expect((await page(cookie, ours.binCode.toUpperCase())).location).toBe(`/${ours.binCode}`);
    expect((await ask(site, cookie, 'GET', '/api/admin/invalid-codes', undefined, { headers: household(ours) })).status).toBe(404);
    for (const home of [ours, theirs]) {
      const response = await ask(site, cookie, 'GET', `/api/things/${home.bin}`, undefined, { headers: household(home) });
      expect(await response.json()).toMatchObject({ thing: { id: home.bin } });
    }
  });

  it('keeps private values and household names out of metrics', async () => {
    const metrics = await app.metrics();
    expect(metrics).not.toContain('Elm Street');
    for (const home of [ours, theirs]) expect(revealed(metrics, home)).toEqual([]);
  });

  it('binds every assistant tool and photo to the home of its connection', async () => {
    const tool = async (home: Home, name: string, args: Record<string, unknown>) => {
      const result = await site.request('/mcp', {
        method: 'POST',
        headers: { authorization: `Bearer ${home.assistant}`, ...json, accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      });
      expect(result.status, name).toBe(200);
      const reply = await result.json() as { result: { content: [{ text: string }] } };
      const { data } = JSON.parse(reply.result.content[0].text) as { data: { error?: string } };
      expect(data.error ?? '', name).not.toMatch(/Check the arguments|Something went wrong|Too many calls|no such tool/);
      return data;
    };
    const offered = await tool(theirs, 'upload', { key: randomUUID() }) as { upload: string; put: string; headers: Record<string, string> };
    const put = (id: number) => site.request(`/mcp/photo?household=${id}`, {
      method: 'PUT', headers: { ...offered.headers, 'content-type': 'image/png', 'content-length': String(png.length) }, body: png,
    });
    expect(new URL(offered.put).searchParams.get('household')).toBe(String(theirs.household));
    const own = watch(ours);
    const original = await own();
    const [other, missing] = await Promise.all([put(ours.household), put(900_000_000)]);
    expect([other.status, missing.status]).toEqual([404, 404]);
    expect(await other.text()).toBe(await missing.text());
    expect((await put(theirs.household)).status).toBe(204);
    expect(await own()).toEqual(original);

    const save = () => ({ save: true, key: randomUUID() });
    const { assetCode, binCode } = theirs;
    await tool(theirs, 'suggest', { items: [{ code: assetCode, name: 'Other', reason: theirs.marker }] });
    const { suggestions: [foreign] } = await tool(theirs, 'suggestions', { code: assetCode }) as { suggestions: [{ id: string }] };
    const uses: Record<string, Record<string, unknown>[]> = {
      find: [{ query: theirs.marker }, { query: theirs.serial }, { query: theirs.pairing }, { query: assetCode }, { places: true }],
      look: [{ code: assetCode }, { code: binCode }],
      add: [{ place: binCode, things: [{ name: 'mine' }], ...save() }, { things: [{ name: 'mine', product: { id: theirs.product } }], ...save() }],
      edit: [{ edits: [{ code: assetCode, patch: { name: 'mine' } }], ...save() }],
      move: [{ codes: [assetCode], to: ours.binCode, ...save() }, { codes: [ours.assetCode], to: binCode, ...save() }],
      undo: [{ moves: [{ code: binCode, movedAt: 1 }], ...save() }],
      stock: [{ changes: [{ code: assetCode, inUse: true }], ...save() }],
      split: [{ bin: binCode, split: { axis: 'across', cuts: [3] }, ...save() }],
      barcodes: [{ upload: offered.upload }],
      attach: [{ photos: [{ upload: offered.upload, name: 'x', thing: ours.assetCode }], ...save() }],
      orders: [{}, { order: theirs.order }],
      order: [{ lines: [{ description: 'x', quantity: 1, productId: theirs.product }], ...save() }],
      receive: [{ order: theirs.order, line: theirs.openLine, place: ours.binCode, things: [{ name: 'x' }], ...save() }],
      picks: [{}, { list: theirs.pick }],
      pick: [{ target: { name: 'mine' }, items: [{ code: assetCode }], ...save() }, { list: theirs.pick, change: { kind: 'rename', revision: 1, name: 'x' }, ...save() }],
      labels: [{ labels: [{ code: assetCode }], length: 30 }],
      jobs: [{ jobs: [theirs.job] }],
      pace: [{ timeZone: 'UTC' }],
      suggestions: [{}, { code: assetCode }],
      suggest: [{ skip: foreign.id }],
    };
    expect([...Object.keys(uses), 'upload'].sort()).toEqual(tools.map(({ spec }) => spec.name).sort());
    const contents = watch(theirs);
    const before = await contents();
    expect(await tool(ours, 'suggest', { items: [
      { code: assetCode, name: 'Mine', reason: 'Box' }, { code: ours.binCode, to: binCode, reason: 'Shelf' },
    ] })).toEqual({ results: [
      { code: assetCode, status: 'not possible', why: 'Thing not found' }, { code: ours.binCode, status: 'not possible', why: 'Place not found' },
    ] });
    expect(await contents()).toEqual(before);
    expect(await tool(ours, 'look', { code: ours.assetCode })).toMatchObject({ code: ours.assetCode });
    for (const [name, attempts] of Object.entries(uses)) {
      for (const args of attempts) {
        const answer = await tool(ours, name, args);
        expect(revealed(JSON.stringify(answer), theirs, JSON.stringify(args)), name).toEqual([]);
        if (name === 'jobs') expect(answer).toEqual({ jobs: [] });
        if (['find', 'jobs', 'pace'].includes(name) || !Object.keys(args).length) expect(answer.error, name).toBeUndefined();
        else expect(answer.error, name).toBeTruthy();
        expect(await contents(), name).toEqual(before);
      }
    }
  });

  it('keeps live changes and print jobs on the socket of the right home', async () => {
    const received: string[] = [];
    const stop = inHousehold(ours.household, () => app.db.listen((page) => received.push(page ?? 'ready')));
    const pod = await startPod(app);
    try {
      await expect.poll(() => received).toContain('ready');
      const open = async (home: Home, path: string) => {
        const socket = new WebSocket(`${pod.address.replace('http', 'ws')}${path}household=${home.household}`, { origin: pod.address, headers: { cookie: home.cookie } });
        const heard: string[] = [];
        socket.on('message', (data) => heard.push(String(data)));
        await new Promise((resolve, reject) => socket.once('open', resolve).once('error', reject));
        return { socket, heard };
      };
      const [mine, other] = await Promise.all([open(ours, '/api/changes?page=a&'), open(theirs, '/api/changes?page=b&')]);
      const saved = await ask(site, theirs.cookie, 'POST', '/api/things', { type: 'bin', name: 'Spare' }, {
        headers: { [PAGE_HEADER]: 'writer', 'x-binventory-user': String(theirs.userId), ...household(theirs) },
      });
      expect(saved.status).toBe(201);
      await expect.poll(() => other.heard).toContain('changed');
      const computer = randomUUID();
      for (const home of [ours, theirs]) {
        const { socket, heard } = await open(home, '/api/print/socket?');
        socket.send(JSON.stringify({ type: 'hello', computer, name: 'Mac', page: randomUUID(), holding: [], problem: null }));
        await expect.poll(() => heard.map((text) => JSON.parse(text)).filter(({ type }) => type === 'job')).toMatchObject([{ job: home.job }]);
      }
      expect(mine.heard).not.toContain('changed');
      expect(received).not.toContain('writer');
    } finally {
      stop();
      await pod.stop();
    }
  });

  it('gives each print station just its own printers, jobs and Zebra setup', async () => {
    const station = (home: Home, path: string, body: object) => site.request(`/api/daemon${path}`, {
      method: 'POST', headers: { authorization: `Bearer ${home.stationKey}`, 'x-requested-with': 'XMLHttpRequest', ...json },
      body: JSON.stringify(body),
    });
    for (const home of [ours, theirs]) {
      const poll = await station(home, '/poll', {});
      expect(await poll.json()).toMatchObject([{ id: home.printer }]);
    }
    const status = { id: theirs.printer, address: '192.168.1.50', dpi: 203, serialNumber: 'XXZQ00000001', battery: 50, problem: null, take: true };
    expect((await station(ours, '/status', status)).status).toBe(409);
    const result = { id: theirs.printer, job: theirs.job, attempt: 1, claim: randomUUID(), outcome: 'printed', problem: null };
    expect((await station(ours, '/result', result)).status).toBe(404);

    const poll = async (home: Home) => {
      const response = await station(home, '/zebra/poll', { profiles: [], publicKey: 'A'.repeat(392) });
      expect(response.status).toBe(200);
      return (await response.json() as { task: { id: string } | null }).task;
    };
    expect(await poll(theirs)).toBeNull();
    const asked = ask(site, theirs.cookie, 'POST', '/api/print/zebra', {
      daemonId: theirs.station, request: { action: 'inspect', address: '192.168.1.50' }, sealed: null,
    });
    const task = await vi.waitFor(async () => {
      const other = await poll(ours);
      const expected = await poll(theirs);
      expect(other ?? expected).not.toBeNull();
      return { other, expected };
    }, { timeout: 10_000 });
    expect(task.other).toBeNull();
    const report = { id: task.expected!.id, result: { problem: 'expired' } };
    expect((await station(ours, '/zebra/result', report)).status).toBe(409);
    expect((await station(theirs, '/zebra/result', report)).status).toBe(200);
    expect((await asked).status).toBe(409);
  });

  it('leaves nothing of a home in the tables that all share, or in the log', async () => {
    for (const home of [ours, theirs]) {
      for (const query of [`${home.marker} card`, 'NC-2 card', '012345678905']) {
        expect((await ask(site, home.cookie, 'POST', '/api/lookup', { query, scanned: false })).status, query).toBeLessThan(500);
      }
    }
    // The names that a person gave to a connection, a household and themselves, and what somebody typed to look up.
    const known = ['assistant_clients', 'assistant_tokens', 'households', 'logins', 'users'];
    for (const { name, table } of tables.filter(({ schema, name }) => schema === 'public' && !known.includes(name))) {
      const rows = await app.db.all<{ text: string }>(`SELECT (to_jsonb(t) - 'question')::text AS text FROM ${table} t`);
      const text = rows.map((row) => row.text).join('\n');
      for (const home of [ours, theirs]) expect(revealed(text, home), name).toEqual([]);
    }
    expect(logged.length).toBeGreaterThan(0);
    for (const home of [ours, theirs]) {
      const codes = [home.assetCode, home.binCode, home.asset];
      expect(revealed(logged.join('\n'), home).filter((value) => !codes.includes(value))).toEqual([]);
    }
  });
});
