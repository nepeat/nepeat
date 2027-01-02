import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMember } from '../src/server/households.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import type { Lot } from '../src/shared/lots.js';
import type { Thing } from '../src/shared/types.js';
import { save, startAssistant } from './assistant.js';
import { ask, newLogin } from './crossing-data.js';
import type { TestApp } from './helpers.js';

const LOT: Lot = { number: 'T-1', date: '2031-05', kind: 'best_by', quantity: 5 };

let pod: Awaited<ReturnType<typeof startAssistant>>;
let app: TestApp;
let bin: Thing;
let cookies: Record<'mia' | 'finn', string>;
const join = async (name: string) => {
  const { userId, loginId } = await newLogin(app, name);
  await addMember(app.db, 1, userId, { writer: false });
  return sessionCookie(await createSession(app.db, loginId));
};

beforeAll(async () => {
  pod = await startAssistant();
  app = pod.app;
  bin = await app.add({ type: 'bin', name: 'Parts tin' });
  cookies = { mia: await join('mia'), finn: await join('finn') };
});
afterAll(() => pod.close());

const supply = (more: object = {}) => app.add({ type: 'consumable', name: 'Screws', parent: bin.id, quantity: 40, ...more });
const send = (who: keyof typeof cookies, { id }: Thing, path: string, body: object, key: string = randomUUID()) =>
  ask(app.open(), cookies[who], 'POST', `/api/things/${id}/${path}`, body, { headers: { 'idempotency-key': key } });
const count = async (thing: Thing, number: number, was: number | string, key?: string) => {
  const response = await send('mia', thing, 'stock/count', { count: number, was }, key);
  expect(response.status).toBe(200);
  return await response.json() as Thing & { usedAt?: number };
};
const latest = async ({ id }: Thing) => (await app.detail(id)).history[0]!;
const refused = async (response: Response) => [response.status, (await response.json() as { error: string }).error];
const inBin = async () => (await app.detail(bin.id)).contents.map(({ id }) => id);

