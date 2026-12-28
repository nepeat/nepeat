import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { connect, type DaemonApi } from '../src/daemon/api.js';
import { inHousehold, startHousehold } from '../src/server/households.js';
import { codeHash } from '../src/server/invites.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { resolveSignIn } from '../src/server/users.js';
import { PAGE_HEADER } from '../src/shared/changes.js';
import type { Order } from '../src/shared/orders.js';
import type { PrintOverview } from '../src/shared/printing.js';
import type { NewInvite, OwnAccount, Thing } from '../src/shared/types.js';
import { zebraBytes } from '../src/shared/zpl.js';
import { begin, exchange } from './assistant-login.js';
import { ask, newLogin, png, type Payload } from './crossing-data.js';
import { identityOf, MAIN, SERVER, startApp, type TestApp } from './helpers.js';
import { labelFor, startPod, type Pod } from './printing.js';

const FIRST = 1;
const KEPT = '__Host-binventory-household';

/** Demo owns the first home and is a member of the second, which River owns. */
describe.skipIf(!SERVER)('A person in two households', () => {
  let app: TestApp;
  let site: ReturnType<TestApp['open']>;
  let second: number;
  let demo: string;
  let river: string;

  beforeEach(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    app = await startApp();
    site = app.open();
    const friend = await newLogin(app, 'River');
    second = await startHousehold(app.db, 'Elm Street', friend.userId);
    await app.db.run("INSERT INTO members (household_id, user_id, role, joined_at) VALUES (?, 1, 'member', ?)", second, Date.now());
    demo = sessionCookie(await createSession(app.db, app.loginId));
    river = sessionCookie(await createSession(app.db, friend.loginId));
  });
  afterEach(async () => {
    await app.close();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const opened = (home: number) => `${demo}; ${KEPT}=${home}`;
  const from = (home: number) => ({ 'x-binventory-household': String(home) });
  const namesIn = (home: number) => inHousehold(home, () => app.db.all<{ name: string }>('SELECT name FROM things ORDER BY name'));
  const read = async <T>(answer: Response | Promise<Response>) => {
    const response = await answer;
    expect(response.status, await response.clone().text()).toBeLessThan(300);
    return await response.json() as T;
  };
  const order = async (home: number, name: string) => {
    const input = {
      seller: 'Example Surplus', orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null,
      currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [],
      lines: [{ description: name, quantity: 1, unitMinor: null, lineMinor: null, productId: null }],
    };
    return read<Order>(ask(site, demo, 'POST', '/api/orders', input, { headers: from(home) }));
  };

  it('saves into the first household from a page that does not say which one it shows', async () => {
    const old = { headers: { [PAGE_HEADER]: 'old', 'x-binventory-user': '1' } };
    const save = (cookie: string, name: string, more: Payload = old) => ask(site, cookie, 'POST', '/api/things', { type: 'bin', name }, more);
    const { id } = await read<Thing>(save(opened(second), 'From the old page'));
    expect((await ask(site, opened(second), 'GET', `/api/things/${id}`, undefined, old)).status).toBe(200);
    await read(save(opened(second), 'From a new page', { headers: { ...old.headers, ...from(second) } }));
    expect(await namesIn(FIRST)).toEqual([{ name: 'From the old page' }]);
    expect(await namesIn(second)).toEqual([{ name: 'From a new page' }]);
  });

  it('keeps the socket of such a page on the first household', async () => {
    const ready: (string | null)[] = [];
    const stop = inHousehold(FIRST, () => app.db.listen((page) => ready.push(page)));
    const pod = await startPod(app);
    try {
      await expect.poll(() => ready).toContain(null);
      const socket = new WebSocket(`${pod.address.replace('http', 'ws')}/api/changes?page=old`, { origin: pod.address, headers: { cookie: opened(second) } });
      const heard: string[] = [];
      socket.on('message', (data) => heard.push(String(data)));
      await new Promise((resolve, reject) => socket.once('open', resolve).once('error', reject));
      await ask(site, demo, 'POST', '/api/things', { type: 'bin', name: 'Here' }, { headers: from(FIRST) });
      await expect.poll(() => heard).toContain('changed');
    } finally {
      stop();
      await pod.stop();
    }
  });

  it('opens the household of an order, a pick list, a type and a receipt by its number', async () => {
    const upload = { raw: png, headers: { 'content-type': 'image/png', 'content-length': String(png.length) } };
    const made = await Promise.all([FIRST, second].map(async (home) => {
      const { id } = await order(home, 'Cable');
      const file = await read<{ id: string }>(ask(site, demo, 'POST', `/api/orders/${id}/files?name=receipt.png`, undefined, { ...upload, headers: { ...upload.headers, ...from(home) } }));
      return { home, id, receipt: `/api/orders/${id}/files/${file.id}` };
    }));
    const pages = app.open({ site: 'src/client' });
    const page = async (cookie: string, path: string) => {
      const response = await ask(pages, cookie, 'GET', path, undefined, { headers: { accept: 'text/html' } });
      return { household: /data-household="(\d+)"/.exec(await response.text())?.[1], kept: response.headers.get('set-cookie')?.includes(KEPT) ?? false };
    };
    for (const { home, id, receipt } of made) {
      const other = home === FIRST ? second : FIRST;
      for (const path of [`/orders/${id}`, `/orders/${id}/edit`, `/picks/${id}`, `/types/${id}`, `/scripts/${id}`]) {
        expect(await page(opened(other), path), path).toEqual({ household: String(home), kept: false });
        expect(await page(opened(other), `${path}?household=${home}`), path).toEqual({ household: String(home), kept: false });
        expect(await page(opened(home), path), path).toEqual({ household: String(home), kept: false });
      }
      expect(await page(opened(other), '/orders')).toEqual({ household: String(other), kept: false });
      expect((await ask(site, opened(other), 'GET', receipt)).status).toBe(200);
      expect((await ask(site, opened(home), 'GET', receipt, undefined, { headers: from(other) })).status).toBe(404);
    }
    expect((await page(river, `/orders/${made[0]!.id}`)).household).toBe(String(second));
    expect((await ask(site, river, 'GET', made[0]!.receipt)).status).toBe(404);
  });

  it('keeps the last login when each is removed from another household at the same moment', async () => {
    for (let round = 0; round < 10; round++) {
      const { userId, loginId } = await newLogin(app, `person-${round}`);
      await app.db.run("INSERT INTO members (household_id, user_id, role, joined_at) VALUES (1, ?, 'member', 1), (?, ?, 'member', 1)", userId, second, userId);
      const other = await app.db.first<{ id: number }>(
        'INSERT INTO logins (user_id, issuer, subject, email, created_at, last_used_at) VALUES (?, ?, ?, ?, 1, 1) RETURNING id',
        userId, MAIN.key, `other-${round}`, 'other@example.com',
      );
      const cookies = await Promise.all([loginId, other!.id].map(async (login) => sessionCookie(await createSession(app.db, login))));
      const answers = await Promise.all([
        ask(site, cookies[0]!, 'DELETE', `/api/logins/${other!.id}`, undefined, { headers: from(FIRST) }),
        ask(site, cookies[1]!, 'DELETE', `/api/logins/${loginId}`, undefined, { headers: from(second) }),
      ]);
      expect(answers.filter(({ status }) => status === 204)).toHaveLength(1);
      expect(await app.db.all('SELECT 1 FROM logins WHERE user_id = ?', userId)).toHaveLength(1);
    }
  });

  it('can still sign in after joining one household while another removes them', async () => {
    const identity = { ...identityOf('guest@example.com'), subject: 'guest' };
    const { userId, loginId } = await newLogin(app, 'guest');
    await app.db.run("INSERT INTO members (household_id, user_id, role, joined_at) VALUES (?, ?, 'member', 1)", second, userId);
    const invite = await read<NewInvite>(ask(site, demo, 'POST', '/api/household/invites', undefined, { headers: from(FIRST) }));
    const isWaiting = async () => (await app.db.first(
      'SELECT 1 FROM pg_locks WHERE NOT granted AND pid IN (SELECT pid FROM pg_stat_activity WHERE datname = current_database())',
    )) !== undefined;
    const removal = await app.db.transaction(async (tx) => {
      await resolveSignIn(tx, MAIN.key, identity, { id: invite.id, codeHash: codeHash(invite.code) });
      const answer = Promise.resolve(ask(site, river, 'DELETE', `/api/household/people/${userId}`, undefined, { headers: from(second) }));
      await expect.poll(isWaiting).toBe(true);
      return { answer };
    });
    expect((await removal.answer).status).toBe(204);
    expect(await app.db.all('SELECT household_id AS home FROM members WHERE user_id = ?', userId)).toEqual([{ home: FIRST }]);
    expect(await app.db.all('SELECT id FROM logins WHERE user_id = ?', userId)).toEqual([{ id: loginId }]);
  });

  it('shows invite codes only to current members of the selected household', async () => {
    const path = '/api/household/invites';
    const invites = (home: number) => ask(site, demo, 'GET', path, undefined, { headers: from(home) });
    const first = await read<NewInvite>(ask(site, demo, 'POST', path, undefined, { headers: from(FIRST) }));
    const next = await read<NewInvite>(ask(site, river, 'POST', path));
    expect(await read(invites(FIRST))).toMatchObject({ rows: [first], total: 1 });
    expect(await read(invites(second))).toMatchObject({ rows: [{ ...next, createdBy: 'River' }], total: 1 });
    expect(await read(ask(site, demo, 'GET', '/api/admin-land/invites'))).toMatchObject({ invites: [] });
    const admin = await ask(site, demo, 'GET', '/api/admin-land');
    expect(admin.status).toBe(200);
    const text = await admin.text();
    for (const { code } of [first, next]) expect(text.toLowerCase()).not.toContain(code.toLowerCase());
    expect((await ask(site, river, 'DELETE', '/api/household/people/1')).status).toBe(204);
    expect((await invites(second)).status).toBe(403);
    expect(await read(invites(FIRST))).toMatchObject({ rows: [first] });
  });

  it('is an owner only where they own', async () => {
    const account = (home: number) => read<OwnAccount>(ask(site, demo, 'GET', '/api/account', undefined, { headers: from(home) }));
    expect((await account(FIRST)).admin).toBe(true);
    expect((await account(second)).admin).toBe(false);
    const invite = await read<NewInvite>(ask(site, river, 'POST', '/api/household/invites'));
    const station = { name: 'Attic' };
    const code = 'ABCDEFGHJKMN';
    for (const [method, path, body] of [
      ['GET', '/api/household'], ['POST', '/api/household/invites'], ['DELETE', `/api/household/invites/${invite.id}`], ['DELETE', '/api/household/people/2'],
      ['POST', '/api/household', { action: 'rename', name: 'Mine', country: 'Canada' }], ['POST', '/api/household', { action: 'promote', person: 1 }],
      ['POST', '/api/household', { action: 'handover', person: 2 }], ['POST', '/api/household', { action: 'close', name: 'Elm Street' }],
      ['POST', '/api/print/daemons', station], ['DELETE', '/api/print/daemons/1'], ['POST', '/api/print/daemons/pairing', { code }],
      ['POST', '/api/print/daemons/pair', { ...station, code, fingerprint: 'a'.repeat(43) }],
      ['POST', '/api/print/printers', { name: 'Desk', kind: 'zebra', connection: 'usb', daemonId: 1, address: null, dpi: 203, serialNumber: null }],
      ['GET', '/api/print/zebra'], ['POST', '/api/print/zebra', { daemonId: 1, request: { action: 'inspect', address: '192.168.1.50' }, sealed: null }],
    ] as const) {
      expect((await ask(site, demo, method, path, body, { headers: from(second) })).status, `${method} ${path}`).toBe(403);
    }
    expect(await app.db.first('SELECT name, closed_at FROM households WHERE id = ?', second)).toEqual({ name: 'Elm Street', closed_at: null });
  });

  it('has a last printer of their own in each household', async () => {
    const chosen = new Map<number, number>();
    for (const home of [FIRST, second]) {
      const owner = home === FIRST ? demo : river;
      const station = await read<{ id: number }>(ask(site, owner, 'POST', '/api/print/daemons', { name: 'Attic' }, { headers: from(home) }));
      const printer = await read<{ id: number }>(ask(site, owner, 'POST', '/api/print/printers', {
        name: 'Desk', kind: 'zebra', connection: 'usb', daemonId: station.id, address: null, dpi: 203, serialNumber: null,
      }, { headers: from(home) }));
      chosen.set(home, printer.id);
    }
    const last = async (home: number) => (await read<PrintOverview>(ask(site, demo, 'GET', '/api/print', undefined, { headers: from(home) }))).lastPrinterId;
    const picture = Buffer.alloc(zebraBytes(203)).toString('base64');
    for (const home of [second, FIRST]) {
      const other = home === FIRST ? second : FIRST;
      const before = await last(other);
      const { id } = await read<Thing>(ask(site, demo, 'POST', '/api/things', { type: 'bin', name: 'Labeled' }, { headers: from(home) }));
      await read(ask(site, demo, 'POST', '/api/print/jobs', { ...labelFor(id), length: 25, picture, printerId: chosen.get(home) }, { headers: from(home) }));
      expect(await last(home)).toBe(chosen.get(home));
      expect(await last(other)).toBe(before);
    }
  });

  describe('with an assistant, a print station and an open page in each', () => {
    let pod: Pod;
    let assistants: Record<number, string>;
    let stations: Record<number, { key: string; paired: DaemonApi; printers: number[] }>;
    let pages: Record<number, { heard: string[]; closed: () => boolean }>;
    let codes: Record<number, string>;

    /** The way that an assistant takes, from the sign-in to its first token. */
    async function assist(home: number) {
      const { url, form } = await begin(pod.address);
      const request = await fetch(url, { headers: { cookie: opened(home) }, redirect: 'manual' });
      const ticket = new URL(request.headers.get('location')!, url).hash.slice(1);
      const answer = await fetch(`${pod.address}/oauth/answer`, {
        method: 'POST', body: JSON.stringify({ ticket, allow: { access: 'change', name: 'Workbench' } }),
        headers: { cookie: demo, origin: pod.address, 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest', ...from(home) },
      });
      const { location } = await read<{ location: string }>(answer);
      const code = new URL(location).searchParams.get('code')!;
      return (await read<OAuthTokens>(exchange(pod.address, { ...form, code }))).access_token;
    }

    const look = async (home: number, code: string) => {
      const response = await fetch(`${pod.address}/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${assistants[home]}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'look', arguments: { code } } }),
      });
      if (!response.ok) return response.status;
      const { result } = await response.json() as { result: { content: { text: string }[] } };
      return (JSON.parse(result.content[0]!.text) as { data: { code?: string } }).data.code ?? 'nothing';
    };
    const poll = async (home: number) => {
      const response = await fetch(`${pod.address}/api/daemon/poll`, {
        method: 'POST', body: '{}',
        headers: { authorization: `Bearer ${stations[home]!.key}`, 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
      });
      return response.ok ? (await response.json() as { id: number }[]).map(({ id }) => id) : response.status;
    };
    const pollPaired = (home: number) => stations[home]!.paired<{ id: number }[]>('poll', {}).then((printers) => printers.map(({ id }) => id), String);
    const visit = async (home: number) => (await ask(site, demo, 'GET', '/api/overview', undefined, { headers: from(home) })).status;
    const save = (home: number) => ask(site, home === FIRST ? demo : river, 'POST', '/api/things', { type: 'bin', name: 'Saved' }, { headers: from(home) });

    beforeEach(async () => {
      pod = await startPod(app);
      [assistants, stations, pages, codes] = [{}, {}, {}, {}];
      for (const home of [FIRST, second]) {
        const owner = home === FIRST ? demo : river;
        const own = <T>(path: string, body: unknown) => read<T>(ask(site, owner, 'POST', path, body, { headers: from(home) }));
        codes[home] = (await own<Thing>('/api/things', { type: 'bin', name: 'Marked' })).code;
        assistants[home] = await assist(home);

        vi.stubEnv('BINV_STATE_DIR', mkdtempSync(join(app.directory, 'station-')));
        const paired = await connect(pod.address, undefined, async (notice) => {
          if ('error' in notice) throw new Error(notice.error);
          await own('/api/print/daemons/pair', { name: 'Paired', code: notice.code, fingerprint: notice.fingerprint });
        });
        const keyed = await own<{ id: number; key: string }>('/api/print/daemons', { name: 'Keyed' });
        const { id: pairedId } = (await app.db.first<{ id: number }>("SELECT id FROM print_daemons WHERE name = 'Paired' AND household_id = ?", home))!;
        const printers = [];
        for (const daemonId of [keyed.id, pairedId]) {
          const usb = { kind: 'zebra', connection: 'usb', address: null, dpi: 203, serialNumber: null };
          printers.push((await own<{ id: number }>('/api/print/printers', { ...usb, name: `Printer ${daemonId}`, daemonId })).id);
        }
        stations[home] = { key: keyed.key, paired, printers };

        const socket = new WebSocket(`${pod.address.replace('http', 'ws')}/api/changes?page=mine&household=${home}`, { origin: pod.address, headers: { cookie: demo } });
        const heard: string[] = [];
        socket.on('message', (data) => heard.push(String(data)));
        await new Promise((resolve, reject) => socket.once('open', resolve).once('error', reject));
        pages[home] = { heard, closed: () => socket.readyState === WebSocket.CLOSED };
      }
    });
    afterEach(() => pod.stop());

    const expectAll = async (home: number) => {
      expect(await visit(home)).toBe(200);
      expect(await look(home, codes[home]!)).toBe(codes[home]);
      expect([await poll(home), await pollPaired(home)]).toEqual([[stations[home]!.printers[0]], [stations[home]!.printers[1]]]);
      const { heard, closed } = pages[home]!;
      await expect.poll(async () => {
        heard.length = 0;
        await save(home);
        await new Promise((resolve) => setTimeout(resolve, 50));
        return heard;
      }).toContain('changed');
      expect(closed()).toBe(false);
    };

    it('serves each from its own household', async () => {
      for (const home of [FIRST, second]) await expectAll(home);
      expect(await look(FIRST, codes[second]!)).toBe('nothing');
      expect(await look(second, codes[FIRST]!)).toBe('nothing');
    });

    it('ends with one household only what belongs to it, when they are removed', async () => {
      expect((await ask(site, river, 'DELETE', '/api/household/people/1')).status).toBe(204);
      expect(await visit(second)).toBe(403);
      expect(await look(second, codes[second]!)).toBe(401);
      await save(second);
      await expect.poll(pages[second]!.closed).toBe(true);
      expect(await poll(second)).toEqual([stations[second]!.printers[0]]);
      await expectAll(FIRST);
    });

    it('ends everything in a household that is closed, and nothing in the other', async () => {
      expect((await ask(site, river, 'POST', '/api/household', { action: 'close', name: 'Elm Street' })).status).toBe(204);
      for (const cookie of [demo, river]) expect((await ask(site, cookie, 'GET', '/api/overview', undefined, { headers: from(second) })).status).toBe(403);
      expect(await look(FIRST, codes[FIRST]!)).toBe(codes[FIRST]);
      // Also when its assistants were not ended one by one, as after a pause.
      await app.db.run('UPDATE assistant_tokens SET revoked_at = NULL');
      expect(await look(second, codes[second]!)).toBe(401);
      expect(await poll(second)).toBe(401);
      expect(await pollPaired(second)).toContain('401');
      await expect.poll(pages[second]!.closed).toBe(true);
      await expectAll(FIRST);
    });
  });
});
