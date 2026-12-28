import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { inHousehold, startHousehold } from '../src/server/households.js';
import { codeHash } from '../src/server/invites.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { resolveSignIn } from '../src/server/users.js';
import { PAGE_HEADER } from '../src/shared/changes.js';
import type { Order } from '../src/shared/orders.js';
import type { NewInvite, Thing } from '../src/shared/types.js';
import { ask, newLogin, png, type Payload } from './crossing-data.js';
import { identityOf, MAIN, SERVER, startApp, type TestApp } from './helpers.js';
import { startPod } from './printing.js';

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
        expect(await page(opened(other), path), path).toEqual({ household: String(home), kept: true });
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
});
