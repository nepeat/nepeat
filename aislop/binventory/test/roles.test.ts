import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tools } from '../src/server/assistant-tools.js';
import { addMember, asMember, requireWriter, setWriter } from '../src/server/households.js';
import { findInvite } from '../src/server/invites.js';
import { ROUTE_RIGHTS, TOOL_RIGHTS } from '../src/server/rights.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { resolveSignIn } from '../src/server/users.js';
import { WRITERS_ONLY } from '../src/shared/households.js';
import type { PrintOverview } from '../src/shared/printing.js';
import type { Order } from '../src/shared/orders.js';
import type { PickList } from '../src/shared/picks.js';
import type { Household, HouseholdInvite, NewInvite, Overview, Thing, ThingDetail } from '../src/shared/types.js';
import { begin, consent, exchange } from './assistant-login.js';
import { calls } from './crossing-calls.js';
import { ask, DAY, fill, newLogin, picture, png, type Home, type Site } from './crossing-data.js';
import { identityOf, MAIN, proofOf, startApp, type TestApp } from './helpers.js';
import { startPod } from './printing.js';

let app: TestApp;
let site: Site;
let owner: Home;

interface Person { userId: number; loginId: number; cookie: string }
let member: Person;
let friend: Person;
let writer: Person;

async function join(name: string, isWriter: boolean): Promise<Person> {
  const { userId, loginId } = await newLogin(app, name);
  expect(await addMember(app.db, 1, userId, { writer: isWriter })).toBe(true);
  return { userId, loginId, cookie: sessionCookie(await createSession(app.db, loginId)) };
}

const call = (who: { cookie: string }, method: string, path: string, body?: unknown, key = randomUUID()) =>
  ask(site, who.cookie, method, path, body, { headers: { 'idempotency-key': key } });
