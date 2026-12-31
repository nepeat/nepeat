import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, it, vi } from 'vitest';
import { prepareZXingModule } from 'zxing-wasm/writer';
import { CLEAR, render, type Label } from '../bench/scene.js';
import { keepAssets } from '../src/server/assets.js';
import type { Claude } from '../src/server/claude.js';
import type { Thing } from '../src/shared/types.js';
import { launchChromium, serveBrowserApp } from './browser-app.js';
import { toBmp, writeFeed } from './camera-feed.js';

const directory = mkdtempSync(join(tmpdir(), 'binventory-update-'));
const before = inject('site');
const after = join(directory, 'after');
let browser: Browser;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let shelf: Thing;
const readLabel = vi.fn<Claude['readLabel']>();
const ask = vi.fn<Claude['ask']>();

const SERIAL = 'EX7700123';
const OUTDATED = 'Binventory was updated while this page was open. Reload it to go on.';

vi.setConfig({ testTimeout: 40_000, hookTimeout: 60_000 });

/** The same app with other file names, as after a change to its code. */
const next = {
  entryFileNames: 'assets/next-[name]-[hash].js',
  chunkFileNames: 'assets/next-[name]-[hash].js',
  assetFileNames: 'assets/next-[name]-[hash][extname]',
};

const draw = (label: Label, pixelsPerModule: number) =>
  render({
    width: 720,
    height: 720,
    seed: 5,
    placed: [{ label, pose: { x: 0, y: 0, rotation: 0, tilt: 0, tiltAxis: 0, pixelsPerModule } }],
    conditions: CLEAR,
  });

beforeAll(async () => {
  const wasm = readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/writer/zxing_writer.wasm'));
  prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(wasm).buffer } });
  await build({
    logLevel: 'error',
    build: { outDir: after, rollupOptions: { output: next } },
    worker: { rollupOptions: { output: next } },
  });
  const feed = join(directory, 'feed.y4m');
  writeFeed(feed, [{ picture: await draw({ format: 'QRCode', text: 'https://bins.example.com/BIN-001' }, 5), seconds: 1 }]);
  browser = await launchChromium([
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    `--use-file-for-fake-video-capture=${feed}`,
  ]);
});
afterAll(async () => {
  await browser?.close();
  rmSync(directory, { recursive: true });
});

beforeEach(async () => {
  readLabel.mockReset();
  ask.mockReset();
  app = await serveBrowserApp(before, { claude: { host: 'claude.example.com', ask, readLabel } });
  shelf = await app.running.addOld('BIN-001', 'Shelf', { type: 'location', portable: 0 });
  page = await (await browser.newContext({ baseURL: app.address, viewport: { width: 390, height: 844 } })).newPage();
});
afterEach(async () => {
  await page.context().close();
  await app.close();
});

const go = (path: string) =>
  page.evaluate(`history.pushState(null, '', '${path}'); dispatchEvent(new PopStateEvent('popstate'))`);
const takePhoto = async () =>
  page.locator('.label-photos input[type=file]').setInputFiles({
    name: 'label.bmp',
    mimeType: 'image/bmp',
    buffer: toBmp(await draw({ format: 'Code128', text: SERIAL }, 3)),
  });
const button = (name: string) => page.getByRole('button', { name, exact: true });
const editor = () => page.getByRole('textbox', { name: 'Script', exact: true });
const reload = async () => {
  await button('Reload').click();
  await page.waitForFunction('!globalThis.isSamePage');
};

/** Claude reads the label, because no rule or script knows it. */
const answerLikeClaude = () => {
  readLabel.mockResolvedValue({
    findings: [
      { field: 'serialNumber', value: SERIAL },
      { field: 'name', value: 'Cable tester' },
    ],
    extras: [],
    guesses: [],
    receiptPhotos: [],
  });
};

beforeEach(async () => {
  await page.goto('/');
  await page.evaluate('globalThis.isSamePage = true');
});

