import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, expect, inject, it } from 'vitest';
import { prepareZXingModule } from 'zxing-wasm/writer';
import { CLEAR, type LabelFormat } from '../bench/scene.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { photoOf } from './photo.js';

const serial = 'DEMO004212';
const password = 'ABCD9T42';
const host = `ILO${serial}`;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let uploads: string[];

beforeAll(() => {
  const wasm = readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/writer/zxing_writer.wasm'));
  prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(wasm).buffer } });
});

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 } });
  uploads = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/(labels|scripts|files)\b/.test(request.url())) uploads.push(request.url());
  });
  await page.route('**/api/labels', async (route) => {
    if (route.request().method() === 'GET') await route.fulfill({ json: { host: 'example.com' } });
    else await route.continue();
  });
});
afterEach(async () => {
  await page.context().close();
  await app.close();
});

const photo = (codes: string[], format: LabelFormat = 'Code39') => photoOf({
  width: 1250, height: 960, seed: 1, conditions: CLEAR,
  placed: codes.map((text, i) => ({
    label: { text, format },
    pose: { x: 0, y: -315 + 210 * i, rotation: 0, tilt: 0, tiltAxis: 0, pixelsPerModule: 3 },
  })),
});
const button = (name: string) => page.getByRole('button', { name, exact: true });
const take = async (codes: string[], format?: LabelFormat) =>
  page.locator('.label-photos input[type=file]').setInputFiles(await photo(codes, format));

it('reads an iLO label locally, asks about every value and saves only the confirmed ones', async () => {
  await page.goto('/new?as=asset');
  await page.locator('input[name=name]').fill('Example server');
  await take(['P12345-B21', serial, host, password]);
  await button(`Yes, Factory password ${password}`).waitFor();
  expect(await page.getByRole('combobox', { name: `What is ${password}?` }).count()).toBe(0);
  expect(await page.getByLabel('Serial number', { exact: true }).inputValue()).toBe('');
  await button(`Yes, Serial number ${serial}`).click();
  await button(`Yes, Factory host name ${host}`).click();
  await button('No, Factory user name Administrator').click();
  await button(`Yes, Factory password ${password}`).click();
  expect(await page.getByText(/Keep this photo|Ask Claude/).count()).toBe(0);
  await button('Add').click();
  await button('Factory login Show').waitFor();
  expect(uploads).toEqual([]);
  const asset = await app.running.newest();
  expect(asset.serialNumber).toBe(serial);
  expect((await app.running.detail(asset.id)).files).toEqual([]);
  expect(await app.running.get(`/api/things/${asset.id}/factory-login`)).toEqual({ username: '', hostname: host, password });
  expect(await page.evaluate('JSON.stringify(sessionStorage)')).not.toContain(password);
});

it('does not send a partial sticker from the factory login editor, even if it cannot be read', async () => {
  await page.goto('/new?as=asset');
  await button('Factory login').click();
  await page.locator('.factory-fields input[type=file]').setInputFiles(await photo([password]));
  await page.getByText(/Include the iLO DNS/).waitFor();
  expect(uploads).toEqual([]);
  expect(await page.getByText(password).count()).toBe(0);
});

it('offers all three corrections and never sends a corrected password back for another reading', async () => {
  const asset = await app.running.add({ name: 'Server', factoryLogin: { username: 'Original' } });
  await page.goto(`/${asset.code}/edit`);
  const value = 'XX0ABCDE7403141P0A1B';
  await take([value], 'Code128');
  const select = page.getByRole('combobox', { name: `What is ${value}?` });
  await select.waitFor();
  const options = await select.locator('option').allTextContents();
  expect(options).toEqual(expect.arrayContaining(['Factory user name', 'Factory password', 'Factory host name']));
  const requests = uploads.length;
  await select.selectOption({ label: 'Factory password' });
  await button(`Yes, Factory password ${value}`).click();
  await button('Save').click();
  await button('Factory login Show').waitFor();
  expect(uploads).toHaveLength(requests);
  expect((await app.running.thing(asset.id)).serialNumber).toBe('');
  expect(await app.running.get(`/api/things/${asset.id}/factory-login`)).toEqual({ username: 'Original', password: value, hostname: '' });
});
