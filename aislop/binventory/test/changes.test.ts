import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { closeSockets } from '../src/server/sockets.js';
import type { Database } from '../src/server/storage.js';
import { CHANGES_PATH, PAGE_HEADER } from '../src/shared/changes.js';
import { startApp, type TestApp } from './helpers.js';
import { labelFor, startPod, type Pod } from './printing.js';

let running: TestApp;
let pod: Pod;
let others: { pod: Pod; db: Database }[];

vi.setConfig({ testTimeout: 15_000 });

beforeEach(async () => {
  others = [];
  running = await startApp();
  pod = await startPod(running);
});
afterEach(async () => {
  await pod.stop();
  for (const { pod, db } of others) {
    await pod.stop();
    if (db !== running.db) await db.close();
  }
  await running.close();
});

const addressOf = (server: Pod, page: string) => `${server.address.replace('http', 'ws')}${CHANGES_PATH}?page=${page}`;

async function openPage(server = pod) {
  const page = randomUUID();
  const token = await createSession(running.db, running.loginId);
  const cookie = sessionCookie(token);
  const socket = new WebSocket(addressOf(server, page), { origin: server.address, headers: { cookie } });
  const heard: string[] = [];
  socket.on('message', (data) => heard.push(String(data)));
  const closed = new Promise<number>((resolve) => socket.on('close', resolve));
  await new Promise((resolve, reject) => socket.once('open', resolve).once('error', reject));
  // The first page of a server on PostgreSQL is told once, when the server begins to hear the others.
  await new Promise((resolve) => setTimeout(resolve, running.db.kind === 'postgres' ? 1300 : 0));
  heard.length = 0;
  const send = (path: string, init: RequestInit = {}) =>
    fetch(server.address + path, {
      method: 'POST',
      ...init,
      headers: { cookie, 'x-requested-with': 'XMLHttpRequest', 'content-type': 'application/json', [PAGE_HEADER]: page },
    });
  const add = (name: string) => send('/api/things', { body: JSON.stringify({ type: 'bin', name }) });
  return { heard, closed, send, add };
}
const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

describe('an open page', () => {
  it('hears that another page saved something, and not what', async () => {
    const [desktop, phone] = await Promise.all([openPage(), openPage()]);
    expect((await phone.add('Crate')).status).toBe(201);
    await expect.poll(() => desktop.heard).toEqual(['changed']);
    await wait(100);
    expect(phone.heard).toEqual([]);
  });

  it('hears nothing when nothing was saved', async () => {
    const [desktop, phone] = await Promise.all([openPage(), openPage()]);
    const bin = await running.add({ type: 'bin', name: 'Tote' });
    await expect.poll(() => desktop.heard.length).toBe(1);
    await wait(1100);
    expect((await phone.add('x'.repeat(201))).status).toBe(400);
    expect((await phone.send('/api/overview', { method: 'GET' })).status).toBe(200);
    expect((await phone.send('/api/print/jobs', { body: JSON.stringify(labelFor(bin.id)) })).status).toBe(201);
    await wait(200);
    expect(desktop.heard).toEqual(['changed']);
  });

  it('hears about the taps that were saved before one that was refused', async () => {
    const wire = await running.add({ type: 'consumable', name: 'Wire', quantity: 1 });
    await running.send('PATCH', `/api/things/${wire.id}`, { quantity: Number.MAX_SAFE_INTEGER });
    const [desktop, phone] = await Promise.all([openPage(), openPage()]);
    const taps = [-1, 2].map((by) => ({ by, key: randomUUID() }));
    expect((await phone.send(`/api/things/${wire.id}/stock`, { body: JSON.stringify(taps) })).status).toBe(409);
    expect((await running.thing(wire.id)).quantity).toBe(Number.MAX_SAFE_INTEGER - 1);
    await expect.poll(() => desktop.heard).toEqual(['changed']);
  });

  it('hears about many quick saves a few times, and always after the last', async () => {
    const [desktop, phone] = await Promise.all([openPage(), openPage()]);
    for (let index = 0; index < 20; index++) await phone.add(`Crate ${index}`);
    await wait(1300);
    expect(desktop.heard.length).toBeGreaterThan(1);
    expect(desktop.heard.length).toBeLessThan(5);
  });

  it('hears what was saved through another server', async () => {
    const db = running.db.kind === 'postgres' ? running.connect() : running.db;
    const other = await startPod(running, { db });
    others.push({ pod: other, db });
    const [desktop, phone] = await Promise.all([openPage(), openPage(other)]);
    await phone.add('Crate');
    await expect.poll(() => desktop.heard).toEqual(['changed']);
  });

  it('hears nothing after the person has signed out, or lost the login', async () => {
    const [desktop, phone] = await Promise.all([openPage(), openPage()]);
    expect((await desktop.send('/auth/sign-out')).status).toBe(204);
    await phone.add('Crate');
    expect(await desktop.closed).toBe(1008);
    expect(desktop.heard).toEqual([]);

    const tablet = await openPage();
    await running.db.run('DELETE FROM logins WHERE id = ?', running.loginId);
    await running.db.announce('');
    expect(await tablet.closed).toBe(1008);
    expect(tablet.heard).toEqual([]);
  });
});

it('sends a page to another server when its own stops, also one that was just connecting', async () => {
  const early = await openPage();
  closeSockets(pod.sockets);
  expect(await early.closed).toBe(1012);
  expect(await (await openPage()).closed).toBe(1012);
});

it('is only for pages of the app, with a session', async () => {
  const cookie = sessionCookie(await createSession(running.db, running.loginId));
  const open = (headers: Record<string, string>) =>
    new Promise<number | 'open'>((resolve) => {
      const socket = new WebSocket(addressOf(pod, 'a'), { headers });
      socket.on('open', () => (socket.terminate(), resolve('open')));
      socket.on('unexpected-response', (_, response) => resolve(response.statusCode!));
      socket.on('error', () => undefined);
    });
  expect(await open({ cookie, origin: 'https://other.example.com' })).toBe(403);
  expect(await open({ origin: pod.address })).toBe(401);
  expect(await open({ cookie, origin: pod.address })).toBe('open');
  expect(await open({ cookie, origin: pod.address, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'websocket' })).toBe('open');
  expect((await running.request(CHANGES_PATH)).status).toBe(426);
});
