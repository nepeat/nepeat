import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { prepareZXingModule } from 'zxing-wasm/writer';
import { CLEAR, render, type LabelFormat, type Placed } from '../bench/scene.js';
import { createTestClaude, EMPTY_ANSWER, reply, TEST_KEY } from '../dev/claude.js';
import { openClaude } from '../src/server/claude.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import type { Thing } from '../src/shared/types.js';
import { toBmp } from './camera-feed.js';
import { startApp, tagOf, type TestApp } from './helpers.js';

const directory = mkdtempSync(join(tmpdir(), 'binventory-labels-'));
const site = join(directory, 'site');
const PPID = 'XX0ABCDE7403141P0A1B';
let running: TestApp;
let claude: ReturnType<typeof createTestClaude>;
let servers: ServerType[];
let address: string;
let browser: Browser;
let page: Page;
let house: Thing;

vi.setConfig({ testTimeout: 40_000, hookTimeout: 60_000 });

beforeAll(async () => {
  const wasm = readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/writer/zxing_writer.wasm'));
  prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(wasm).buffer } });
  await build({ logLevel: 'error', build: { outDir: site } });
  browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
});
afterAll(async () => {
  await browser?.close();
  rmSync(directory, { recursive: true });
});

const listen = (fetch: (request: Request) => Response | Promise<Response>) =>
  new Promise<string>((resolve) => {
    const server = serve({ fetch, hostname: '127.0.0.1', port: 0 }, () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    );
    servers.push(server);
  });

beforeEach(async () => {
  servers = [];
  running = await startApp();
  claude = createTestClaude(() =>
    reply({ ...EMPTY_ANSWER, name: 'Network card', model: 'NC-2', description: 'A card with two ports' }),
  );
  const baseUrl = await listen(claude.app.fetch);
  const app = running.open({
    site,
    claude: openClaude({ baseUrl, model: 'claude-haiku-5-5', receiptModel: 'claude-sonnet-5-6', signIn: { apiKey: TEST_KEY } }),
  });
  const cookie = sessionCookie(await createSession(running.db, running.loginId));
  address = await listen((request) => {
    const headers = new Headers(request.headers);
    headers.set('cookie', cookie);
    return app.fetch(new Request(request, { headers }));
  });
  house = await running.add({ type: 'location', name: 'House' });
});
afterEach(async () => {
  await page?.context().close();
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  await running.close();
});

/** The layout of a shipping box label: one barcode under the other, and two short ones side by side. */
const BOX: [string, number, number, LabelFormat?][] = [
  ['0ABCDE', -250, -560],
  [PPID, 0, -350],
  ['900-9X999-0001-ST0', 0, -140],
  ['A04', -300, 70],
  ['XX', 300, 70],
  ['01', -300, 280],
  ['NV9901X00001', -80, 490],
  ['341X0000000001', 450, 460, 'DataMatrix'],
];
async function photoOf(codes: typeof BOX) {
  const placed = codes.map(([text, x, y, format = 'Code128']): Placed => ({
    label: { text, format },
    pose: { x, y, rotation: 0, tilt: 0, tiltAxis: 0, pixelsPerModule: 3.4 },
  }));
  const picture = await render({ width: 1500, height: 1500, seed: 5, placed, conditions: CLEAR });
  return { name: 'label.bmp', mimeType: 'image/bmp', buffer: toBmp(picture) };
}

async function open(path: string, width = 390) {
  page = await (await browser.newContext({ viewport: { width, height: 844 } })).newPage();
  page.setDefaultTimeout(8000);
  await page.goto(address + path);
}
const takePhoto = async (codes = BOX) => page.locator('.label-photos input[type=file]').setInputFiles(await photoOf(codes));
const answer = (word: 'Yes' | 'No', about: string) => page.getByRole('button', { name: `${word}, ${about}`, exact: true });
const field = (label: string) => page.getByLabel(label, { exact: true });
const things = () => running.search('network');
const placeholder = () => field('Name').getAttribute('placeholder');

