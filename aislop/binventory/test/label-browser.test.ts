import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { serve, type ServerType } from '@hono/node-server';
import type { Browser, Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, expect, inject, it, vi } from 'vitest';
import { prepareZXingModule } from 'zxing-wasm/writer';
import { CLEAR, type LabelFormat, type Placed } from '../bench/scene.js';
import { createTestClaude, EMPTY_ANSWER, reply, TEST_KEY } from '../dev/claude.js';
import { openClaude } from '../src/server/claude.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import type { Thing } from '../src/shared/types.js';
import { openChromium } from './browser-app.js';
import { startApp, tagOf, type TestApp } from './helpers.js';
import { photoOf } from './photo.js';

const site = inject('site');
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
  browser = await openChromium();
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
    claude: openClaude({ baseUrl, model: 'claude-haiku-5-5', receiptModel: 'claude-sonnet-5-6', signIn: { apiKey: TEST_KEY } }, running.db),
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
function photoWith(codes: typeof BOX) {
  const placed = codes.map(([text, x, y, format = 'Code128']): Placed => ({
    label: { text, format },
    pose: { x, y, rotation: 0, tilt: 0, tiltAxis: 0, pixelsPerModule: 3.4 },
  }));
  return photoOf({ width: 1500, height: 1500, seed: 5, placed, conditions: CLEAR });
}

async function open(path: string, width = 390) {
  page = await (await browser.newContext({ viewport: { width, height: 844 } })).newPage();
  await page.goto(address + path);
}
const takePhoto = async (codes = BOX) => page.locator('.label-photos input[type=file]').setInputFiles(await photoWith(codes));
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

it('reads the barcodes in a picture without a background', async () => {
  await open('/new?as=asset');
  const photo = readFileSync(await photoWith(BOX)).toString('base64');
  const picture = await page.evaluate<string>(`(async () => {
    const image = new Image();
    image.src = 'data:image/bmp;base64,${photo}';
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
    const pen = canvas.getContext('2d');
    pen.drawImage(image, 0, 0);
    const pixels = pen.getImageData(0, 0, canvas.width, canvas.height);
    for (let at = 0; at < pixels.data.length; at += 4) pixels.data.set([0, 0, 0, pixels.data[at] < 128 ? 255 : 0], at);
    pen.putImageData(pixels, 0, 0);
    return canvas.toDataURL('image/png').split(',')[1];
  })()`);
  await page.locator('.label-photos input[type=file]')
    .setInputFiles({ name: 'label.png', mimeType: 'image/png', buffer: Buffer.from(picture, 'base64') });
  await answer('Yes', `Serial number ${PPID}`).waitFor();
});

it('uses a confirmed cover title as the one-off name, not a type', async () => {
  const title = 'Nightjar 40 Service Manual';
  claude.state.answer = () => reply({ ...EMPTY_ANSWER, name: title });
  await open('/new?as=one-off');
  await field('Kind').fill('Manual');
  await page.locator('.optional-details summary').click();
  await takePhoto([]);
  await answer('Yes', `Name ${title}`).click();
  expect(await field('Name').inputValue()).toBe(title);
  await field('Name').press('Enter');
  await page.locator('.added-one-off').waitFor();
  const added = await running.newest();
  expect(added).toMatchObject({ name: title, oneOffKind: 'Manual', product: null });
  expect((await running.detail(added.code)).files).toHaveLength(1);
  expect(await page.locator('.label-photos img').count()).toBe(0);
});

it.each(['one-off', 'edit'])('does not save without a photo that is still being read: %s', async (form) => {
  const read = Promise.withResolvers<void>();
  const radio = await running.add({ name: 'Radio' });
  await open(form === 'edit' ? `/${radio.code}/edit` : '/new?as=one-off', 382);
  await page.route('**/api/labels', async (route) => {
    if (route.request().postDataBuffer()?.includes('photo.jpg')) await read.promise;
    await route.continue();
  });
  const submit = form === 'edit' ? 'Save' : 'Add';
  if (form === 'one-off') {
    await field('Kind').fill('Manual');
    await page.locator('.optional-details summary').click();
  }
  await takePhoto([]);
  await page.getByText('Asking Claude…').waitFor();
  await field('Name').fill('Nightjar 40');
  await field('Name').press('Enter');
  expect(await page.getByRole('button', { name: 'Reading the photo…' }).isDisabled()).toBe(true);
  expect(await running.search('nightjar')).toEqual([]);
  read.resolve();
  await page.getByRole('button', { name: submit, exact: true }).click();
  await expect.poll(() => running.search('nightjar')).toHaveLength(1);
  const [saved] = await running.search('nightjar');
  await expect.poll(async () => (await running.detail(saved!.code)).files).toHaveLength(1);
});

