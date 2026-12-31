import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, expect, inject, it, vi } from 'vitest';
import * as ids from '../src/server/ids.js';
import type { ProductDetail, Thing } from '../src/shared/types.js';
import { launchChromium, serveBrowserApp } from './browser-app.js';
import { glb, scanForm } from './scan3d.js';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const site = inject('site');
let browser: Browser;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let context: BrowserContext;
let page: Page;
let can: Thing;
let problems: string[];

beforeAll(async () => {
  browser = await launchChromium(['--use-angle=swiftshader', '--enable-unsafe-swiftshader']);
  return () => browser.close();
});
beforeEach(async ({ onTestFinished }) => {
  app = await serveBrowserApp(site);
  problems = [];
  const id = vi.spyOn(ids, 'randomId').mockReturnValueOnce('can472'.padEnd(26, 'x'));
  onTestFinished(() => id.mockRestore());
  can = await app.running.add({ type: 'asset', name: 'Soup can', product: { vendor: 'Moth & Kettle', name: 'Soup can', model: '', partNumbers: [] } });
});
afterEach(async () => {
  await context?.close();
  await app?.close();
  expect(problems).toEqual([]);
});

async function open(path: string, viewport = { width: 382, height: 580 }) {
  context = await browser.newContext({ baseURL: app.address, viewport });
  page = await context.newPage();
  page.on('pageerror', ({ message }) => problems.push(message));
  page.on('console', (message) => { if (/Content Security Policy/.test(message.text())) problems.push(message.text()); });
  await page.goto(path);
}
const detail = () => app.running.get<ProductDetail>(`/api/products/${can.product!.id}`);
const dialog = (name: string) => page.getByRole('dialog', { name });
const button = (name: string) => page.getByRole('button', { name, exact: true });

async function add(file = 'test/can.glb', field = 'Add 3D scan', height = '11') {
  await page.getByLabel(field, { exact: true }).setInputFiles(file);
  await page.getByLabel('Height in cm').fill(height);
  await button('Next').click();
}