it('keeps an open page working after an update', async () => {
  answerLikeClaude();
  await keepAssets(app.files, before);
  app.update(after);

  await go('/scripts/new');
  await editor().waitFor();
  await go('/new?as=asset');
  await takePhoto();
  await button(`Yes, Serial number ${SERIAL}`).waitFor();
  await go('/scan');
  await button('Open camera').click();
  await page.waitForURL(`${app.address}/${shelf.code}`);
  expect(await page.evaluate('globalThis.isSamePage')).toBe(true);
});

it('asks for a reload when the script page is gone, and keeps the script that Claude wrote', async () => {
  answerLikeClaude();
  const source = `const serial = codes.find(({ text }) => /^EX\\d{7}$/.test(text));
return serial ? { serialNumber: serial.text } : null;`;
  ask.mockResolvedValue({ name: 'Example label', source });
  await go('/new?as=asset');
  await takePhoto();
  await button(`Yes, Serial number ${SERIAL}`).waitFor();
  await page.getByRole('button', { name: /^Yes to/ }).click();
  await button('Add').click();
  await button('Write a script').waitFor();

  app.update(after);
  await button('Write a script').click();
  await page.getByRole('alert').getByText(OUTDATED, { exact: true }).waitFor();
  expect(await page.getByText(/module|import/i).count()).toBe(0);
  await reload();
  await page.getByText('Claude wrote this script and it is not saved yet.').waitFor();
  expect(await page.getByLabel('Name', { exact: true }).inputValue()).toBe('Example label');
  expect(await editor().innerText()).toBe(source);
  expect(ask).toHaveBeenCalledTimes(1);

  await button('Save').click();
  await page.getByRole('heading', { name: 'Cable tester' }).waitFor();
  expect(await app.running.get('/api/scripts')).toMatchObject([{ name: 'Example label', source }]);
});

it('asks for a reload when the barcode reader is gone, and keeps what is typed', async () => {
  answerLikeClaude();
  app.update(after);
  await go('/new?as=asset');
  await page.getByLabel('Name', { exact: true }).fill('My tester');
  await page.getByLabel('Description', { exact: true }).fill('From the attic');
  await takePhoto();
  await page.getByRole('alert').getByText(OUTDATED, { exact: true }).waitFor();
  await reload();
  expect(await page.getByLabel('Name', { exact: true }).inputValue()).toBe('My tester');
  expect(await page.getByLabel('Description', { exact: true }).inputValue()).toBe('From the attic');
  await takePhoto();
  await button(`Yes, Serial number ${SERIAL}`).waitFor();

  await page.reload();
  await page.getByLabel('Name', { exact: true }).waitFor();
  expect(await page.getByLabel('Name', { exact: true }).inputValue()).toBe('My tester');
  expect(await page.getByLabel('Description', { exact: true }).inputValue()).toBe('From the attic');
  expect(await button(`Yes, Serial number ${SERIAL}`).count()).toBe(0);
});

it('keeps a form that was left half-filled when another page asks for a reload', async () => {
  app.update(after);
  await go(`/new?in=${shelf.code}`);
  await page.getByLabel('Name', { exact: true }).fill('My tester');
  await page.locator('.tabs').getByRole('link', { name: 'Scan', exact: true }).click();
  await button('Open camera').click();
  await page.locator('.camera-problem').getByText(OUTDATED, { exact: true }).waitFor();
  await reload();
  await page.locator('.tabs').getByRole('link', { name: 'Add', exact: true }).click();
  await page.getByText('You filled this in before').waitFor();
  expect(await page.getByLabel('Name', { exact: true }).inputValue()).toBe('My tester');
});

it.each(['worker', 'zxing_reader'])('asks for a reload when the camera cannot load its %s', async (part) => {
  await page.route(`**/assets/${part}-*`, (route) => route.fulfill({ status: 404 }));
  app.update(after);
  await go('/scan');
  await button('Open camera').click();
  await page.locator('.camera-problem').getByText(OUTDATED, { exact: true }).waitFor();
  await reload();
  await button('Open camera').click();
  await page.waitForURL(`${app.address}/${shelf.code}`);
});

it('says when there is no connection instead', async () => {
  await page.context().setOffline(true);
  await go('/scan');
  await button('Open camera').click();
  await page.locator('.camera-problem').getByText(/^No connection/).waitFor();
  expect(await button('Reload').count()).toBe(0);
});
