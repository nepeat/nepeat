import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Browser, Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { prepareZXingModule } from 'zxing-wasm/writer';
import { CLEAR, type Placed } from '../bench/scene.js';
import type { Claude } from '../src/server/claude.js';
import type { Script } from '../src/shared/scripts.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { photoOf } from './photo.js';

const site = inject('site');
const SCRIPT = `const read = (pattern) => codes.map(({ text }) => pattern.exec(text)?.[0]).find(Boolean) ?? null;
const serialNumber = read(/^EX\\d{7}$/);
if (!serialNumber) return null;
return { serialNumber, partNumber: read(/^EXP-\\d{3}$/), vendor: 'Example' };`;

let browser: Browser;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let problems: string[];
const readLabel = vi.fn<Claude['readLabel']>();
const ask = vi.fn<Claude['ask']>();

vi.setConfig({ testTimeout: 40_000, hookTimeout: 60_000 });

beforeAll(async () => {
  const wasm = readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/writer/zxing_writer.wasm'));
  prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(wasm).buffer } });
  browser = await openChromium();
});

beforeEach(async () => {
  readLabel.mockReset();
  ask.mockReset();
  problems = [];
  app = await serveBrowserApp(site, { claude: { host: 'claude.example.com', ask, readLabel } });
  const context = await browser.newContext({ baseURL: app.address, viewport: { width: 1300, height: 900 } });
  page = await context.newPage();
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
  page.on('pageerror', (error) => problems.push(error.message));
});
afterEach(async () => {
  await page.context().close();
  await app.close();
  expect(problems).toEqual([]);
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const editor = () => page.getByRole('textbox', { name: 'Script', exact: true });
const write = async (source: string) => {
  await editor().click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(source);
};
const underlined = () => page.locator('.cm-lintRange-error');
const found = (value: string) => page.locator('.notice dd').getByText(value, { exact: true });

it('accepts a bodyless delete from a page opened before the update', async () => {
  const script = await app.running.send('POST', '/api/scripts', { name: 'Example', source: 'return null' });
  const { id } = (await script.json()) as Script;
  const response = await fetch(`${app.address}/api/scripts/${id}`, {
    method: 'DELETE',
    headers: { 'x-requested-with': 'XMLHttpRequest' },
  });
  expect(response.status).toBe(204);
  expect(await app.running.get('/api/scripts')).toEqual([]);
});

describe('writing a script', () => {
  beforeEach(() => page.goto('/scripts/new'));

  it('colours the code and shows the example working', async () => {
    await editor().waitFor();
    const colourOf = (text: string) =>
      page
        .locator('.cm-line span', { hasText: text })
        .first()
        .evaluate((span) => (globalThis as any).getComputedStyle(span).color as string);
    expect(new Set([await colourOf('const'), await colourOf("'SN:'"), await colourOf('startsWith')]).size).toBe(3);
    await button('Try it').click();
    await found('0012345').waitFor();
  });

  it('drops a late result when the sample has been edited during a trial', async () => {
    const finish = Promise.withResolvers<void>();
    await page.route('**/api/scripts/try', async (route) => {
      await finish.promise;
      await route.fulfill({ json: { findings: [{ field: 'vendor', value: 'Previous result', codes: [] }] } });
    });
    await button('Try it').click();
    await page.locator('textarea.code').fill('Different sample');
    finish.resolve();
    await page.getByRole('button', { name: 'Try it', disabled: false }).waitFor();
    expect(await found('Previous result').count()).toBe(0);
  });

  it('replaces the previous result when a trial has to wait and lets the person try again', async () => {
    await button('Try it').click();
    await found('0012345').waitFor();
    const error = 'You’re already trying a script. Wait for it to finish, then try again.';
    await page.route('**/api/scripts/try', (route) => route.fulfill({ status: 429, json: { error } }), { times: 1 });
    await button('Try it').click();
    await page.getByRole('alert').getByText(error).waitFor();
    expect(problems.splice(0)).toEqual([expect.stringContaining('429')]);
    expect(await found('0012345').count()).toBe(0);
    await page.locator('textarea.code').fill('SN:0054321');
    await page.getByRole('alert').waitFor({ state: 'detached' });
    await button('Try it').click();
    await found('0054321').waitFor();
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
    await button('Try it').click();
    await page.getByRole('alert').getByText(/^Line 2: TypeError/).waitFor();
    await underlined().waitFor();
    expect(await underlined().textContent()).toBe('return a.b.c;');
    await write('return null;');
    await underlined().waitFor({ state: 'detached' });
  });

  it('keeps the shortcut keys of the page out of the editor', async () => {
    await write('x');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('// x', { delay: 120 });
    expect(await editor().textContent()).toBe('// x');
  });

  it('saves what is in the editor and opens it again', async () => {
    const source = "return { vendor: 'Example' };";
    await write(source);
    await page.getByLabel('Name').fill('Example labels');
    await button('Save').click();
    await page.getByRole('link', { name: 'Example labels' }).click();
    await editor().waitFor();
    expect(await editor().textContent()).toBe(source);
    expect(await app.running.get<Script[]>('/api/scripts')).toMatchObject([{ name: 'Example labels', source }]);
  });
});

describe('a label that Claude had to read', () => {
  const addFromLabel = async (serial: string) => {
    const placed = [serial, 'EXP-100'].map((text, index): Placed => ({
      label: { text, format: 'Code128' },
      pose: { x: 0, y: index * 300 - 150, rotation: 0, tilt: 0, tiltAxis: 0, pixelsPerModule: 3.4 },
    }));
    const photo = await photoOf({ width: 1000, height: 1000, seed: 5, placed, conditions: CLEAR });
    await page.goto('/new?as=asset');
    await page.locator('.label-photos input[type=file]').setInputFiles(photo);
    await button(`Yes, Serial number ${serial}`).waitFor();
    await page.getByRole('button', { name: /^Yes to/ }).click();
  };
  const save = async () => {
    await button('Add').click();
    await page.getByRole('heading', { name: 'Cable tester' }).waitFor();
  };

  beforeEach(async () => {
    readLabel.mockImplementation(async ({ codes }) => ({
      findings: [
        { field: 'serialNumber', value: codes.find(({ text }) => text.startsWith('EX7'))!.text },
        { field: 'partNumber', value: 'EXP-100' },
        { field: 'vendor', value: 'Example' },
        { field: 'name', value: 'Cable tester' },
      ],
      extras: [],
      guesses: [],
      receiptPhotos: [],
    }));
    ask.mockResolvedValue({ name: 'Example label', source: SCRIPT });
    await addFromLabel('EX7700123');
    await save();
  });

  it('can be read by a script the next time', async () => {
    await button('Write a script').click();
    await page.getByText('Claude wrote this script and it is not saved yet.').waitFor();
    await found('EX7700123').waitFor();
    expect(await app.running.get('/api/scripts')).toEqual([]);
    expect(JSON.stringify(ask.mock.calls)).not.toContain('Cable tester');

    await button('Save').click();
    await page.getByRole('heading', { name: 'Cable tester' }).waitFor();
    expect(await button('Write a script').count()).toBe(0);
    expect(await app.running.get('/api/scripts')).toMatchObject([{ name: 'Example label', source: SCRIPT }]);

    await addFromLabel('EX7700456');
    await page.getByText('Your script Example label').first().waitFor();
    expect(readLabel).toHaveBeenCalledTimes(1);
    expect(await page.getByLabel('Serial number', { exact: true }).inputValue()).toBe('EX7700456');
  });

  it('is left alone when the person does not want a script', async () => {
    await button('No thanks').click();
    await button('Write a script').waitFor({ state: 'detached' });
    expect(ask).not.toHaveBeenCalled();
    expect(await app.running.get('/api/scripts')).toEqual([]);
  });

  it('says when Claude found no script that works', async () => {
    ask.mockResolvedValue({ name: 'Bad', source: 'return null' });
    await button('Write a script').click();
    await page.getByText('Claude found no script that works for this label.').waitFor();
    expect(ask).toHaveBeenCalledTimes(2);
    await button('Try again').waitFor();
  });
});