it('adds, shows, replaces and removes the 3D scan of a type', async () => {
  await open(`/types/${can.product!.id}`);
  await add();
  const adding = dialog('Add 3D scan');
  await adding.getByText('7.6 × 11.0 × 7.6 cm').waitFor();
  await adding.getByRole('link', { name: 'Robin' }).waitFor();
  await button('Tip forward').click();
  await adding.getByText('11.0 × 11.0 × 15.9 cm').waitFor();
  for (const size of ['7.6 × 11.0 × 7.6 cm', '11.0 × 11.0 × 15.9 cm', '7.6 × 11.0 × 7.6 cm']) {
    await expect.poll(() => button('Tip forward').isEnabled()).toBe(true);
    await button('Tip forward').click();
    await adding.getByText(size).waitFor();
  }
  await button('Save').click();
  const tile = page.getByRole('button', { name: '3D scan of Moth & Kettle Soup can' });
  await tile.waitFor();
  expect(await adding.count()).toBe(0);

  const { scan } = await detail();
  expect(scan!.size[1]).toBeCloseTo(0.11, 4);
  expect(scan!.credit).toEqual({
    title: 'Pumpkin & Thunder', author: 'Robin (https://example.com/robin)', license: 'CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)',
    source: 'https://example.com/cans/1', copyright: 'Moth & Kettle',
  });
  const saved = Buffer.from(await (await app.running.request(`/files/${scan!.id}`)).arrayBuffer());
  expect(saved.includes('Kitchen shelf')).toBe(false);
  expect(saved.length).toBeLessThan(200_000);

  await page.goto(`/${can.code}`);
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  await tile.scrollIntoViewIfNeeded();
  expect(requests.filter((url) => /model-viewer|\/files\//.test(url) && !url.endsWith(scan!.still))).toEqual([]);
  await tile.click();
  const viewer = dialog('Moth & Kettle Soup can');
  await viewer.getByText('7.6 × 11.0 × 7.6 cm').waitFor();
  await expect.poll(() => viewer.locator('model-viewer').evaluate((node) => {
    const { loaded, model } = node as unknown as { loaded: boolean; model?: { materials: { pbrMetallicRoughness: { baseColorTexture?: { texture?: unknown } } }[] } };
    return loaded && Boolean(model?.materials.some(({ pbrMetallicRoughness: { baseColorTexture } }) => baseColorTexture?.texture));
  }), { timeout: 30_000 }).toBe(true);
  expect(await viewer.getByRole('link', { name: 'Pumpkin & Thunder' }).getAttribute('href')).toBe('https://example.com/cans/1');
  await button('Close').click();

  await page.goto(`/types/${can.product!.id}`);
  await add('test/can.glb', 'Replace the 3D scan', '12,5');
  await dialog('Replace the 3D scan').getByText('8.6 × 12.5 × 8.6 cm').waitFor();
  await button('Save').click();
  await expect.poll(async () => (await detail()).scan!.size[1]).toBeCloseTo(0.125, 4);
  await button('Remove the 3D scan').click();
  await button('Remove').click();
  await page.getByLabel('Add 3D scan', { exact: true }).waitFor({ state: 'attached' });
  expect((await detail()).scan).toBeUndefined();
});

it('keeps the chosen file and height when another device adds a scan', async () => {
  const type = can.product!.id;
  await open(`/types/${type}`);
  await page.getByLabel('Add 3D scan', { exact: true }).setInputFiles('test/can.glb');
  const height = page.getByLabel('Height in cm');
  await height.fill('12,5');
  const { raw, headers } = scanForm();
  expect((await app.running.request(`/api/products/${type}/scan`, { method: 'PUT', body: raw, headers })).status).toBe(204);
  await page.evaluate("dispatchEvent(new Event('focus'))");
  await page.locator('input[aria-label="Replace the 3D scan"]').waitFor({ state: 'attached' });
  expect(await height.count()).toBe(1);
  expect(await height.inputValue()).toBe('12,5');
  await button('Next').click();
  await button('Save').click();
  await dialog('Add 3D scan').getByText(/The 3D scan of this type changed/).waitFor();
});

it('keeps the entered height when the scan cannot be packed', async () => {
  await open(`/types/${can.product!.id}`);
  const buffer = glb({ edit: (json) => { json.nodes[0].scale = [1, 0, 1]; } });
  await page.getByLabel('Add 3D scan', { exact: true }).setInputFiles({ name: 'flat.glb', mimeType: 'model/gltf-binary', buffer });
  const height = page.getByLabel('Height in cm');
  await height.fill('12,5');
  await button('Next').click();
  await page.getByText('This shape is flat, so it has no height').waitFor();
  expect(await height.inputValue()).toBe('12,5');
});

it('says what is wrong with a file and asks before a scan is lost', async () => {
  await open(`/types/${can.product!.id}`, { width: 1280, height: 800 });
  await page.getByLabel('Add 3D scan', { exact: true }).setInputFiles('package.json');
  await page.getByText('This file is not a GLB').waitFor();
  await button('Cancel').click();
  await page.getByLabel('Add 3D scan', { exact: true }).setInputFiles('test/can.glb');
  await page.getByLabel('Height in cm').fill('0');
  await button('Next').click();
  await page.getByText('Enter a height from 0.1 to 1000 cm').waitFor();
  await button('Cancel').click();
  await dialog('Discard what you filled in?').waitFor();
  await button('Discard').click();
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
});

it('writes a WebP where the browser cannot', async () => {
  const png = 'const own = OffscreenCanvas.prototype.convertToBlob; OffscreenCanvas.prototype.convertToBlob = function () { return own.call(this, { type: "image/png" }); };\n';
  await open(`/types/${can.product!.id}`);
  await context.route(/\/assets\/worker-.*\.js/, async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, body: png + await answer.text() });
  });
  await page.evaluate(png);
  await add();
  await button('Save').click();
  await page.getByRole('button', { name: '3D scan of Moth & Kettle Soup can' }).waitFor();
  const { scan } = await detail();
  const still = Buffer.from(await (await app.running.request(`/files/${scan!.still}`)).arrayBuffer());
  expect(still.toString('latin1', 8, 12)).toBe('WEBP');
});

it('says nothing about 3D scans in a home without premium', async () => {
  await app.running.db.run('UPDATE households SET premium = 0');
  await open(`/types/${can.product!.id}`);
  await page.getByRole('heading', { name: 'In the inventory' }).waitFor();
  expect(await page.getByText('3D').count()).toBe(0);
});
