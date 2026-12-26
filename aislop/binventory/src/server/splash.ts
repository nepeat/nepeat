import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono, type Context } from 'hono';
import { html } from 'hono/html';
import type { Provider } from './settings.js';

const BUTTONS = '<!--sign-in-->';

/** The page for people who are not signed in. Everything it loads is public, so nothing else may be in its directory. */
export function openSplash(directory: string, providers: readonly Provider[]) {
  const page = readFileSync(join(directory, 'index.html'), 'utf8');
  if (!page.includes(BUTTONS)) throw new Error(`${directory}/index.html has no place for the sign-in buttons`);

  const files = new Hono();
  files.get(
    '/:file{[\\w-]+\\.(js|svg|woff2)}',
    serveStatic({
      root: directory,
      rewriteRequestPath: (path) => path.replace(/^\/splash/, ''),
      onFound: (_, c) => c.header('cache-control', 'public, max-age=31536000, immutable'),
    }),
  );

  const show = async (c: Context, returnTo: string) => {
    const buttons = await html`<input type="hidden" name="to" value="${returnTo}" />${providers.map(
      ({ id, name }) => html`<button name="with" value="${id}">Login with ${name}</button>`,
    )}`;
    return c.html(page.replace(BUTTONS, () => String(buttons)));
  };

  return { files, show };
}
