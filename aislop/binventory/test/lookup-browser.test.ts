import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Page, Request, Route } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { prepareZXingModule } from 'zxing-wasm/writer';
import { CLEAR } from '../bench/scene.js';
import type { Attribute } from '../src/shared/attributes.js';
import type { LookupOffer, LookupResult } from '../src/shared/lookup.js';
import type { Product } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { photoOf } from './photo.js';
import { typeLikeScanner } from './scanner.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let posts: Request[];
let answer: LookupResult;
const code = '200000000004';
const lamp = { name: 'Folding light', vendor: 'Cloudline', model: 'FL-24', partNumbers: ['PINE-60'] };
const offer = (field: LookupOffer['field'], value: string): LookupOffer => ({ field, value, sources: ['Light index'] });
const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
const field = (name: string | RegExp) => page.getByLabel(name, { exact: true });
const dialog = () => page.getByRole('dialog', { name: 'Look up a product' });
const query = () => dialog().getByRole('textbox');
const open = async () => {
  await button('Look up a product').click();
  await query().waitFor();
  expect(await query().inputValue()).toBe('');
};
const search = async (text = 'Cloudline light') => {
  await open();
  await query().fill(text);
  await button('Look up').click();
};
const apply = async () => {
  await button(/^Apply \d+/).click();
  await dialog().waitFor({ state: 'detached' });
};

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
  posts = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') posts.push(request);
  });
  answer = {
    sources: [{ name: 'Light index', status: 'found', credit: 'Demo CC BY', url: 'https://light.example.invalid/' }],
    offers: [offer('name', lamp.name), offer('vendor', lamp.vendor), offer('model', lamp.model), offer('barcode', code)],
    refine: false,
  };
  await page.route('**/api/lookup**', (route) => route.fulfill({ json: answer }));
});
afterEach(async () => {
  await page.context().close();
  await app.close();
});

it('shows conflicting sources before Claude, keeps yes and no, and only sends the search', async () => {
  answer.refine = true;
  answer.offers.push(offer('partNumber', 'CL-10'), offer('partNumber', 'CL-11'));
  const held = Promise.withResolvers<Route>();
  await page.route('**/api/lookup/refine', (route) => held.resolve(route));
  await page.goto('/new?as=asset');
  await field('Serial number').fill('UNIT-42');
  await field('Name').fill('Desk lamp');
  await field('Vendor').fill('Old vendor');
  await field(/^Part numbers/).fill('CL-09');
  await search();
  await dialog().getByText('Replaces “Old vendor”.').waitFor();
  await dialog().getByText(/Demo CC BY/).waitFor();
  expect(await dialog().locator('[aria-pressed=true]').count()).toBe(0);
  expect(await button('Apply').isDisabled()).toBe(true);
  await button('Yes, Product Folding light').tap();
  await button('No, Vendor Cloudline').tap();
  await (await held.promise).fulfill({ json: {
    ...answer, refine: false, offers: [
      { field: 'name', value: 'Lantern', sources: ["Claude's guess"], preferred: true },
      ...answer.offers.toReversed(),
    ],
  } });
  await dialog().getByText("Recommended · Claude's guess").waitFor();
  expect(await button('Yes, Product Folding light').getAttribute('aria-pressed')).toBe('true');
  expect(await button('No, Vendor Cloudline').getAttribute('aria-pressed')).toBe('true');
  await button('Yes, Product Lantern').click();
  expect(await button('Yes, Product Folding light').getAttribute('aria-pressed')).toBe('false');
  await button('Yes, Part number CL-10').click();
  await button('Yes, Part number CL-11').click();
  await button(/^Yes, Barcode · saves in Part numbers/).click();
  await apply();
  expect(await field(/^Product(?![a-z])/).inputValue()).toBe('Lantern');
  expect(await field('Name').inputValue()).toBe('Desk lamp');
  expect(await field('Serial number').inputValue()).toBe('UNIT-42');
  expect(await field('Vendor').inputValue()).toBe('Old vendor');
  expect(await field('Model').inputValue()).toBe('');
  expect((await field(/^Part numbers/).inputValue()).split('\n').sort()).toEqual([code, 'CL-09', 'CL-10', 'CL-11']);
  expect(posts.map((post) => post.url())).toEqual([`${app.address}/api/lookup`, `${app.address}/api/lookup/refine`]);
  for (const post of posts) {
    expect(post.postDataJSON()).toEqual({ query: 'Cloudline light', scanned: false });
    expect(post.headers()['x-requested-with']).toBe('XMLHttpRequest');
  }
});

it('keeps a scanner’s UPC, EAN and ISBN local until Look up, including its Enter', async () => {
  await page.goto('/new?as=consumable');
  await open();
  await typeLikeScanner(page, 'NOT-A-PRODUCT\n');
  await dialog().getByText(/not a product barcode/).waitFor();
  for (const digits of ['20183400', '0000000132', '9780000000132', code]) {
    await typeLikeScanner(page, `]E0${digits}\n`);
    await expect.poll(() => query().inputValue()).toBe(digits);
  }
  expect(posts).toHaveLength(0);
  await button('Look up').tap();
  await button(`Yes, Barcode ${code}`).tap();
  await apply();
  expect(posts.map((post) => post.postDataJSON())).toEqual([{ query: code, scanned: true }]);
  expect(await field('Barcode').inputValue()).toBe(code);
});

