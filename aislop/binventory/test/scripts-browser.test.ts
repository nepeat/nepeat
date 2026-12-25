import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import type { Script } from '../src/shared/scripts.js';
import { startApp, type TestApp } from './helpers.js';

const directory = mkdtempSync(join(tmpdir(), 'binventory-scripts-'));
let running: TestApp;
let server: ServerType;
let browser: Browser;
let page: Page;
const problems: string[] = [];

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeAll(async () => {
  await build({ logLevel: 'error', build: { outDir: directory } });
  browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
  running = await startApp();
  const app = running.open({ site: directory });
  const cookie = sessionCookie(await createSession(running.db, running.loginId));
  const fetchSignedIn = (request: Request) => {
    const headers = new Headers(request.headers);
    headers.set('cookie', cookie);
    return app.fetch(new Request(request, { headers }));
  };
  server = await new Promise<ServerType>((resolve) => {
    const started = serve({ fetch: fetchSignedIn, hostname: '127.0.0.1', port: 0 }, () => resolve(started));
  });
  page = await browser.newPage({
    baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    viewport: { width: 1300, height: 900 },
  });
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
  page.on('pageerror', (error) => problems.push(error.message));
});
afterAll(async () => {
  await browser.close();
  if ('closeAllConnections' in server) server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await running.close();
  rmSync(directory, { recursive: true });
});

const editor = () => page.getByRole('textbox', { name: 'Script', exact: true });
const write = async (source: string) => {
  await editor().click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(source);
};
const underlined = () => page.locator('.cm-lintRange-error');

describe('writing a script', () => {
  it('colours the code and shows the example working', async () => {
    await page.goto('/scripts/new');
    const colourOf = (text: string) =>
      page.locator('.cm-line span', { hasText: text }).first().evaluate((span) => (globalThis as any).getComputedStyle(span).color as string);
    expect(new Set([await colourOf('const'), await colourOf("'SN:'"), await colourOf('startsWith')]).size).toBe(3);
    await page.getByRole('button', { name: 'Try it' }).click();
    await page.locator('.notice dd', { hasText: '0012345' }).waitFor();
  });

  it('underlines a mistake while typing', async () => {
    await write('const a = 1;\nconst b = = 2;');
    await page.getByText('Line 2: Unexpected token').waitFor();
    expect(await underlined().textContent()).toBe('=');
    await write("return { serial: 'A' };");
    await page.getByText('Line 1: “serial” is not a field').waitFor();
    expect(await underlined().textContent()).toBe('serial');
  });

  it('underlines the line that failed when the script ran', async () => {
    await write('const a = codes;\nreturn a.b.c;');
    await page.getByRole('button', { name: 'Try it' }).click();
    await page.getByRole('alert').getByText(/^Line 2: TypeError/).waitFor();
    await underlined().waitFor();
    expect(await underlined().textContent()).toBe('return a.b.c;');
    await write('return null;');
    await underlined().waitFor({ state: 'detached' });
  });

  it('keeps the shortcut keys of the page out of the editor', async () => {
    await write('');
    await page.waitForTimeout(200);
    await page.keyboard.type('// x', { delay: 120 });
    expect(await editor().textContent()).toBe('// x');
  });

  it('saves what is in the editor and opens it again', async () => {
    const source = "return { vendor: 'Example' };";
    await write(source);
    await page.getByLabel('Name').fill('Example labels');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('link', { name: 'Example labels' }).click();
    await editor().waitFor();
    expect(await editor().textContent()).toBe(source);
    expect(await running.get<Script[]>('/api/scripts')).toMatchObject([{ name: 'Example labels', source }]);
    expect(problems).toEqual([]);
  });
});