it.each([390, 1400])('adds the vendor, the type and the asset from one photo, at %i px', async (width) => {
  await open(`/new?in=${house.code}&as=asset`, width);
  await takePhoto();
  await answer('Yes', `Serial number ${PPID}`).waitFor();
  await answer('Yes', 'Name Network card').waitFor();
  expect(claude.requests).toHaveLength(1);
  expect(await field('Serial number').inputValue()).toBe('');
  expect(await field('Name').inputValue()).toBe('');

  await answer('No', 'Other number NV9901X00001').click();
  await page.getByRole('button', { name: /^Yes to/ }).click();
  await answer('No', 'Description A card with two ports').click();
  expect(await field('Serial number').inputValue()).toBe(PPID);
  expect(await field('Model').inputValue()).toBe('');
  await answer('Yes', 'Model NC-2').click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('heading', { name: 'Network card' }).waitFor();

  const [card] = await things();
  expect(card).toMatchObject({
    name: 'NVIDIA Network card',
    parent: house.id,
    serialNumber: PPID,
    identifiers: [],
    description: '',
    product: { vendor: 'NVIDIA', name: 'Network card', model: 'NC-2', partNumbers: ['0ABCDE', '900-9X999-0001-ST0'] },
  });
  expect((await running.detail(card!.code)).files).toHaveLength(1);
});

it('unticks that the serial number is unknown when one is confirmed from a photo', async () => {
  await open('/new?as=asset');
  const box = page.getByRole('checkbox', { name: 'Unknown' });
  await box.check();
  await takePhoto(BOX.slice(1, 3));
  await answer('Yes', `Serial number ${PPID}`).waitFor();
  expect(await box.isChecked()).toBe(true);
  await answer('Yes', `Serial number ${PPID}`).click();
  expect([await box.isChecked(), await field('Serial number').inputValue()]).toEqual([false, PPID]);
});

it('asks Claude about a photo that was chosen before the page knew that there is one', async () => {
  await open('/');
  const known = Promise.withResolvers<void>();
  await page.route('**/api/labels', async (route) => {
    if (route.request().method() === 'GET') await known.promise;
    await route.continue();
  });
  await page.goto(`${address}/new?as=asset`);
  await takePhoto();
  await page.getByText('Reading the barcodes…').waitFor();
  known.resolve();
  await answer('Yes', 'Name Network card').waitFor();
  expect(claude.requests).toHaveLength(1);
});

it('knows the type the next time without asking Claude, and says when the thing is already there', async () => {
  const product = { vendor: 'NVIDIA', name: 'Network card', model: 'NC-2', partNumbers: ['0ABCDE'] };
  const first = await running.add({ name: 'Network card', product, serialNumber: PPID });
  await open('/new?as=asset');
  await takePhoto(BOX.slice(1, 3));
  await page.getByText('One of these numbers is already in binventory.').waitFor();
  expect(await page.getByRole('link', { name: 'Move it' }).getAttribute('href')).toBe(`/move?from=${first.code}`);
  await answer('Yes', 'Same type as NVIDIA Network card').click();
  await answer('Yes', 'Part number 900-9X999-0001-ST0').click();
  expect(await answer('Yes', 'Vendor NVIDIA').count()).toBe(0);
  await answer('Yes', `Serial number ${PPID}`).click();
  expect(claude.requests).toHaveLength(0);

  const add = async (reply: 'Cancel' | 'Add another') => {
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const question = page.getByRole('dialog', { name: 'Add another thing with the same number?' });
    await question.getByText(tagOf(first)).waitFor();
    await question.getByRole('button', { name: reply }).click();
    await question.waitFor({ state: 'detached' });
  };
  await add('Cancel');
  expect(await things()).toHaveLength(1);
  await add('Add another');
  await expect.poll(async () => (await things()).length).toBe(2);
  const products = await running.get<{ partNumbers: string[] }[]>('/api/products');
  expect(products.map(({ partNumbers }) => partNumbers)).toEqual([['0ABCDE', '900-9X999-0001-ST0']]);
});