it('requires a choice between ASINs and adds only confirmed numbers to the type', async () => {
  const first = 'B0TEST0001';
  const second = 'B0TEST0002';
  await page.goto('/types/new');
  await open();
  await typeLikeScanner(page, `https://www.amazon.com/dp/${first.toLowerCase()}?tag=tracking\n`);
  await expect.poll(() => query().inputValue()).toBe(first);
  await query().fill(`${first}, https://www.amazon.com/dp/${second}?tag=tracking`);
  expect(await button('Look up').isDisabled()).toBe(true);
  await button(second).click();
  expect(await query().inputValue()).toBe(second);
  expect(posts).toHaveLength(0);
  answer.offers = [offer('barcode', second)];
  await button('Look up').click();
  await button(`Yes, ASIN · saves in Part numbers ${second}`).click();
  await apply();
  expect(await field(/^Part numbers/).inputValue()).toBe(second);
  expect(posts.map((post) => post.postDataJSON())).toEqual([{ query: second, scanned: false }]);
});

it('keeps only the ASIN from a camera link and waits for Look up', async () => {
  const id = 'B0TEST0003';
  const text = `https://www.amazon.com/dp/${id}?tag=tracker`;
  const wasm = readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/writer/zxing_writer.wasm'));
  prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(wasm).buffer } });
  const photo = await photoOf({
    width: 800, height: 500, seed: 4, conditions: CLEAR,
    placed: [{ label: { text, format: 'QRCode' }, pose: { x: 0, y: 0, rotation: 0, tilt: 0, tiltAxis: 0, pixelsPerModule: 6 } }],
  });
  await page.addInitScript({ content: `Object.defineProperty(navigator, 'mediaDevices', { value: undefined });` });
  await page.goto('/types/new');
  await open();
  await button('Scan product barcode').tap();
  await dialog().locator('input[type=file]').setInputFiles(photo);
  await expect.poll(() => query().inputValue()).toBe(id);
  expect(posts).toHaveLength(0);
  await button('Look up').tap();
  await button('Yes, Product Folding light').waitFor();
  expect(posts.map((post) => post.postDataJSON())).toEqual([{ query: id, scanned: true }]);
});

it('reads an ISBN from a local photo without uploading the photo or looking up the code', async () => {
  const text = '9780000000132';
  const wasm = readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/writer/zxing_writer.wasm'));
  prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(wasm).buffer } });
  const photo = await photoOf({
    width: 800, height: 500, seed: 4, conditions: CLEAR,
    placed: [{ label: { text, format: 'EAN13' }, pose: { x: 0, y: 0, rotation: 0, tilt: 0, tiltAxis: 0, pixelsPerModule: 4 } }],
  });
  await page.addInitScript({ content: `Object.defineProperty(navigator, 'mediaDevices', { value: undefined });` });
  await page.goto('/types/new');
  await open();
  await button('Scan product barcode').tap();
  await dialog().locator('input[type=file]').setInputFiles(photo);
  await expect.poll(() => query().inputValue()).toBe(text);
  expect(posts).toHaveLength(0);
});

it('switches kind only on Add, stages attributes for the final save and never treats a pack as stock', async () => {
  answer.offers = [
    offer('kind', 'consumable'), offer('name', 'Light tubes'), offer('packSize', '12 × 5 cm'),
    { ...offer('attribute', '400'), attribute: { name: 'Lumens', type: 'number' } },
  ];
  await page.goto('/new?as=asset');
  await search();
  await button('Yes, Add as Consumable').click();
  await button('Yes, Name Light tubes').click();
  await button('Yes, Create Pack size 12 × 5 cm').click();
  await button('Yes, Create Lumens 400').click();
  await apply();
  expect(await field(/^Quantity/).inputValue()).toBe('');
  await field('Pack size').fill('12 × 6 cm');
  await button('Remove Lumens').click();
  expect(posts).toHaveLength(1);
  const save = Promise.withResolvers<Route>();
  await page.route('**/api/things', (route) => save.resolve(route));
  await button('Add').click();
  const route = await save.promise;
  expect(route.request().postDataJSON()).toMatchObject({
    name: 'Light tubes', type: 'consumable', quantity: null,
    attributes: [{ name: 'Pack size', type: 'text', value: '12 × 6 cm' }],
  });
  await route.abort();
});

