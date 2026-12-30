import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { webkit, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, it } from 'vitest';
import { openDirectory } from '../src/server/directory.js';
import type { ThingDetail } from '../src/shared/types.js';
import { launchChromium, serveBrowserApp } from './browser-app.js';
import { JPEG } from './photos.js';
import { scanForm } from './scan3d.js';

let browser: Browser;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let context: BrowserContext;
let page: Page;
let other: Server;
let elsewhere: string;
let code: string;
let read: string[];

beforeAll(async () => {
  browser = await (process.env['BINVENTORY_WEBKIT'] === '1' ? webkit.launch() : launchChromium());
});
afterAll(() => browser.close());

/** Another port of the same host is another origin on the same site, as a page on *.slop.owo.me is. */
beforeEach(async () => {
  read = [];
  app = await serveBrowserApp(inject('site'), ({ directory }) => {
    const files = openDirectory(directory);
    return { files: { ...files, get: (key) => (read.push(key), files.get(key)) } };
  });
  other = createServer((_, response) => response.setHeader('content-type', 'text/html').end('<!doctype html><title>Elsewhere</title>'));
  await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
  elsewhere = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
  ({ code } = await app.running.add({ name: 'Drill', type: 'asset' }));
  context = await browser.newContext({ baseURL: app.address });
  page = await context.newPage();
});
afterEach(async () => {
  await context?.close();
  await new Promise((resolve) => other.close(resolve));
  await app?.close();
});

const show = (address: string) => page.evaluate(`new Promise((resolve) => {
  const image = new Image();
  image.onload = () => resolve('shown');
  image.onerror = () => resolve('refused');
  image.src = ${JSON.stringify(address)};
})`);

it('shows a photo in the app and not on another page', async () => {
  const saved = await app.running.upload(code, 'image/jpeg', new Uint8Array(JPEG));
  const photo = `${app.address}/files/${((await saved.json()) as { id: string }).id}`;
  await page.goto(`/${code}`);
  expect(await show(photo)).toBe('shown');
  await page.goto(elsewhere);
  const before = read.length;
  expect(await show(photo)).toBe('refused');
  expect(read).toHaveLength(before);
});

it('does not show another page a picture that the browser has kept', async () => {
  const { id, product } = await app.running.add({ name: 'Can', type: 'asset', product: { name: 'Can' } });
  const form = scanForm();
  expect((await app.running.request(`/api/products/${product!.id}/scan`, { method: 'PUT', headers: form.headers, body: form.raw })).status).toBe(204);
  const { scan } = await app.running.get<ThingDetail>(`/api/things/${id}`);
  const still = `${app.address}/files/${scan!.still}`;
  await page.goto('/');
  expect(await show(still)).toBe('shown');
  await page.goto(elsewhere);
  expect(await show(still)).toBe('refused');
});

it('follows a link from another page, in the same tab and in a new one', async () => {
  for (const target of ['_self', '_blank']) {
    await page.goto(elsewhere);
    await page.evaluate(`document.body.innerHTML = '<a target="${target}" href="${app.address}/${code}">Drill</a>'`);
    const opened = target === '_blank' ? context.waitForEvent('page') : Promise.resolve(page);
    await page.getByRole('link').click();
    await (await opened).getByRole('heading', { name: /Drill/ }).first().waitFor();
  }
});
