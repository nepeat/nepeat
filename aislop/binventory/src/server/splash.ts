import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono, type Context } from 'hono';
import { html } from 'hono/html';
import type { Provider } from './settings.js';

const CONTENT = '<!--content-->';

export interface Notice {
  status: 400 | 403 | 409 | 502;
  reason: string;
  detail: string;
  /** How the cats take it. See `Temper` in src/splash/motion.ts. */
  temper?: 'judging' | 'sleepy';
}

interface SignInPage {
  /** Where the sign-in leads. */
  returnTo: string;
  notice?: Notice;
  /** The service whose account was refused, so that its button asks for another one. */
  refusedBy?: Provider;
}

/** The page for people who are not signed in. Everything it loads is public, so nothing else may be in its directory. */
export function openSplash(directory: string, providers: readonly Provider[]) {
  const page = readFileSync(join(directory, 'index.html'), 'utf8');
  if (!page.includes(CONTENT)) throw new Error(`${directory}/index.html has no place for the content`);

  const files = new Hono();
  files.get(
    '/:file{[\\w-]+\\.(js|svg|woff2)}',
    serveStatic({
      root: directory,
      rewriteRequestPath: (path) => path.replace(/^\/splash/, ''),
      onFound: (_, c) => c.header('cache-control', 'public, max-age=31536000, immutable'),
    }),
  );

  const answer = async (c: Context, notice: Notice | undefined, next: ReturnType<typeof html>) => {
    const content = await html`${
      notice &&
      html`<section data-temper="${notice.temper ?? ''}"><h2>${notice.reason}</h2><p>${notice.detail}</p></section>`
    }${next}`;
    return c.html(page.replace(CONTENT, () => String(content)), notice?.status ?? 200);
  };

  const askToSignIn = (c: Context, { returnTo, notice, refusedBy }: SignInPage) => {
    const label = ({ id, name }: Provider) => (id === refusedBy?.id ? `Pick another ${name} account` : `Login with ${name}`);
    return answer(
      c,
      notice,
      html`<form action="/auth/sign-in"><input type="hidden" name="to" value="${returnTo}" />${providers.map(
        (provider) => html`<button name="with" value="${provider.id}">${label(provider)}</button>`,
      )}</form>`,
    );
  };

  const sendBack = (c: Context, notice: Notice, { href, text }: { href: string; text: string }) =>
    answer(c, notice, html`<a class="button" href="${href}">${text}</a>`);

  return { files, askToSignIn, sendBack };
}

export type Splash = ReturnType<typeof openSplash>;
