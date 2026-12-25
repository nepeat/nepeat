import type { AddressInfo } from 'node:net';
import { serve, type ServerType } from '@hono/node-server';
import { chromium } from 'playwright-core';
import type { AppOptions } from '../src/server/app.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { startApp } from './helpers.js';

export const launchChromium = (args: string[] = []) =>
  chromium.launch({ args }).catch(() => chromium.launch({ args, channel: 'chrome' }));

export async function serveBrowserApp(site: string, options: Partial<AppOptions> = {}) {
  const running = await startApp();
  try {
    const app = running.open({ site, ...options });
    const cookie = sessionCookie(await createSession(running.db, running.loginId));
    const server = await new Promise<ServerType>((resolve) => {
      const started = serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch: (request) => {
          const headers = new Headers(request.headers);
          headers.set('cookie', cookie);
          return app.fetch(new Request(request, { headers }));
        },
      }, () => resolve(started));
    });
    return {
      running,
      address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      close: async () => {
        await new Promise((resolve) => {
          server.close(resolve);
          if ('closeAllConnections' in server) server.closeAllConnections();
        });
        await running.close();
      },
    };
  } catch (error) {
    await running.close();
    throw error;
  }
}