it('asks about a type that only Claude recognises, and leaves it out of the Yes to everything', async () => {
  const type = await running.send('POST', '/api/products', { vendor: 'NVIDIA', name: 'NVIDIA network card', model: 'OLD-7' });
  const { id } = (await type.json()) as { id: number };
  claude.state.answer = () => reply({ ...EMPTY_ANSWER, vendor: 'Nvidia', name: 'Nvidia Network card', knownProduct: 1 });
  const chosen = () => page.getByRole('combobox', { name: 'Type', exact: true }).inputValue();
  await open('/new?as=asset');
  await takePhoto();
  await page.getByText('OLD-7. Claude takes it for the same product, but none of its numbers is on the label.').waitFor();
  await page.getByRole('button', { name: /^Yes to the/ }).click();
  expect(await chosen()).toBe('');
  expect([await field('Name').inputValue(), await placeholder()]).toEqual(['', 'NVIDIA Network card']);
  await answer('Yes', 'Same type as NVIDIA network card').click();
  expect(await chosen()).toBe(String(id));
  expect(await answer('Yes', 'Name Network card').count()).toBe(0);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('heading', { name: 'Network card' }).waitFor();
  expect((await things())[0]!.product).toMatchObject({ id, partNumbers: ['0ABCDE', '900-9X999-0001-ST0'] });
});

it.each([390, 1400])('gives a confirmed name to the type of an asset, and leaves a typed name alone, at %i px', async (width) => {
  await open('/new?as=asset', width);
  await takePhoto();
  const product = page.getByLabel(/^Product/);
  const names = async () => [await field('Name').inputValue(), await product.inputValue()];
  await answer('Yes', 'Name Network card').click();
  await answer('Yes', 'Vendor NVIDIA').click();
  expect(await names()).toEqual(['', 'Network card']);
  await expect.poll(placeholder).toBe('NVIDIA Network card');

  await field('Name').fill('Network card');
  await answer('No', 'Name Network card').click();
  expect(await names()).toEqual(['Network card', '']);
  await answer('Yes', 'Name Network card').click();
  await field('Name').fill('Spare');
  await product.fill('Card');
  await answer('No', 'Name Network card').click();
  expect(await names()).toEqual(['Spare', 'Card']);
});

it('gives a confirmed name to a consumable itself, whichever is confirmed first', async () => {
  claude.state.answer = () => reply({ ...EMPTY_ANSWER, name: 'Zip ties', kind: 'consumable' });
  await open('/new?as=asset');
  await takePhoto();
  const name = () => field('Name').inputValue();
  await answer('Yes', 'Name Zip ties').click();
  expect(await name()).toBe('');
  await answer('Yes', 'Kind consumable').click();
  expect(await name()).toBe('Zip ties');
  await answer('No', 'Name Zip ties').click();
  expect(await name()).toBe('');
  await answer('Yes', 'Name Zip ties').click();
  expect(await name()).toBe('Zip ties');
  await answer('No', 'Kind consumable').click();
  expect([await name(), await page.getByLabel(/^Product/).inputValue()]).toEqual(['', 'Zip ties']);

  await answer('Yes', 'Kind consumable').click();
  await field('Name').fill('Zip ties, black');
  await answer('No', 'Name Zip ties').click();
  await answer('Yes', 'Name Zip ties').click();
  expect(await name()).toBe('Zip ties, black');
  await field('Name').fill('');
  expect(await name()).toBe('');
  await answer('No', 'Name Zip ties').click();
  await answer('Yes', 'Name Zip ties').click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.waitForURL(/\/itm-/);
  expect(await running.newest()).toMatchObject({ type: 'consumable', name: 'Zip ties', product: null });
});