async function done<T>(response: Response | Promise<Response>): Promise<T> {
  const answer = await response;
  const text = await answer.text();
  if (!answer.ok) throw new Error(`${answer.status} ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}
const see = <T>(who: { cookie: string }, path: string) => done<T>(call(who, 'GET', path));
const detail = (who: { cookie: string }, id: string) => see<ThingDetail>(who, `/api/things/${id}`);
const refusal = async (response: Response | Promise<Response>) => {
  const answer = await response;
  return [answer.status, (await answer.json() as { error: string }).error];
};
const writersOnly = [403, WRITERS_ONLY];
const notYours = [403, 'Only writers can undo what somebody else did.'];
const move = (who: { cookie: string }, thing: string, to: string | null, more = {}) => call(who, 'POST', `/api/things/${thing}/move`, { to, ...more });
const add = (input: object) => done<Thing>(call(owner, 'POST', '/api/things', input));

beforeAll(async () => {
  app = await startApp();
  site = app.open();
  owner = await fill(app, site, 'KINGFISHER', 1, 1, app.loginId);
  member = await join('mia', false);
  friend = await join('finn', false);
  writer = await join('wren', true);
});
afterAll(() => app.close());

describe('the table of rights', () => {
  it('states a right for every route, and for nothing that is gone', () => {
    // Middleware takes the next step, and what answers does not.
    const routes = site.routes.filter(({ method, handler }) => method !== 'ALL' || handler.length < 2);
    const names = [...new Set(routes.map(({ method, path }) => `${method} ${path}`))].filter((name) => name !== 'ALL /api/*');
    expect(Object.keys(ROUTE_RIGHTS).sort()).toEqual(names.sort());
  });

  it('states a right for every tool of an assistant', () => {
    expect(Object.keys(TOOL_RIGHTS).sort()).toEqual(tools.map(({ spec }) => spec.name).sort());
  });

  it('refuses what has no right yet, also to an owner', async () => {
    const later = app.open();
    later.router.add('POST', '/api/new', [() => new Response('done'), { basePath: '/', path: '/api/new', method: 'POST', handler: () => new Response('done') }]);
    expect(await refusal(later.request('/api/new', { method: 'POST', headers: { cookie: owner.cookie, 'x-requested-with': 'XMLHttpRequest' } })))
      .toEqual([403, 'Nobody may do this yet.']);
  });
});

it('refuses a member every request that needs a writer or an owner, and a writer what needs an owner', async () => {
  const state = () => Promise.all(['things', 'events', 'orders', 'products', 'files', 'order_files', 'attributes', 'scripts', 'invites', 'print_jobs', 'household_tags', 'thing_manuals', 'sent_invoices', 'printers']
    .map((table) => app.db.first(`SELECT COUNT(*) AS n FROM ${table}`)));
  const before = await state();
  for (const each of calls(owner, owner)) {
    const right = ROUTE_RIGHTS[each.route];
    if (right !== 'writer' && right !== 'owner') continue;
    const [method] = each.route.split(' ') as [string];
    const response = await ask(site, member.cookie, method, each.path, each.body, each);
    expect.soft(response.status, each.route).toBe(403);
    if (right === 'writer') expect.soft(await response.json(), each.route).toEqual({ error: WRITERS_ONLY });
    if (right === 'owner') expect.soft((await ask(site, writer.cookie, method, each.path, each.body, each)).status, each.route).toBe(403);
  }
  expect(await state()).toEqual(before);
});

it('shows a member no secret on any page, and a writer all of them', async () => {
  const marker = owner.marker;
  const secrets = [`${marker}-admin`, `${marker}-secret`, `${marker}-host`, owner.pairing, `${marker} street`, `${marker} shop`, owner.orderFile];
  await done(app.db.run("UPDATE things SET description = 'iLO factory defaults, user KINGFISHER-admin KINGFISHER-secret' WHERE id = ?", owner.lent).then(() => new Response()));
  for (const each of calls(owner, owner)) {
    if (!each.route.startsWith('GET ') && each.route !== 'POST /api/search') continue;
    if (ROUTE_RIGHTS[each.route] !== 'member' || each.path.includes(encodeURIComponent(`${marker}-host`))) continue;
    const [method] = each.route.split(' ') as [string];
    const text = await (await ask(site, member.cookie, method, each.path, each.body, each)).text();
    expect.soft(secrets.filter((secret) => text.includes(secret)), each.path).toEqual([]);
  }
  expect(await see<Thing[]>(member, `/api/search?q=${marker}-host`)).toEqual([]);
  expect(await see<Thing[]>(writer, `/api/search?q=${marker}-host`)).toMatchObject([{ id: owner.asset }]);
  expect(await detail(member, owner.asset)).toMatchObject({ hasFactoryLogin: false, attributes: [{ value: `${marker} fair` }] });
  expect(await detail(writer, owner.asset)).toMatchObject({ hasFactoryLogin: true, attributes: [{}, { value: owner.pairing }] });
  expect(await see<Order>(member, `/api/orders/${owner.order}`)).toMatchObject({ billingAddress: null, files: [], seller: 'Example Surplus' });
  expect(await see<Order>(writer, `/api/orders/${owner.order}`)).toMatchObject({ billingAddress: `${marker} street`, files: [{ id: owner.orderFile }] });
  const versions = async () => {
    const { version, deleteVersion } = await see<Order>(member, `/api/orders/${owner.order}`);
    return { version, deleteVersion };
  };
  const before = await versions();
  await app.db.run("UPDATE orders SET billing_address = 'Another street' WHERE id = ?", owner.order);
  expect(await versions()).toEqual(before);
  expect(await see<Overview>(member, '/api/overview')).not.toHaveProperty('suggestions');
  await app.db.run("UPDATE things SET description = '' WHERE id = ?", owner.lent);
});

it('keeps the receipt of a thing from a member', async () => {
  const { id } = await done<{ id: string }>(ask(site, owner.cookie, 'POST', `/api/things/${owner.asset}/files?kind=receipt&name=r.png`, undefined,
    { raw: png, headers: { 'content-type': 'image/png', 'content-length': String(png.length) } }));
  expect((await detail(member, owner.asset)).files.map(({ id }) => id)).toEqual([owner.file]);
  expect((await detail(writer, owner.asset)).files).toHaveLength(2);
  expect((await call(member, 'GET', `/files/${id}`)).status).toBe(404);
  expect((await call(member, 'GET', `/files/${owner.file}`)).status).toBe(200);
  expect((await call(writer, 'GET', `/files/${id}`)).status).toBe(200);
});

describe('moving and counting', () => {
  it('lets a member move things and take back only their own move', async () => {
    const box = await add({ type: 'bin', name: 'Red box', parent: owner.place });
    const moved = await done<Thing>(move(member, box.id, owner.bin));
    expect(moved.parent).toBe(owner.bin);
    const undo = (who: Person, movedAt: number) => call(who, 'POST', `/api/things/${box.id}/move/undo`, { movedAt });
    expect(await refusal(undo(friend, moved.lastSeenAt))).toEqual(notYours);
    expect((await done<Thing>(undo(member, moved.lastSeenAt))).parent).toBe(owner.place);
    const again = await done<Thing>(move(writer, box.id, owner.bin));
    expect(await refusal(undo(member, again.lastSeenAt))).toEqual(notYours);
    expect((await done<Thing>(undo(writer, again.lastSeenAt))).parent).toBe(owner.place);
  });

  it('leaves furniture to writers', async () => {
    const shelf = await add({ type: 'bin', name: 'Cabinet', portable: false, parent: owner.place });
    expect(await refusal(move(member, shelf.id, null, { moveStationary: true }))).toEqual(writersOnly);
    expect((await move(writer, shelf.id, null, { moveStationary: true })).status).toBe(200);
  });

  it('does not let a member bring back what was sold, by a move, a count or a group', async () => {
    const lamp = await add({ type: 'asset', name: 'Lamp', parent: owner.bin });
    await done(call(writer, 'POST', `/api/things/${lamp.id}/liquidate`, { state: 'sold', priceCents: 500 }));
    const { thing } = await detail(owner, lamp.id);
    const place = (await detail(owner, owner.bin)).thing;
    const placed = ({ id, path, state, sighting, lastSeenAt }: Thing) => ({ id, path: path.map((each) => each.id), state, sighting, lastSeenAt });
    expect(await refusal(move(member, lamp.id, owner.bin))).toEqual(writersOnly);
    expect((await call(member, 'POST', '/api/moves', { items: [placed(thing)], to: placed(place) })).ok).toBe(false);
    const seen = (await detail(owner, owner.bin)).contents.map(({ id }) => id);
    expect((await call(member, 'POST', `/api/things/${owner.bin}/count`, { startedAt: Date.now() + 5000, seen: [...seen, lamp.id] })).ok).toBe(false);
    expect((await detail(owner, lamp.id)).thing).toMatchObject({ state: 'sold', soldPriceCents: 500 });
  });

  it('lets a member count, take and put back, and undo only their own', async () => {
    const box = await add({ type: 'bin', name: 'Blue box', parent: owner.place });
    const nails = await add({ type: 'consumable', name: 'Nails', parent: box.id, quantity: 4 });
    expect((await call(member, 'POST', `/api/things/${box.id}/count`, { startedAt: Date.now() + 5000, seen: [nails.id] })).status).toBe(200);
    const pick = (who: Person, take: number) => done<Thing & { usedAt?: number }>(call(who, 'POST', `/api/things/${nails.id}/pick`, { take }));
    expect((await pick(member, 1)).quantity).toBe(3);
    expect((await done<Thing>(call(member, 'POST', `/api/things/${nails.id}/restock`, { add: 1 }))).quantity).toBe(4);
    const { usedAt } = await pick(writer, 4);
    const undo = (who: Person, body: object) => call(who, 'POST', `/api/things/${nails.id}/stock/undo`, body);
    expect(await refusal(undo(member, { usedAt }))).toEqual(notYours);
    await done(undo(writer, { usedAt }));
    const mine = await pick(member, 4);
    expect(await refusal(undo(friend, { usedAt: mine.usedAt }))).toEqual(notYours);
    expect((await done<Thing>(undo(member, { usedAt: mine.usedAt }))).quantity).toBe(4);
    const { version } = await detail(owner, nails.id);
    await done(call(writer, 'PATCH', `/api/things/${nails.id}`, { version, quantity: 9 }));
    const correction = (await detail(owner, nails.id)).history[0]!.id;
    expect(await refusal(undo(member, { correction }))).toEqual(notYours);
  });

  it('lets a member change how many are in a lot, and no more about it', async () => {
    const lot = (await detail(owner, owner.food)).thing.lots![0]!;
    const change = (body: object) => call(member, 'POST', `/api/things/${owner.food}/lot`, body);
    await done(change({ action: 'take', lot, amount: 1 }));
    await done(change({ action: 'stow', lot: { ...lot, quantity: lot.quantity - 1 }, amount: 1 }));
    await done(change({ action: 'count', lot, amount: lot.quantity }));
    expect(await refusal(change({ action: 'stow', lot: { ...lot, number: 'L9', quantity: 0 }, amount: 1 }))).toEqual(writersOnly);
    expect(await refusal(change({ action: 'restock', food: true, lots: [{ ...lot, number: 'L9' }] }))).toEqual(writersOnly);
    expect(await refusal(call(member, 'POST', '/api/disposals', { day: DAY, entries: [{ id: owner.food, path: [owner.place, owner.bin], lot, amount: 1 }] }))).toEqual(writersOnly);
  });
});

it('lets a member lend and return, and take back only their own loan', async () => {
  const drill = await add({ type: 'asset', name: 'Drill', parent: owner.bin });
  const lend = async (who: Person) => done<{ id: number }>(call(who, 'POST', `/api/loans/${drill.id}`, { borrower: 'Sam', version: (await detail(who, drill.id)).lendVersion }));
  const first = await lend(writer);
  expect(await refusal(call(member, 'POST', `/api/loans/${drill.id}/undo`, { loan: first.id }))).toEqual(notYours);
  await done(call(member, 'POST', `/api/loans/${drill.id}/return`, { loan: first.id, to: owner.bin }));
  const second = await lend(member);
  await done(call(member, 'POST', `/api/loans/${drill.id}/undo`, { loan: second.id }));
  expect((await detail(member, drill.id)).thing).toMatchObject({ parent: owner.bin });
});

it('lets a member work with pick lists, and change only their own', async () => {
  const tape = await add({ type: 'asset', name: 'Tape', parent: owner.bin });
  const rope = await add({ type: 'asset', name: 'Rope', parent: owner.bin });
  const start = (who: { cookie: string }, name: string, id: string) => done<{ id: number }>(call(who, 'POST', '/api/picks', { target: { name }, items: [{ id, quantity: 1 }] }));
  const change = (who: Person, list: number, body: object) => call(who, 'POST', `/api/picks/${list}`, body);
  const theirs = (await start(writer, 'Workshop', tape.id)).id;
  const mine = (await start(member, 'Camp', rope.id)).id;
  const own = [403, 'Only writers can change a list that somebody else made.'];
  expect(await refusal(change(member, theirs, { kind: 'rename', revision: 1, name: 'Mine' }))).toEqual(own);
  expect(await refusal(change(member, theirs, { kind: 'close', revision: 1 }))).toEqual(own);
  expect(await refusal(change(member, theirs, { kind: 'remove', id: tape.id, revision: 1 }))).toEqual(own);
  expect(await refusal(call(member, 'POST', '/api/picks', { target: { id: theirs }, items: [{ id: rope.id, quantity: 1 }] }))).toEqual(own);
  await done(change(member, mine, { kind: 'rename', revision: 1, name: 'Trip' }));
  await done(change(writer, mine, { kind: 'mark', id: rope.id, revision: 1, quantity: 1 }));
  const entry = async () => (await see<PickList>(member, `/api/picks/${mine}`)).entries[0]!;
  expect(await refusal(change(member, mine, { kind: 'mark', id: rope.id, revision: (await entry()).revision, quantity: null }))).toEqual(notYours);
  const { revision } = await see<PickList>(member, `/api/picks/${mine}`);
  expect(await refusal(call(member, 'GET', `/api/picks/${mine}/preview?revision=${revision}&kind=for_sale`))).toEqual(writersOnly);
  const { version } = await see<{ version: string }>(member, `/api/picks/${mine}/preview?revision=${revision}&kind=in_use`);
  expect(await refusal(change(member, mine, { kind: 'finish', revision, action: { kind: 'for_sale' }, version }))).toEqual(writersOnly);
  await done(change(member, mine, { kind: 'finish', revision, action: { kind: 'in_use' }, version }));
  expect(await refusal(change(friend, mine, { kind: 'undo', revision: revision + 1 }))).toEqual(notYours);
  await done(change(member, mine, { kind: 'undo', revision: revision + 1 }));
});

it('lets a member print what exists and decide about their own labels', async () => {
  const send = (who: Person, thing: string) => call(who, 'POST', '/api/print/jobs', { request: randomUUID(), thing, length: 42, picture });
  const mine = await done<{ id: number }>(send(member, owner.asset));
  const theirs = await done<{ id: number }>(send(writer, owner.asset));
  const answer = (who: Person, id: number) => call(who, 'POST', '/api/print/answers', { answer: 'cancel', jobs: [{ id, attempt: 1 }] });
  expect(await refusal(answer(member, theirs.id))).toEqual([403, 'Only writers can decide about labels that somebody else sent.']);
  const { jobs } = await done<PrintOverview>(answer(member, mine.id));
  expect(jobs.find(({ id }) => id === theirs.id)).toMatchObject({ state: 'waiting', locked: true });
  expect(jobs.find(({ id }) => id === mine.id)).toMatchObject({ state: 'cancelled' });
  const custom = { custom: { heading: 'Hi', text: 'there' }, length: 30, printerId: 1, copies: 1 };
  expect(await refusal(call(member, 'POST', '/api/print/fold', custom))).toEqual(writersOnly);
  expect(await refusal(call(member, 'POST', '/api/print/batch', { ...custom, digest: 'a'.repeat(64) }))).toEqual(writersOnly);
  expect(await refusal(send(member, `prn-${owner.printer}`))).toEqual(writersOnly);
  const own = (await app.db.first<{ id: number }>(`INSERT INTO print_jobs (request, custom_label, length, picture, sent_by, created_at, asked_at, changed_at, state)
    SELECT 'custom-by-writer', ?, length, picture, ?, created_at, asked_at, changed_at, 'printed' FROM print_jobs WHERE id = ? RETURNING id`,
  JSON.stringify(custom.custom), writer.userId, mine.id))!;
  const again = (who: Person) => call(who, 'POST', '/api/print/batch', { reprint: [own.id], printerId: 1 });
  expect(await refusal(again(member))).toEqual(writersOnly);
  expect((await again(writer)).ok).toBe(true);
});

describe('who is what', () => {
  const roles = async () => Object.fromEntries((await see<Household>(owner, '/api/household')).people.map(({ name, admin, restricted }) => [name, admin ? 'owner' : restricted ? 'member' : 'writer']));
  const role = (who: { cookie: string }, person: number, to: string) => call(who, 'POST', '/api/household', { action: 'role', person, role: to });

  it('lets only an owner say it, at once, and never about an owner', async () => {
    expect(await roles()).toMatchObject({ demo: 'owner', mia: 'member', wren: 'writer' });
    for (const who of [member, writer]) expect((await role(who, member.userId, 'writer')).status).toBe(403);
    expect((await role(owner, owner.userId, 'member')).status).toBe(409);
    const note = () => call(friend, 'POST', `/api/things/${owner.bin}/note`, { text: 'Check' });
    expect((await note()).status).toBe(403);
    await done(role(owner, friend.userId, 'writer'));
    expect((await note()).status).toBe(204);
    await done(role(owner, friend.userId, 'member'));
    expect((await note()).status).toBe(403);
    expect(await see<{ households: unknown[] }>(friend, '/api/session')).toMatchObject({ households: [{ role: 'member' }] });
  });

  it('makes a writer of an owner who hands over, and of a member who becomes an owner and hands back', async () => {
    const act = (who: { cookie: string }, action: string, person: number) => done(call(who, 'POST', '/api/household', { action, person }));
    await act(owner, 'handover', friend.userId);
    expect(await app.db.first('SELECT role, is_restricted FROM members WHERE user_id = 1')).toEqual({ role: 'member', is_restricted: null });
    expect((await call(owner, 'POST', `/api/things/${owner.bin}/note`, { text: 'Still a writer' })).status).toBe(204);
    await act(friend, 'handover', owner.userId);
    expect(await app.db.first('SELECT role, is_restricted FROM members WHERE user_id = ?', friend.userId)).toEqual({ role: 'member', is_restricted: null });
    await setWriter(app.db, 1, friend.userId, false);
  });

  it('asks again while it saves, so a slow request of somebody who was a writer changes nothing', async () => {
    const save = (during: () => Promise<unknown>) => asMember(1, writer.userId, 'writer', async () => {
      requireWriter();
      await during();
      return app.db.transaction((tx) => tx.run("UPDATE things SET name = 'Changed' WHERE id = ?", owner.manual));
    });
    await expect(save(() => setWriter(app.db, 1, writer.userId, false))).rejects.toMatchObject({ status: 403, message: WRITERS_ONLY });
    expect((await detail(owner, owner.manual)).thing.name).toBe('KINGFISHER manual');
    await setWriter(app.db, 1, writer.userId, true);
  });

  it('never makes somebody twice, and leaves an owner and who is here as they are', async () => {
    expect(await addMember(app.db, 1, member.userId, { writer: true })).toBe(false);
    expect(await addMember(app.db, 1, owner.userId, { writer: false })).toBe(false);
    expect(await setWriter(app.db, 1, owner.userId, false)).toBe(false);
    expect(await roles()).toMatchObject({ demo: 'owner', mia: 'member' });
  });

  it.each<[object | undefined, string]>([[undefined, 'writer'], [{}, 'writer'], [{ role: 'member' }, 'member'], [{ role: 'writer' }, 'writer']])('gives who accepts an invite made with %j the role %s', async (asked, given) => {
    const invite = await done<NewInvite>(call(owner, 'POST', '/api/household/invites', asked));
    expect((await see<{ rows: HouseholdInvite[] }>(owner, '/api/household/invites?limit=1')).rows[0]).toMatchObject({ id: invite.id, role: given });
    const name = `guest${invite.id}`;
    await app.db.transaction((tx) => resolveSignIn(tx, MAIN.key, identityOf(`${name}@example.com`), proofOf(invite)));
    expect(await roles()).toMatchObject({ [name]: given });
  });

  it('keeps an invite from before the roles as it was promised', async () => {
    const invite = await done<NewInvite>(call(owner, 'POST', '/api/household/invites', { role: 'writer' }));
    expect(await findInvite(app.db, proofOf(invite).hashes)).toMatchObject({ is_restricted: null });
    expect((await call(owner, 'POST', '/api/household/invites', { role: 'owner' })).status).toBe(400);
  });
});

describe('assistants', () => {
  it('have the rights of the person who connected them, also when those change', async () => {
    const pod = await startPod(app);
    const connect = async (who: { loginId: number }) => {
      const { url, form } = await begin(pod.address);
      const { code } = await consent(app, url, 'change', 'Workbench', who.loginId);
      const { access_token: token } = await (await exchange(pod.address, { ...form, code })).json() as { access_token: string };
      return async (method: string, params: object = {}) => {
        const answer = await fetch(`${pod.address}/mcp`, {
          method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        });
        return (await answer.json() as { result: { tools?: { name: string }[]; content?: { text: string }[] } }).result;
      };
    };
    const mine = await connect(member);
    const use = async (name: string, args: object = {}) =>
      (JSON.parse((await mine('tools/call', { name, arguments: args })).content![0]!.text) as { data: Record<string, unknown> }).data;
    const offered = async () => (await mine('tools/list')).tools!.map(({ name }) => name).sort();
    const forMembers = Object.keys(TOOL_RIGHTS).filter((name) => TOOL_RIGHTS[name] === 'member').sort();
    expect(await offered()).toEqual(forMembers);
    for (const name of Object.keys(TOOL_RIGHTS).filter((name) => TOOL_RIGHTS[name] !== 'member')) expect(await use(name), name).toEqual({ error: WRITERS_ONLY });

    const save = () => ({ save: true, key: randomUUID() });
    const box = await add({ type: 'bin', name: 'Green box', parent: owner.place });
    const into = (await detail(owner, owner.bin)).thing.code;
    expect(await use('move', { codes: [box.code], to: into, ...save() })).toMatchObject({ saved: true });
    await done(move(writer, box.id, owner.place));
    const { lastSeenAt } = (await detail(owner, box.id)).thing;
    expect(await use('undo', { moves: [{ code: box.code, movedAt: lastSeenAt }], ...save() })).toEqual({ error: notYours[1] });
    expect(await use('labels', { setDefault: 'id' })).toEqual({ error: WRITERS_ONLY });
    expect(await use('labels', { custom: { heading: 'Hi', text: 'there' }, length: 'small' })).toEqual({ error: WRITERS_ONLY });
    expect(JSON.stringify(await use('look', { code: owner.assetCode }))).not.toContain(owner.pairing);

    await setWriter(app.db, 1, member.userId, true);
    expect(await offered()).toEqual(Object.keys(TOOL_RIGHTS).sort());
    const offer = await use('upload', { key: randomUUID() }) as { put: string; headers: Record<string, string> };
    await setWriter(app.db, 1, member.userId, false);
    expect(await refusal(fetch(offer.put, { method: 'PUT', headers: { ...offer.headers, 'content-type': 'image/png', 'content-length': String(png.length) }, body: png }))).toEqual(writersOnly);
    await pod.stop();
  });
});
