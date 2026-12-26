import { randomUUID } from 'node:crypto';
import { upgradeWebSocket } from '@hono/node-server';
import { Hono, type MiddlewareHandler } from 'hono';
import type { WSContext } from 'hono/ws';
import { WebSocket, WebSocketServer } from 'ws';
import {
  answerInput,
  fromComputer,
  sendLabelInput,
  SIGNED_OUT,
  type FromComputer,
  type ToComputer,
} from '../shared/printing.js';
import { fail, readBody, type Actor, type AppEnv } from './context.js';
import {
  answerJobs,
  goodbye,
  readPrinting,
  reportStatus,
  saveResult,
  sendLabel,
  takeJob,
  welcome,
  type Connection,
} from './printing.js';
import { isActive } from './sessions.js';
import type { Database } from './storage.js';

const SECOND = 1000;
/** Jobs that arrive through another server are found this often. */
const LOOK_EVERY = 1 * SECOND;
/** Cloudflare closes a WebSocket after about 100 silent seconds. */
const PING_EVERY = 20 * SECOND;
const SILENT_FOR = 45 * SECOND;

const POLICY_VIOLATION = 1008;
const SERVER_ERROR = 1011;
const SERVER_RESTARTS = 1012;
const REPLACED = 4002;

export const createSocketServer = () => new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

/** Lets the pages connect to another server right away. */
export function closeSockets(sockets: WebSocketServer): void {
  for (const socket of sockets.clients) {
    socket.close(SERVER_RESTARTS);
    setTimeout(() => socket.terminate(), 2 * SECOND).unref();
  }
}

/** A browser sends the login cookie with a WebSocket from any website, so only the app's own pages may open one. */
export const requireOwnSocket =
  (publicUrl: string): MiddlewareHandler =>
  async (c, next) => {
    if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') throw fail(426, 'This address needs a WebSocket');
    if (c.req.header('origin') !== new URL(publicUrl).origin) throw fail(403, 'Open this from the binventory app');
    return next();
  };

export function printRoutes(db: Database) {
  const offers = new Set<() => void>();
  const offerJobs = () => offers.forEach((offer) => offer());
  let looking: NodeJS.Timeout | undefined;

  const serveComputer = (session: string) => {
    let connection: Connection | undefined;
    let isReady = false;
    let isOffering = false;
    let heardAt = Date.now();
    let pinging: NodeJS.Timeout;
    let last: Promise<unknown> = Promise.resolve();

    const isOpen = (socket: WSContext) => socket.readyState === WebSocket.OPEN;
    const send = (socket: WSContext, message: ToComputer) => socket.send(JSON.stringify(message));
    const inTurn = (socket: WSContext, work: () => Promise<void>) => {
      last = last.then(work).catch((error: unknown) => {
        console.error('A printing computer was disconnected:', error instanceof Error ? error.message : error);
        isReady = false;
        socket.close(SERVER_ERROR);
      });
    };

    const offerTo = (socket: WSContext) => () => {
      if (!isReady || isOffering) return;
      isOffering = true;
      inTurn(socket, async () => {
        try {
          if (!isReady || !connection || !isOpen(socket)) return;
          const job = await takeJob(db, connection);
          if (!job) return;
          isReady = false;
          if (isOpen(socket)) return send(socket, { type: 'job', ...job });
          const { job: id, attempt } = job;
          await saveResult(db, connection, { type: 'result', job: id, attempt, outcome: 'returned', problem: null });
        } finally {
          isOffering = false;
        }
      });
    };
    let offer = () => {};

    const receive = async (socket: WSContext, message: FromComputer) => {
      if (message.type === 'hello') {
        connection = await welcome(db, randomUUID(), message);
        isReady = message.problem === null && message.holding.length === 0;
      } else if (!connection) {
        return socket.close(POLICY_VIOLATION);
      } else if (message.type === 'status') {
        if (!(await isActive(db, session))) return socket.close(SIGNED_OUT);
        if (!(await reportStatus(db, connection, message.problem))) return socket.close(REPLACED);
        isReady = message.problem === null;
      } else {
        if (!(await saveResult(db, connection, message))) return socket.close(REPLACED);
        send(socket, { type: 'saved', job: message.job, attempt: message.attempt });
        isReady = message.outcome === 'printed';
      }
      offer();
    };

    return {
      onOpen(_: Event, socket: WSContext) {
        offer = offerTo(socket);
        offers.add(offer);
        looking ??= setInterval(offerJobs, LOOK_EVERY);
        pinging = setInterval(() => {
          if (Date.now() - heardAt > SILENT_FOR) (socket.raw as { terminate(): void }).terminate();
          else send(socket, { type: 'ping' });
        }, PING_EVERY);
      },
      onMessage({ data }: MessageEvent, socket: WSContext) {
        heardAt = Date.now();
        inTurn(socket, async () => {
          const message = fromComputer.safeParse(JSON.parse(String(data)));
          if (message.success) await receive(socket, message.data);
          else socket.close(POLICY_VIOLATION);
        });
      },
      onClose() {
        clearInterval(pinging);
        offers.delete(offer);
        if (offers.size === 0) {
          clearInterval(looking);
          looking = undefined;
        }
        isReady = false;
        last = last.then(() => connection && goodbye(db, connection)).catch(() => undefined);
      },
    };
  };

  const app = new Hono<AppEnv>();
  app.get('/', async (c) => c.json(await readPrinting(db)));
  app.get('/socket', upgradeWebSocket((c) => serveComputer((c.get('session') as AppEnv['Variables']['session']).id)));

  const actor = (userId: number): Actor => ({ db, userId, now: Date.now() });
  app.post('/jobs', async (c) => {
    const sent = await sendLabel(actor(c.get('session').userId), await readBody(c, sendLabelInput));
    offerJobs();
    return c.json(sent, 201);
  });
  app.post('/answers', async (c) => {
    await answerJobs(actor(c.get('session').userId), await readBody(c, answerInput));
    offerJobs();
    return c.json(await readPrinting(db));
  });
  return app;
}
