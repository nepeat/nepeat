import { upgradeWebSocket } from '@hono/node-server';
import { Hono, type MiddlewareHandler } from 'hono';
import type { WSContext } from 'hono/ws';
import { WebSocket } from 'ws';
import { PAGE_HEADER, type ToPage } from '../shared/changes.js';
import type { AppEnv } from './context.js';
import { inHousehold, requireHousehold } from './households.js';
import { isActive } from './sessions.js';
import { PING_EVERY, POLICY_VIOLATION, SERVER_ERROR, SILENT_FOR } from './sockets.js';
import type { Database } from './storage.js';

/** Many quick saves are told as a few. */
const TELL_EVERY = 1000;
/** These send something and save nothing that a page shows. The labels to print have their own way to stay current. */
const SAVES_NOTHING = /^\/api\/(print|labels|lookup|search|receipt-reading|scripts\/(try|offer|write))(\/|$)/;

/** This saves one change after the other, so something can be saved before one that is refused. */
const SAVES_IN_PARTS = /^\/api\/things\/[^/]+\/stock$/;

export const announceChanges =
  (db: Database): MiddlewareHandler =>
  async (c, next) => {
    await next();
    const isRead = c.req.method === 'GET' || c.req.method === 'HEAD';
    // Before the answer, because a server that stops waits only for open requests.
    if (!isRead && c.req.path !== '/api/cat/visit' && (c.res.ok || SAVES_IN_PARTS.test(c.req.path)) && !SAVES_NOTHING.test(c.req.path)) await db.announce(c.req.header(PAGE_HEADER) ?? '');
  };

export function changeRoutes(db: Database) {
  const build = process.env['COMMIT'] || 'local';
  const servePage = (household: number, session: string, page: string | undefined, version: string | undefined) => {
    let heardAt = Date.now();
    let pinging: NodeJS.Timeout;
    let resting: NodeJS.Timeout | undefined;
    let isDue = false;
    let stopListening = () => {};

    const say = async (socket: WSContext, message: ToPage) => {
      try {
        if (!(await inHousehold(household, () => isActive(db, session)))) return socket.close(POLICY_VIOLATION);
        if (socket.readyState === WebSocket.OPEN) socket.send(message);
      } catch {
        socket.close(SERVER_ERROR);
      }
    };

    return {
      onOpen(_: Event, socket: WSContext) {
        if (version) socket.send(version === build ? 'current' : 'updated');
        const tell = () => {
          isDue = resting !== undefined;
          if (isDue) return;
          void say(socket, 'changed');
          resting = setTimeout(() => {
            resting = undefined;
            if (isDue) tell();
          }, TELL_EVERY);
        };
        stopListening = inHousehold(household, () => db.listen((savedBy) => {
          if (savedBy === null || savedBy !== page) tell();
        }));
        pinging = setInterval(() => {
          if (Date.now() - heardAt > SILENT_FOR) (socket.raw as { terminate(): void }).terminate();
          else void say(socket, 'ping');
        }, PING_EVERY);
      },
      onMessage() {
        heardAt = Date.now();
      },
      onClose() {
        stopListening();
        clearInterval(pinging);
        clearTimeout(resting);
      },
    };
  };

  const app = new Hono<AppEnv>();
  app.get('/', upgradeWebSocket((c) =>
    servePage(requireHousehold(), (c.get('session') as AppEnv['Variables']['session']).id, c.req.query('page'), c.req.query('build')),
  ));
  return app;
}
