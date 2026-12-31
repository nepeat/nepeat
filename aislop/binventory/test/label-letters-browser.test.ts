import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { drawPicture } from '../src/server/label-canvas.js';
import { readPicture } from '../src/shared/picture.js';
import { drawnLabel, openChromium, serveBrowserApp } from './browser-app.js';
import { SETTINGS } from './helpers.js';

const site = inject('site');
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;

beforeEach(async () => {
  app = await serveBrowserApp(site);
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 } });
});
afterEach(async () => {
  await page.context().close();
  await app.close();
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const jobs = () => app.running.db.all('SELECT id FROM print_jobs');
async function printOf(name: string) {
  const { code } = await app.running.add({ type: 'bin', name });
  await page.goto(`/${code}`);
  await button('More').click();
  await button('Print').click();
  await page.getByRole('img', { name: `Label for ${code}` }).waitFor();
  return code;
}

it.each([['Big', 100], ['Small', 30]] as const)('prints the Japanese name of the %s preview', async (size, length) => {
  const code = await printOf('電源ケーブル USB');
  await page.getByRole('dialog').getByRole('radio', { name: new RegExp(`^${size}`) }).check();
  const { canvas } = await drawPicture(null, { code, name: '電源ケーブル USB', assetTag: '' }, SETTINGS.publicUrl, { length });
  await expect.poll(async () => {
    const shown = await loadImage(Buffer.from((await drawnLabel(page)).split(',')[1]!, 'base64'));
    const copy = createCanvas(shown.width, shown.height);
    copy.getContext('2d').drawImage(shown, 0, 0);
    return readPicture(copy) === readPicture(canvas);
  }).toBe(true);
  const job = page.waitForRequest('**/api/print/jobs');
  await button('Send, to print later').click();
  expect((await job).postDataJSON().picture === readPicture(canvas)).toBe(true);
});

it('says so instead of printing when the letters do not come', async () => {
  const asked: string[] = [];
  await page.route('**/api/print/fold', (route) => {
    asked.push(route.request().postDataJSON().name);
    return route.fulfill({ status: 500, json: { error: 'Something went wrong' } });
  });
  await printOf('Cable tote');
  await drawnLabel(page);
  expect(asked).toEqual([]);
  await printOf('備品');
  await page.getByText('Could not draw the label. Reload and try again.').waitFor();
  await button('Send, to print later').click();
  await page.getByText('Something went wrong').waitFor();
  expect(await jobs()).toEqual([]);
  expect(new Set(asked)).toEqual(new Set(['備品']));

  await page.unroute('**/api/print/fold');
  await printOf('\u{20001}麺');
  await page.getByText('No label font has \u{20001}.').waitFor();
});

it('draws a label with an emoji here, where there may be a font for it', async () => {
  const answer = page.waitForResponse('**/api/print/fold');
  await printOf('工具 🔧');
  expect(await (await answer).json()).toEqual({ png: null });
  await drawnLabel(page);
});
