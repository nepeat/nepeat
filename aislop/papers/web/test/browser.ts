import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openBrowser } from '@aislop/frontend/shots/browser';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished } from 'vitest';
import { build, preview, type PreviewServer } from 'vite';
import { createMock } from '../dev/mock/index.js';
import type { Catalog, Change, Paper } from '../src/shared/types.js';

type Answer = Response | 'none' | 'lost' | undefined;
/** Stands between the page and the invented server. `undefined` lets a request through. */
export type Between = (method: string, path: string, next: () => Promise<Response>, body: RequestInit['body']) => Answer | Promise<Answer>;

export const failure = (status: number, error = 'Broken on purpose') => Response.json({ error }, { status });

/** The real build in a browser. `BROWSER=webkit` runs the same tests in WebKit, when it is installed. */
export function browserTests() {
  let browser: Browser;
  let server: PreviewServer;
  let outDir: string;
  beforeAll(async () => {
    browser = await openBrowser(process.env['BROWSER'] === 'webkit');
    outDir = await mkdtemp(join(tmpdir(), 'papers-'));
    await build({ logLevel: 'silent', build: { outDir } });
    server = await preview({ logLevel: 'silent', build: { outDir }, preview: { host: '127.0.0.1', port: 0 } });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    await server?.close();
    if (outDir) await rm(outDir, { recursive: true });
  }, 60_000);

  return async function open({ width = 382, height = 580, between }: { width?: number; height?: number; between?: Between } = {}) {
    const mock = createMock();
    const home = { between, log: [] as string[] };
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 1104, reducedMotion: 'reduce' });
    onTestFinished(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    onTestFinished(() => expect(errors).toEqual([]));
    await page.route('**/api/v1/**', async route => {
      const request = route.request();
      const { pathname, search } = new URL(request.url());
      const path = pathname.slice('/api/v1'.length) + search;
      const type = await request.headerValue('content-type');
      const data = request.postDataBuffer();
      const body = type?.startsWith('multipart/') && data ?
        await new Response(new Uint8Array(data), { headers: { 'Content-Type': type } }).formData() : request.postData() ?? undefined;
      const next = () => mock.request(pathname + search, { method: request.method(), body });
      home.log.push(`${request.method()} ${path}`);
      const answer = await home.between?.(request.method(), path, next, body) ?? await next();
      if (answer === 'none') return;
      if (answer === 'lost') return route.abort('connectionreset');
      await route.fulfill({ status: answer.status, headers: Object.fromEntries(answer.headers), body: Buffer.from(await answer.arrayBuffer()) });
    });
    const { port } = server.httpServer.address() as { port: number };
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.locator('.today').waitFor();
    const get = async <T>(path: string): Promise<T> => (await mock.request(`/api/v1${path}`)).json();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const visit = (name: string) => page.locator('nav button').filter({ hasText: name }).click();
    return Object.assign(home, {
      page,
      button,
      visit,
      /** Turns redaction on. */
      redact: async () => {
        if (width < 1104) await visit('More');
        await button('Settings').click();
        await page.locator('.settings').getByRole('checkbox', { name: 'Redaction' }).check();
        await button('Close').click();
      },
      open: async (id: string) => {
        const card = page.locator(`[data-id="${id}"]`).first();
        await card.evaluate(node => node.scrollIntoView({ block: 'center' }));
        await card.locator('.over').evaluate((node: HTMLElement) => node.click());
        await page.locator('.paper h1').waitFor();
      },
      /** The entry in the menu of the open paper. */
      reparse: async () => {
        await button('Paper actions').click();
        await page.locator('.arrange .row').filter({ hasText: 'Reparse' }).click();
      },
      catalog: () => get<Catalog>('/catalog'),
      paper: (id: string) => get<Paper>(`/papers/${id}`),
      /** What another tab or person does. */
      elsewhere: async (id: string, change: Omit<Extract<Change, { action: 'correct' }>, 'revision' | 'action' | 'place'>) => {
        const { revision } = await get<Paper>(`/papers/${id}`);
        await mock.request(`/api/v1/papers/${id}/changes`, {
          method: 'POST', body: JSON.stringify({ revision, action: 'correct', place: null, ...change }),
        });
      },
    });
  };
}

export type Home = Awaited<ReturnType<ReturnType<typeof browserTests>>>;

export const question = (page: Page) => page.locator('.asking h2');
export const answered = (home: Home) => home.log.filter(line => line.endsWith('/changes'));