it('requires a separate decision for one-off, its kind and its name, and leaves Scanned alone', async () => {
  answer.offers = [offer('kind', 'one-off'), offer('oneOffKind', 'Manual'), offer('name', 'Field guide')];
  await page.goto('/new');
  await search('Field guide');
  await button('Yes, Add as One-off').click();
  expect(await button('Yes, Kind Manual').getAttribute('aria-pressed')).toBe('false');
  await button('Yes, Kind Manual').click();
  await button('Yes, Name Field guide').click();
  await apply();
  expect(await field('Kind').inputValue()).toBe('Manual');
  expect(await field('Name').inputValue()).toBe('Field guide');
  expect(await field('Scanned').isChecked()).toBe(false);
});

it('uses existing attribute IDs, keeps a saved kind and quantity, and tolerates a failed refinement', async () => {
  const attr = await (await app.running.send('POST', '/api/attributes', { name: 'Pack size', type: 'text' })).json() as Attribute;
  const item = await app.running.add({ name: 'Lamp oil', type: 'consumable', quantity: 7, attributes: [{ id: attr.id, value: '1 L' }] });
  answer = {
    sources: [{ name: 'Light index', status: 'offline' }, { name: 'Lamp guide', status: 'limit' }],
    offers: [offer('kind', 'asset'), { ...offer('packSize', '2 L'), attribute: attr }], refine: true,
  };
  await page.route('**/api/lookup/refine', (route) => route.fulfill({ status: 429, json: { error: 'Try again tomorrow.' } }));
  await page.goto(`/${item.code}/edit`);
  await search('Lamp oil');
  await dialog().getByText('Try again tomorrow.').waitFor();
  await dialog().getByText('Light index: unavailable').waitFor();
  await dialog().getByText('Lamp guide: limit reached').waitFor();
  await dialog().getByText('Replaces “1 L”.').waitFor();
  expect(await button(/Yes, Add as/).count()).toBe(0);
  await button('Yes, Pack size 2 L').click();
  await apply();
  await button('Save').click();
  await page.waitForURL(`**/${item.code}`);
  const saved = await app.running.detail(item.id);
  expect(saved.thing.quantity).toBe(7);
  expect(saved.attributes).toMatchObject([{ id: attr.id, value: '2 L' }]);
});

it('chooses a known type without editing it, and keeps shared changes on the type form', async () => {
  const type = await (await app.running.send('POST', '/api/products', lamp)).json() as Product;
  answer.products = [type];
  await page.goto('/new');
  await search();
  await button(/^Yes, Existing type/).click();
  expect(await button(/^Yes, Vendor/).count()).toBe(0);
  await apply();
  expect(await field('Type').inputValue()).toBe(String(type.id));
  const thing = await app.running.add({ name: 'Spare lamp', product: { id: type.id } });
  await page.goto(`/${thing.code}/edit`);
  await search();
  expect(await dialog().getByRole('link', { name: /Edit Cloudline/ }).getAttribute('href')).toBe(`/types/${type.id}/edit`);
  expect(await button(/^Yes, (Vendor|Barcode)/).count()).toBe(0);
  await button('Cancel').click();
  await page.goto(`/types/${type.id}/edit`);
  await search();
  await button(/^Yes, Barcode/).click();
  expect(await button(/^Yes, Existing type/).count()).toBe(0);
  await apply();
  expect(await field(/^Part numbers/).inputValue()).toBe(`PINE-60\n${code}`);
  expect(await app.running.get(`/api/products/${type.id}`)).toMatchObject({ partNumbers: ['PINE-60'] });
});

it('ignores superseded lookups on type creation and allows using the source before a slow second answer', async () => {
  const held = Promise.withResolvers<Route>();
  const slow = Promise.withResolvers<Route>();
  await page.route('**/api/lookup', (route) => {
    if (route.request().postData()?.includes('Earlier')) held.resolve(route);
    else return route.fulfill({ json: { ...answer, refine: true } });
  });
  await page.route('**/api/lookup/refine', (route) => slow.resolve(route));
  await page.goto('/types/new');
  await search('Earlier');
  const old = await held.promise;
  await query().fill('Later');
  await button('Look up').click();
  const pending = await slow.promise;
  await old.fulfill({ json: { ...answer, offers: [offer('name', 'Outdated')] } });
  await button('Yes, Product Folding light').click();
  await apply();
  await pending.fulfill({ json: { ...answer, offers: [offer('name', 'Too late')] } });
  expect(await field('Product').inputValue()).toBe('Folding light');
  expect(posts).toHaveLength(3);
});

it('keeps the outer New item dialog and its draft on Back, Escape and Cancel', async () => {
  const tote = await app.running.add({ type: 'bin', name: 'Light box' });
  await page.goto(`/${tote.code}`);
  await button('New item').click();
  const form = page.getByRole('dialog', { name: 'New item' });
  await form.getByLabel('Name', { exact: true }).fill('Reading light');
  for (const close of [() => page.goBack(), () => page.keyboard.press('Escape'), () => dialog().getByText('Cancel').click()]) {
    await search();
    await button('Yes, Product Folding light').waitFor();
    await close();
    await dialog().waitFor({ state: 'detached' });
    expect(await form.getByLabel('Name', { exact: true }).inputValue()).toBe('Reading light');
    expect(await page.getByRole('dialog').count()).toBe(1);
  }
});