describe('a member who counted', () => {
  it('sets the number once, keeps it as a count, and takes back only their own', async () => {
    const screws = await supply();
    const key = randomUUID();
    expect((await count(screws, 37, 40, key)).quantity).toBe(37);
    expect((await count(screws, 37, 40, key)).quantity).toBe(37);
    const event = await latest(screws);
    expect(event).toMatchObject({ type: 'counted', actor: 'mia', detail: { previousQuantity: 40, left: 37 } });
    expect(event.detail).not.toHaveProperty('was');
    expect(await refused(await send('finn', screws, 'stock/undo', { correction: event.id }))).toEqual([403, 'Only writers can undo what somebody else did.']);
    expect((await send('mia', screws, 'stock/undo', { correction: event.id })).status).toBe(200);
    expect((await app.thing(screws.id)).quantity).toBe(40);
    expect((await latest(screws)).detail).toEqual({ previousQuantity: 37, left: 40, correctionUndone: true });
    expect((await send('mia', screws, 'stock/undo', { correction: event.id })).status).toBe(409);
  });

  it('does not overwrite what somebody else did in between', async () => {
    const screws = await supply();
    await app.act(screws.id, 'pick', { take: 3 });
    expect(await refused(await send('mia', screws, 'stock/count', { count: 35, was: 40 }))).toEqual([409, 'There are 37 now, because somebody changed it. Check your count.']);
    expect((await app.thing(screws.id)).quantity).toBe(37);
  });

  it('does not take a count back after somebody saw the item in its bin', async () => {
    const screws = await supply();
    await count(screws, 37, 40);
    const { id } = await latest(screws);
    expect((await app.send('POST', `/api/things/${bin.id}/count`, { startedAt: Date.now() + 5000, seen: await inBin() })).status).toBe(200);
    expect((await send('mia', screws, 'stock/undo', { correction: id })).status).toBe(409);
    expect((await app.thing(screws.id)).quantity).toBe(37);
  });

  it('confirms a number that was right', async () => {
    const screws = await supply();
    await count(screws, 40, 40);
    expect((await latest(screws)).detail).toEqual({ left: 40 });
    expect((await send('mia', screws, 'stock/undo', { correction: (await latest(screws)).id })).status).toBe(409);
  });

  it.each(['stock/undo', 'correction'])('takes the last one out of its bin with 0, and brings it back with %s', async (way) => {
    const screws = await supply({ quantity: 2 });
    const taken = await supply({ name: 'Nails', quantity: 2 });
    const none = await count(screws, 0, 2);
    const same = await app.act(taken.id, 'pick', { take: 2 });
    const state = ({ quantity, level, parent, sighting, usedAt, lastSeenAt }: Thing & { usedAt?: number }) => ({ quantity, level, parent, sighting, isUsedNow: usedAt === lastSeenAt });
    expect(state(none)).toEqual(state(same as Thing));
    expect(await inBin()).not.toContain(screws.id);
    const undo = way === 'correction' ? { correction: (await latest(screws)).id } : { usedAt: none.usedAt };
    expect((await send('mia', screws, 'stock/undo', undo)).status).toBe(200);
    expect(await app.thing(screws.id)).toMatchObject({ quantity: 2, parent: bin.id });
    expect((await latest(screws)).detail).toEqual({ previousQuantity: 0, left: 2, correctionUndone: true });
    expect(await inBin()).toContain(screws.id);
  });

  it.each([[37, 'correction'], [0, 'correction'], [0, 'usedAt']])('replaces an estimate with %i, and brings the estimate back by its %s', async (number, way) => {
    const washers = await app.add({ type: 'consumable', name: 'Washers', parent: bin.id, estimate: '>95', level: 'low' });
    const counted = await count(washers, number, '>95');
    expect(counted).toMatchObject({ quantity: number, level: null });
    expect(counted.estimate ?? null).toBeNull();
    const event = await latest(washers);
    expect(event.detail).toEqual({ previousEstimate: '>95', left: number });
    expect((await send('mia', washers, 'stock/undo', way === 'usedAt' ? { usedAt: counted.usedAt } : { correction: event.id })).status).toBe(200);
    expect(await app.thing(washers.id)).toMatchObject({ quantity: null, estimate: '>95', level: 'low', parent: bin.id });
  });

  it.each([3, 0])('counts one lot as %i and takes that back', async (number) => {
    const other = { ...LOT, number: 'T-2', quantity: number ? 2 : 0 };
    const treats = await app.add({ type: 'consumable', food: true, name: 'Treats', parent: bin.id, lots: [LOT, other] });
    const before = (await app.thing(treats.id)).lots;
    expect((await send('mia', treats, 'lot', { action: 'count', lot: LOT, amount: number })).status).toBe(200);
    const event = await latest(treats);
    expect(event.detail).toMatchObject({ previousLot: 5, lotLeft: number, left: number + other.quantity });
    expect((await send('finn', treats, 'stock/undo', { correction: event.id })).status).toBe(403);
    expect((await send('mia', treats, 'stock/undo', { correction: event.id })).status).toBe(200);
    expect(await app.thing(treats.id)).toMatchObject({ lots: before, quantity: 5 + other.quantity, parent: bin.id });
    expect((await latest(treats)).detail).toEqual({ lot: LOT, lotLeft: 5, left: 5 + other.quantity, correctionUndone: true });
  });

  it('cannot give a number to what has none, or to a whole item with lots', async () => {
    const level = await app.add({ type: 'consumable', name: 'Glue', level: 'low' });
    const asset = await app.add({ name: 'Lamp' });
    const treats = await app.add({ type: 'consumable', food: true, name: 'Treats', lots: [LOT] });
    for (const thing of [level, asset, treats]) expect((await send('mia', thing, 'stock/count', { count: 3, was: 5 })).status).toBe(409);
    const screws = await supply();
    for (const body of [{ count: -1, was: 40 }, { count: 1.5, was: 40 }, { count: 3 }, { count: 3, was: 40, name: 'x' }]) {
      expect((await send('mia', screws, 'stock/count', body)).status).toBe(400);
    }
  });
});

it('lets an assistant type a count, for a number, an estimate and a lot', async () => {
  const [screws, washers, treats] = [
    await supply(), await app.add({ type: 'consumable', name: 'Washers', estimate: '>95' }),
    await app.add({ type: 'consumable', food: true, name: 'Treats', lots: [LOT] }),
  ];
  expect(await pod.assistant('stock', { changes: [{ code: screws.code, count: 37 }, { code: washers.code, count: 90 }, { code: treats.code, count: 4, lot: LOT }], ...save() }))
    .not.toHaveProperty('error');
  expect(await Promise.all([screws, washers, treats].map(async ({ id }) => (await app.thing(id)).quantity))).toEqual([37, 90, 4]);
  expect((await latest(screws)).detail).toEqual({ previousQuantity: 40, left: 37 });
  expect(await pod.assistant('stock', { changes: [{ code: treats.code, count: 4 }], ...save() })).toHaveProperty('error', expect.stringContaining('counted by lot'));
});
