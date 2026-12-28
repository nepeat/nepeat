import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { serve, type ServerType } from '@hono/node-server';
import WebSocket from 'ws';
import { closeSockets, createSocketServer } from '../src/server/sockets.js';
import type { AppOptions } from '../src/server/app.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import {
  pictureBytes,
  SOCKET_PATH,
  type FromComputer,
  type PrintOverview,
  type SendLabelInput,
  type ToComputer,
} from '../src/shared/printing.js';
import { SETTINGS, type TestApp } from './helpers.js';

/** A running server with its own WebSockets, like one pod. With a cookie, every request counts as signed in. */
export async function startPod(running: TestApp, options: Partial<AppOptions> = {}, cookie?: string, port = 0) {
  const sockets = createSocketServer();
  let answer: ReturnType<TestApp['open']>['fetch'];
  const signIn = (request: Request) => {
    if (!cookie) return request;
    const headers = new Headers(request.headers);
    headers.set('cookie', cookie);
    return new Request(request, { headers });
  };
  const server = await new Promise<ServerType>((resolve) => {
    const started = serve(
      { fetch: (request, env) => answer(signIn(request), env), hostname: '127.0.0.1', port, websocket: { server: sockets } },
      () => resolve(started),
    );
  });
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  answer = running.open({ signIn: { ...SETTINGS, publicUrl: address }, ...options }).fetch;
  return {
    address,
    sockets,
    stop: async () => {
      closeSockets(sockets);
      await new Promise((resolve) => {
        server.close(resolve);
        // Chrome keeps a spare connection, and the server would wait for it.
        if ('closeAllConnections' in server) server.closeAllConnections();
      });
    },
  };
}

export type Pod = Awaited<ReturnType<typeof startPod>>;

export const labelFor = (thing: string, length: Exclude<SendLabelInput['length'], 25> = 75): SendLabelInput => ({
  request: randomUUID(),
  thing,
  length,
  picture: Buffer.alloc(pictureBytes(length), 0xff).toString('base64'),
});

export const readJobs = async (running: TestApp) => (await running.get<PrintOverview>('/api/print')).jobs;

export const queue500More = (running: TestApp, job: number) =>
  running.db.run(
    `WITH RECURSIVE batch(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM batch WHERE n < 500)
     INSERT INTO print_jobs (request, thing_id, length, picture, sent_by, created_at, asked_at, changed_at)
     SELECT 'batch-' || n, thing_id, length, picture, sent_by, created_at, asked_at, changed_at
     FROM batch CROSS JOIN print_jobs WHERE id = ?`,
    job,
  );

/** The computer's side of the WebSocket, without a printer. */
export async function connectComputer(
  running: TestApp,
  pod: Pod,
  { computer = randomUUID() as string, page = randomUUID() as string, problem = null as string | null, holding = [] as { job: number; attempt: number }[] } = {},
) {
  const cookie = sessionCookie(await createSession(running.db, running.loginId));
  const socket = new WebSocket(pod.address.replace('http', 'ws') + SOCKET_PATH, { origin: pod.address, headers: { cookie } });
  const received: ToComputer[] = [];
  socket.on('message', (data) => received.push(JSON.parse(String(data)) as ToComputer));
  const closed = new Promise<number>((resolve) => socket.on('close', resolve));
  await new Promise((resolve, reject) => socket.once('open', resolve).once('error', reject));
  const send = (message: FromComputer) => socket.send(JSON.stringify(message));
  send({ type: 'hello', computer, name: 'Laptop', page, holding, problem });
  return {
    computer,
    page,
    socket,
    closed,
    send,
    received,
    jobs: () => received.filter((message) => message.type === 'job'),
    cookie,
  };
}