it.each(['asset', 'consumable'])('leaves a rolled name as it is, whatever is confirmed from a photo (%s)', async (type) => {
  await open(`/new?as=${type}`);
  await takePhoto();
  const name = () => field('Name').inputValue();
  await answer('Yes', 'Name Network card').waitFor();
  await page.getByRole('button', { name: 'Roll a random name' }).click();
  await expect.poll(name).not.toBe('');
  const rolled = await name();
  for (const word of ['Yes', 'No', 'Yes'] as const) {
    await answer(word, 'Name Network card').click();
    expect(await name()).toBe(rolled);
  }
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.waitForURL(/\/itm-/);
  expect(await running.newest()).toMatchObject({ type, name: rolled });
});

it('gives a confirmed name to the type of what arrives with an order', async () => {
  const line = { description: 'Example NC-2 card, used', quantity: 2, unitMinor: null, lineMinor: null, productId: null };
  const facts = { seller: null, orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null };
  const money = { currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [] };
  await running.send('POST', '/api/orders', { ...facts, ...money, lines: [line] });
  await open(`/orders/1/receive/1?in=${house.code}`);
  await takePhoto();
  const name = () => field('Name').inputValue();
  await answer('Yes', 'Vendor NVIDIA').click();
  expect(await name()).toBe(line.description);
  await answer('Yes', 'Name Network card').click();
  expect([await name(), await placeholder()]).toEqual(['', 'NVIDIA Network card']);
  await answer('No', 'Name Network card').click();
  expect(await name()).toBe(line.description);
  await field('Name').fill('From the order');
  await answer('Yes', 'Name Network card').click();
  expect(await name()).toBe('From the order');
  await field('Name').fill('');
  await page.getByRole('button', { name: 'It has no serial number' }).click();
  await page.getByRole('heading', { name: 'Number 2 of 2' }).waitFor();
  expect(await running.newest()).toMatchObject({ name: 'NVIDIA Network card', product: { vendor: 'NVIDIA', name: 'Network card' } });
});

it('opens the type that a photo shows when it is there already', async () => {
  const type = await running.send('POST', '/api/products', { vendor: 'NVIDIA', name: 'Network card', partNumbers: ['0ABCDE'] });
  const { id } = (await type.json()) as { id: number };
  await open('/types/new');
  await takePhoto();
  await answer('Yes', 'Same type as NVIDIA Network card').click();
  await page.waitForURL(`**/types/${id}`);
  expect(claude.requests).toHaveLength(0);
});

it('takes a value out again, and lets the person say what a barcode is', async () => {
  await open('/new?as=asset');
  await takePhoto([['X-10000001', 0, 0], ['A04', 0, 300]]);
  await page.getByText('2 other barcodes').click();
  await page.getByRole('button', { name: 'Serial number', exact: true }).click();
  expect(await field('Serial number').inputValue()).toBe('X-10000001');
  await answer('No', 'Serial number X-10000001').click();
  expect(await field('Serial number').inputValue()).toBe('');
});

it('keeps the exact confirmed value available to undo when a second reading differs', async () => {
  await open('/new?as=asset');
  await takePhoto();
  await answer('Yes', 'Model NC-2').click();
  claude.state.answer = () => reply({ ...EMPTY_ANSWER, model: 'NC2', name: 'New reading' });
  await page.getByRole('button', { name: 'Ask Claude again' }).click();
  await answer('Yes', 'Name New reading').waitFor();
  expect(await field('Model').inputValue()).toBe('NC-2');
  expect(await answer('Yes', 'Model NC-2').count()).toBe(1);
  await answer('No', 'Model NC-2').click();
  expect(await field('Model').inputValue()).toBe('');
});

it('adds a type on its own', async () => {
  await open('/types/new');
  await takePhoto();
  await answer('Yes', 'Name Network card').waitFor();
  expect(await page.getByText('Serial number').count()).toBe(0);
  await page.getByRole('button', { name: /^Yes to/ }).click();
  await answer('Yes', 'Model NC-2').click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('link', { name: /NVIDIA Network card/ }).waitFor();
});