const HP_LABEL: typeof BOX = [['5CG0000ABC,1A2B3UC#ABA,HP EliteBook 640 G9', 0, 0, 'DataMatrix']];

it('does not attach a hidden asset photo when adding a bin instead', async () => {
  await open('/new?as=asset');
  await field('Name').fill('Parts drawer');
  await takePhoto(HP_LABEL);
  await answer('Yes', 'Name EliteBook 640 G9').waitFor();
  expect(await field('Keep this photo').isChecked()).toBe(true);
  await page.getByRole('radio', { name: 'Bin', exact: true }).click();
  expect(await field('Keep this photo').count()).toBe(0);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.waitForURL(/\/bin-/);
  expect((await running.detail((await running.newest()).code)).files).toEqual([]);
});

it('asks about all four values in an HP Data Matrix without sending the photo to Claude', async () => {
  await open('/new?as=asset');
  await takePhoto(HP_LABEL);
  for (const about of ['Serial number 5CG0000ABC', 'Part number 1A2B3UC#ABA', 'Vendor HP', 'Name EliteBook 640 G9']) {
    await answer('No', about).click();
  }
  expect(await field('Serial number').inputValue()).toBe('');
  await answer('Yes', 'Serial number 5CG0000ABC').click();
  await answer('Yes', 'Vendor HP').click();
  await answer('Yes', 'Name EliteBook 640 G9').click();
  expect(await page.getByLabel(/^Part numbers/).inputValue()).toBe('');
  await answer('Yes', 'Part number 1A2B3UC#ABA').click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('heading', { name: 'EliteBook 640 G9' }).waitFor();
  expect(await running.newest()).toMatchObject({
    serialNumber: '5CG0000ABC',
    product: { name: 'EliteBook 640 G9', vendor: 'HP', partNumbers: ['1A2B3UC#ABA'] },
  });
  expect(claude.requests).toHaveLength(0);
});

it('offers the existing HP type and keeps it when all the values are accepted', async () => {
  const product = { name: 'EliteBook 640 G9', vendor: 'HP', partNumbers: ['1A2B3UC#ABA'] };
  const first = await running.add({ product, serialNumber: '5CG0000XYZ' });
  await open('/new?as=asset');
  await takePhoto(HP_LABEL);
  await answer('Yes', 'Same type as HP EliteBook 640 G9').waitFor();
  await page.getByRole('button', { name: 'Yes to all 5' }).click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect.poll(async () => (await running.newest()).serialNumber).toBe('5CG0000ABC');
  expect((await running.newest()).product?.id).toBe(first.product!.id);
  expect(await running.get('/api/products')).toHaveLength(1);
  expect(claude.requests).toHaveLength(0);
});

it('does not take a number in the name on an HP tag for the model of another type', async () => {
  await running.add({ product: { name: 'Weather station', vendor: 'Example', model: '640' } });
  await open('/new?as=asset');
  await takePhoto(HP_LABEL);
  await page.getByRole('button', { name: 'Yes to all 4' }).click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect.poll(async () => (await running.newest()).serialNumber).toBe('5CG0000ABC');
  expect((await running.newest()).product).toMatchObject({ vendor: 'HP', name: 'EliteBook 640 G9' });
});

