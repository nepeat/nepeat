import type { MiddlewareHandler } from 'hono';
import { WebSocketServer, type WebSocket } from 'ws';
import { fail } from './context.js';

const SECOND = 1000;
/** Cloudflare closes a WebSocket after about 100 silent seconds. */
export const PING_EVERY = 20 * SECOND;
export const SILENT_FOR = 45 * SECOND;

export const POLICY_VIOLATION = 1008;
export const SERVER_ERROR = 1011;
const SERVER_RESTARTS = 1012;

export const createSocketServer = () => new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

/** Lets the pages connect to another server right away, also those that were still connecting to this one. */
export function closeSockets(sockets: WebSocketServer): void {
  const close = (socket: WebSocket) => {
    socket.close(SERVER_RESTARTS);
    setTimeout(() => socket.terminate(), 2 * SECOND).unref();
  };
  sockets.clients.forEach(close);
  sockets.on('connection', close);
}

/** A browser sends the login cookie with a WebSocket from any website, so only the app's own pages may open one. */
export const requireOwnSocket =
  (publicUrl: string): MiddlewareHandler =>
  async (c, next) => {
    if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') throw fail(426, 'This address needs a WebSocket');
    if (c.req.header('origin') !== new URL(publicUrl).origin) throw fail(403, 'Open this from the binventory app');
    return next();
  };
