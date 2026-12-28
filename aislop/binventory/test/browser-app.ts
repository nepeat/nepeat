import type { AddressInfo } from 'node:net';
import { serve, type ServerType } from '@hono/node-server';
import { chromium, type Browser, type Page } from 'playwright-core';
import { vi } from 'vitest';
import type { AppOptions } from '../src/server/app.js';
import { openDirectory } from '../src/server/directory.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { createSocketServer } from '../src/server/sockets.js';
import { SETTINGS, startApp } from './helpers.js';

export async function launchChromium(args: string[] = []): Promise<Browser> {
  const browser = await chromium.launch({ args }).catch(() => chromium.launch({ args, channel: 'chrome' }));
  // Less than a test may take, so that the error says which step hangs.
  return browser.on('context', (context) => context.setDefaultTimeout(20_000));
}

/** Outside of this module, because each test file has its own copy of it. */
const shared = globalThis as { openedBrowsers?: Map<string, Promise<Browser>> };

/** One browser for all files that run in this process and need the same options. It closes with the process. */
export function openChromium(args: string[] = []): Promise<Browser> {
  const browsers = (shared.openedBrowsers ??= new Map());
  const options = args.join(' ');
  if (!browsers.has(options)) browsers.set(options, launchChromium(args));
  return browsers.get(options)!;
}

/** The picture of the first label on the page. Its canvas is there, but empty, before the label is drawn. */
export const drawnLabel = (page: Page) => vi.waitFor(async () => {
  const picture = await page.evaluate<string | undefined>(`(() => {
    const canvas = document.querySelector('canvas.label-preview');
    if (!canvas) return;
    const { width, height } = canvas;
    const empty = Object.assign(document.createElement('canvas'), { width, height });
    const picture = canvas.toDataURL();
    return picture === empty.toDataURL() ? undefined : picture;
  })()`);
  if (!picture) throw new Error('The label is not drawn');
  return picture;
}, { timeout: 10_000 });

export async function serveBrowserApp(site: string, input: Partial<AppOptions> | ((app: Awaited<ReturnType<typeof startApp>>) => Partial<AppOptions>) = {}) {
  const running = await startApp();
  try {
    const options = typeof input === 'function' ? input(running) : input;
    let app = running.open({ site, ...options });
    const cookie = sessionCookie(await createSession(running.db, running.loginId));
    const server = await new Promise<ServerType>((resolve) => {
      const started = serve({
        hostname: '127.0.0.1',
        port: 0,
        websocket: { server: createSocketServer() },
        fetch: (request, env) => {
          const headers = new Headers(request.headers);
          headers.set('cookie', cookie);
          if (headers.has('origin')) headers.set('origin', SETTINGS.publicUrl);
          return app.fetch(new Request(request, { headers }), env);
        },
      }, () => resolve(started));
    });
    return {
      running,
      address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      files: openDirectory(running.directory),
      /** Puts another build of the app in place of this one. */
      update: (next: string) => {
        app = running.open({ site: next, ...options });
      },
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