it('does not send a complete HP tag to Claude when it gives a warranty instead of a name', async () => {
  await open('/new?as=asset');
  await takePhoto([['5CD0000XYZ,B1CD2PA#ABJ,1y1y0y', 0, 0, 'DataMatrix']]);
  await page.getByRole('button', { name: 'Yes to all 3' }).click();
  expect(await field('Serial number').inputValue()).toBe('5CD0000XYZ');
  expect(await page.getByLabel(/^Product/).inputValue()).toBe('');
  expect(claude.requests).toHaveLength(0);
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

it('restores Unknown and the number behind it when a serial from a photo is undone', async () => {
  await open('/new?as=asset');
  await field('Serial number').fill('PENDING-3');
  const box = page.getByRole('checkbox', { name: 'Unknown' });
  await box.check();
  await takePhoto(BOX.slice(1, 3));
  const confirmation = answer('Yes', `Serial number ${PPID}`);
  await confirmation.click();
  expect(await box.isChecked()).toBe(false);
  await confirmation.click();
  expect(await box.isChecked()).toBe(true);
  await box.uncheck();
  expect(await field('Serial number').inputValue()).toBe('PENDING-3');
});

it('does not offer replacement type fields or add a new shared part number with the other answers', async () => {
  const product = { vendor: 'Northwind', name: 'Table fan', model: 'Breeze', partNumbers: ['FAN-7'] };
  const fan = await running.add({ product });
  await open(`/${fan.code}/edit`);
  await takePhoto(BOX.slice(1, 3));
  const bulk = page.getByRole('button', { name: /^Yes to/ });
  await bulk.click();
  expect(await field('Serial number').inputValue()).toBe(PPID);
  expect(await page.getByLabel(/^Part numbers/).count()).toBe(0);
  expect(await page.getByText('Yes adds this number to the shared type “Northwind Table fan”.').count()).toBe(2);
  for (const value of ['Vendor NVIDIA', 'Name Network card', 'Model NC-2']) {
    expect(await answer('Yes', value).count()).toBe(0);
  }
  await answer('Yes', 'Part number 0ABCDE').click();
  expect(await page.getByLabel(/^Part numbers/).inputValue()).toBe('0ABCDE');
  await answer('Yes', 'Part number 0ABCDE').click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForURL(`**/${fan.code}`);
  expect((await running.thing(fan.id)).product).toMatchObject(product);
});

it('does not silently add another part number while accepting a known type', async () => {
  await running.add({ product: { vendor: 'NVIDIA', name: 'Network card', model: 'NC-2', partNumbers: ['0ABCDE'] } });
  await open('/new?as=asset');
  await takePhoto(BOX.slice(1, 3));
  await page.getByRole('button', { name: /^Yes to/ }).click();
  expect(await field('Serial number').inputValue()).toBe(PPID);
  expect(await answer('Yes', 'Part number 900-9X999-0001-ST0').getAttribute('aria-pressed')).toBe('false');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.waitForURL(/\/itm-/);
  expect((await running.newest()).product?.partNumbers).toEqual(['0ABCDE']);
});

it('keeps the type and other number that were there before accepting and undoing a photo', async () => {
  const product = { vendor: 'NVIDIA', name: 'Network card', model: 'NC-2', partNumbers: ['0ABCDE'] };
  const card = await running.add({ name: 'Card', product, identifiers: ['NV99-01X00001'] });
  await open(`/${card.code}/edit`);
  await takePhoto();
  const type = answer('Yes', 'Same type as NVIDIA Network card');
  await type.click();
  await type.click();
  expect(await page.getByRole('combobox', { name: 'Type', exact: true }).inputValue()).toBe(String(card.product!.id));
  const identifier = answer('Yes', 'Other number NV9901X00001');
  await identifier.click();
  await identifier.click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForURL(`**/${card.code}`);
  expect(await running.thing(card.code)).toMatchObject({ product: { id: card.product!.id }, identifiers: ['NV99-01X00001'] });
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
  await page.getByRole('heading', { name: 'NVIDIA Network card' }).waitFor();
});

const isWhat = (value: string) => page.getByRole('combobox', { name: `What is ${value}?`, exact: true });
const say = (value: string, kind: string) => isWhat(value).selectOption({ label: kind });
const kindsOf = async (value: string) => {
  await isWhat(value).waitFor();
  return isWhat(value).locator('option').allTextContents();
};
const assetTag = () => page.getByRole('textbox', { name: /^Asset tag/ });
const numbers = async () => [
  await field('Serial number').inputValue(),
  await assetTag().inputValue(),
  await page.getByRole('textbox', { name: /^Other numbers/ }).inputValue(),
];
/** The white label of the maker and the yellow sticker of the owner, with Claude taking one number for the other. */
const SWITCH: typeof BOX = [['EXN7K2M40193', 0, -200], ['8840217365', 0, 200]];
const mixUp = { ...EMPTY_ANSWER, name: 'Network switch', vendor: 'Example', model: 'EX-S48P', serialNumber: '8840217365' };

it.each([382, 1400])('accepts a value for what a person says it is, and takes that back with one tap, at %i px', async (width) => {
  claude.state.answer = () => reply({ ...mixUp, otherNumbers: [{ value: 'EXN7K2M40193', meaning: 'Number' }] });
  await open('/new?as=asset', width);
  await takePhoto([...SWITCH, ['EX-S48P', 0, 500]]);
  expect(await kindsOf('8840217365')).toEqual([
    'Serial number', 'Asset tag', 'Another number of this unit', 'Part number', 'Vendor', 'Name', 'Model',
    'Factory user name', 'Factory password', 'Factory host name',
  ]);
  await say('8840217365', 'Asset tag');
  expect(await numbers()).toEqual(['', '8840217365', '']);
  await answer('Yes', 'Asset tag 8840217365').click();
  expect(await numbers()).toEqual(['', '', '']);
  expect(await answer('Yes', 'Serial number 8840217365').getAttribute('aria-pressed')).toBe('false');

  await answer('Yes', 'Serial number 8840217365').click();
  await say('8840217365', 'Another number of this unit');
  expect(await numbers()).toEqual(['', '', '8840217365']);
  await say('8840217365', 'Asset tag');
  await say('EXN7K2M40193', 'Serial number');
  expect(await numbers()).toEqual(['EXN7K2M40193', '8840217365', '']);
  await say('EX-S48P', 'Part number');
  await answer('Yes', 'Vendor Example').click();
  await answer('Yes', 'Name Network switch').click();

  const offered = page.waitForRequest('**/api/scripts/offer');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('heading', { name: 'Network switch' }).waitFor();
  expect(await running.newest()).toMatchObject({
    serialNumber: 'EXN7K2M40193',
    assetTag: '8840217365',
    identifiers: [],
    product: { vendor: 'Example', name: 'Network switch', model: '', partNumbers: ['EX-S48P'] },
  });
  expect((await offered).postDataJSON().values).toEqual(
    expect.arrayContaining([
      { field: 'assetTag', value: '8840217365' },
      { field: 'serialNumber', value: 'EXN7K2M40193' },
      { field: 'partNumber', value: 'EX-S48P' },
    ]),
  );
  await page.getByText('Read the next label like this without Claude?').waitFor();
});

it('shows what is in the form before it is replaced, and gives it back', async () => {
  claude.state.answer = () => reply({ ...mixUp, model: null });
  const type = { vendor: 'Example', name: 'Network switch', model: 'EX-S48P' };
  const old = await running.add({ name: 'Switch', product: type, serialNumber: 'OLD-1', assetTag: 'HOME-1', identifiers: ['M-1'] });
  await open(`/${old.code}/edit`);
  await takePhoto(SWITCH);
  await page.getByText('The form has “OLD-1”. Yes replaces it.').waitFor();
  // The type is chosen, so the form has no field for these.
  expect(await kindsOf('8840217365')).toEqual([
    'Serial number', 'Asset tag', 'Another number of this unit', 'Part number',
    'Factory user name', 'Factory password', 'Factory host name',
  ]);

  await say('8840217365', 'Asset tag');
  await page.getByText('The form has “HOME-1”. Yes replaces it.').waitFor();
  expect(await numbers()).toEqual(['OLD-1', 'HOME-1', 'M-1']);
  await answer('Yes', 'Asset tag 8840217365').click();
  expect(await numbers()).toEqual(['OLD-1', '8840217365', 'M-1']);
  expect(await page.getByText('Yes replaces it.').count()).toBe(0);
  await answer('Yes', 'Asset tag 8840217365').click();
  expect(await numbers()).toEqual(['OLD-1', 'HOME-1', 'M-1']);
  await say('8840217365', 'Another number of this unit');
  expect(await numbers()).toEqual(['OLD-1', 'HOME-1', 'M-1\n8840217365']);

  await page.getByText('1 other barcode').click();
  await page.getByRole('button', { name: 'Asset tag', exact: true }).click();
  expect(await numbers()).toEqual(['OLD-1', 'HOME-1', 'M-1\n8840217365']);
  await answer('No', 'Asset tag EXN7K2M40193').click();
  await say('EXN7K2M40193', 'Serial number');
  await answer('Yes', 'Serial number EXN7K2M40193').click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForURL(`**/${old.code}`);
  expect((await running.detail(old.code)).thing).toMatchObject({
    serialNumber: 'EXN7K2M40193',
    assetTag: 'HOME-1',
    identifiers: ['8840217365', 'M-1'],
  });
});

it('asks Claude for the serial number once a person says that it was something else, and tells it so', async () => {
  const source = "return { serialNumber: codes.find(({ text }) => /^\\d{10}$/.test(text))?.text, partNumber: 'EX-S48P' };";
  await running.send('POST', '/api/scripts', { name: 'Switches', source, enabled: true });
  await running.add({ name: 'Switch', product: { vendor: 'Example', name: 'Network switch', partNumbers: ['EX-S48P'] } });
  claude.state.answer = () => reply({ ...EMPTY_ANSWER, serialNumber: 'EXN7K2M40193' });
  await open('/new?as=asset');
  await takePhoto(SWITCH);
  await answer('Yes', 'Serial number 8840217365').waitFor();
  expect(claude.requests).toHaveLength(0);
  await say('8840217365', 'Asset tag');
  await answer('Yes', 'Serial number EXN7K2M40193').click();
  expect(await numbers()).toEqual(['EXN7K2M40193', '8840217365', '']);
  const { content } = claude.requests[0]!.body.messages[0]!;
  expect(content.at(-1)).toMatchObject({ text: expect.stringContaining('Confirmed by a person:\n- assetTag: "8840217365"') });
  expect(JSON.stringify(content.at(-1))).not.toContain('serialNumber');
});

it('does not receive something without its photo while that is still being read', async () => {
  const facts = { seller: null, orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null };
  const money = { currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [] };
  const line = { description: 'Example radio', quantity: 1, unitMinor: null, lineMinor: null, productId: null };
  await running.send('POST', '/api/orders', { ...facts, ...money, lines: [line] });
  const read = Promise.withResolvers<void>();
  await open(`/orders/1/receive/1?in=${house.code}`);
  await page.route('**/api/labels', async (route) => {
    if (route.request().postDataBuffer()?.includes('photo.jpg')) await read.promise;
    await route.continue();
  });
  await takePhoto([]);
  await page.getByText('Asking Claude…').waitFor();
  await page.getByLabel('Serial number', { exact: true }).fill('EXN7K2M40193');
  const receive = page.getByRole('button', { name: 'Receive', exact: true });
  await receive.click();
  await page.getByText('The photo is still being read.').waitFor();
  expect(await running.search('EXN7K2M40193')).toEqual([]);
  read.resolve();
  await page.getByText('Add a photo of the labels').or(page.getByText('Add another photo')).first().waitFor();
  await receive.click();
  await page.getByText('Everything on this line has arrived.').waitFor();
  expect((await running.detail((await running.newest()).code)).files).toHaveLength(1);
});

it('says what a value is when an order arrives, also without leaving the keyboard', async () => {
  claude.state.answer = () => reply(mixUp);
  const line = { description: 'Example switch', quantity: 1, unitMinor: null, lineMinor: null, productId: null };
  const facts = { seller: null, orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null };
  const money = { currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [] };
  await running.send('POST', '/api/orders', { ...facts, ...money, lines: [line] });
  await open(`/orders/1/receive/1?in=${house.code}`);
  await takePhoto(SWITCH);
  const kind = isWhat('8840217365');
  await kind.focus();
  // What a scanner types says nothing about the value, and an arrow only opens the list.
  await page.keyboard.type('A9');
  await page.keyboard.press('ArrowDown');
  expect(await kind.inputValue()).toBe('serialNumber');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(() => kind.inputValue()).toBe('assetTag');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await expect.poll(() => assetTag().inputValue()).toBe('');
  await say('8840217365', 'Asset tag');

  await page.getByText('1 other barcode').click();
  await page.getByRole('button', { name: 'Serial number', exact: true }).click();
  await page.getByRole('button', { name: 'Receive', exact: true }).click();
  await page.getByText('Everything on this line has arrived.').waitFor();
  expect(await running.newest()).toMatchObject({ serialNumber: 'EXN7K2M40193', assetTag: '8840217365' });
});
