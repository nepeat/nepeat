import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it, vi } from 'vitest';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { CLEAR } from '../bench/scene.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { photoOf } from './photo.js';

const site = inject('site');
const splash = inject('splash');
const phone = { width: 382, height: 580 };
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
const button = (name: string) => page.getByRole('button', { name, exact: true });
const tab = (name: string) => page.locator('.tabs').getByRole('link', { name, exact: true });
const back = () => button('Back').click();
const update = async () => {
  await page.locator('.update-mark').click();
  await button('Update binventory').click();
};

beforeEach(async () => {
  app = await serveBrowserApp(site, { splash });
  const browser = await openChromium();
  page = await browser.newPage({ baseURL: app.address, viewport: phone, hasTouch: true });
  await page.addInitScript('Object.defineProperty(navigator, "standalone", { value: true })');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await page.context().close();
  await app.close();
});

async function rollOut() {
  vi.stubEnv('COMMIT', 'another-build');
  app.update(site);
  await page.evaluate('dispatchEvent(new Event("online"))');
  await page.locator('.update-mark').waitFor();
}

it('offers the same install before and after sign-in and publishes only the install files', async () => {
  const server = app.running.open({ site, splash });
  await page.goto('/');
  const script = await page.locator('script[type=module]').getAttribute('src');
  for (const path of [script!, '/index.html', '/sw.js', '/other.png', '/files/1', '/api/session']) {
    expect((await server.request(path)).status).toBe(401);
  }
  for (const signedIn of [true, false]) {
    if (!signedIn) {
      await app.running.db.run('DELETE FROM sessions');
      await page.reload();
      await button('Login with Main').waitFor();
    }
    expect(await page.locator('link[rel=manifest]').getAttribute('href')).toBe('/manifest.webmanifest');
    expect(await page.locator('link[rel=apple-touch-icon]').getAttribute('href')).toBe('/apple-touch-icon.png?v=emma');
    expect(await page.locator('link[rel=icon]').getAttribute('href')).toBe('/icon.svg?v=emma');
    expect(await page.locator('meta[name="viewport"]').getAttribute('content')).toContain('maximum-scale=1');
    expect(await page.evaluate('getComputedStyle(document.documentElement).touchAction'), `signedIn=${signedIn}`).toBe('pan-x pan-y');
  }
  const response = await server.request('/manifest.webmanifest');
  expect(response.headers.get('content-type')).toContain('application/manifest+json');
  expect(await response.json()).toMatchObject({
    id: '/', scope: '/', start_url: '/', display: 'standalone', name: 'binventory',
    icons: expect.arrayContaining([
      expect.objectContaining({ src: '/icon.svg?v=emma', sizes: '192x192' }),
      expect.objectContaining({ src: '/apple-touch-icon.png?v=emma', sizes: '512x512' }),
      expect.objectContaining({ src: '/apple-touch-icon.png?v=emma', sizes: '512x512', purpose: 'maskable' }),
    ]),
  });
  expect(await page.evaluate(`Promise.all(['/icon.svg', '/apple-touch-icon.png'].map(async src => {
    const image = new Image();
    image.src = src;
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  }))`)).toEqual([[192, 192], [512, 512]]);
});

it('disables page zoom only in standalone, without shrinking fields or blocking scrolling', async () => {
  const browser = await openChromium();
  for (const viewport of [phone, { width: 669, height: 867 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/new');
    const installed = await page.evaluate<{ viewport: string; action: string; fields: number[] }>(`({
      viewport: document.querySelector('meta[name="viewport"]').getAttribute('content'),
      action: getComputedStyle(document.documentElement).touchAction,
      fields: [...document.querySelectorAll('input, select, textarea')]
        .filter((field) => field.getBoundingClientRect().width > 1)
        .map((field) => parseFloat(getComputedStyle(field).fontSize)),
    })`);
    expect(installed.viewport).toContain('maximum-scale=1, user-scalable=no');
    expect(installed.action).toBe('pan-x pan-y');
    expect(installed.fields.length).toBeGreaterThan(0);
    expect(Math.min(...installed.fields)).toBeGreaterThanOrEqual(16);
    expect(await page.locator('.viewer').count()).toBe(0);
    expect(await page.evaluate('document.documentElement.scrollHeight > innerHeight')).toBe(true);
    await page.locator('.choice').getByText('Bin', { exact: true }).tap();
    await page.locator('.choice').getByText('Asset', { exact: true }).tap();
    expect(await page.getByRole('radio', { name: 'Asset' }).isChecked()).toBe(true);

    const tabPage = await browser.newPage({ baseURL: app.address, viewport, hasTouch: true });
    try {
      await tabPage.goto('/new');
      expect(await tabPage.locator('meta[name="viewport"]').getAttribute('content')).not.toContain('maximum-scale');
      expect(await tabPage.evaluate('getComputedStyle(document.documentElement).touchAction')).toBe('auto');
    } finally {
      await tabPage.context().close();
    }
  }
  await page.addInitScript(`(() => {
    Object.defineProperty(navigator, 'standalone', { value: false });
    const original = window.matchMedia.bind(window);
    window.matchMedia = (query) => query === '(display-mode: standalone)'
      ? { ...original(query), matches: true }
      : original(query);
  })()`);
  await page.goto('/');
  expect(await page.locator('meta[name="viewport"]').getAttribute('content')).toContain('maximum-scale=1');
});

it('reads the label on Emma’s bin from both finished icons, even with a home screen mask', async () => {
  const path = createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm');
  const wasmBinary = new Uint8Array(readFileSync(path)).buffer;
  await prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
  await page.goto('/');
  for (const rel of ['icon', 'apple-touch-icon']) {
    for (const size of [512, 180]) {
      for (const [mask, radius] of Object.entries({ plain: 0, rounded: 0.23, round: 0.5 })) {
        const png = await page.evaluate<string>(`(async () => {
          const image = new Image();
          image.src = document.querySelector('link[rel="${rel}"]').href;
          await image.decode();
          const canvas = document.createElement('canvas');
          const side = canvas.width = canvas.height = ${size};
          const ctx = canvas.getContext('2d', { alpha: false });
          ctx.roundRect(0, 0, side, side, side * ${radius});
          ctx.clip();
          ctx.drawImage(image, 0, 0, side, side);
          return canvas.toDataURL().split(',')[1];
        })()`);
        const codes = await readBarcodes(Buffer.from(png, 'base64'), { formats: ['QRCode'] });
        expect(codes, `${rel} at ${size}, ${mask}`).toMatchObject([{ text: 'HTTPS://EMMA.PET', ecLevel: 'Q', version: '1' }]);
      }
    }
  }
});

it('goes back through app pages and never past the first one, including a direct link', async () => {
  await page.goto('/places');
  await tab('Find').click();
  await page.getByRole('searchbox').fill('Blue box');
  await tab('Scan').click();
  await back();
  await page.waitForURL('**/?q=Blue%20box');
  await page.reload();
  await page.setViewportSize({ width: 1104, height: 800 });
  await back();
  await page.waitForURL('**/places');
  await back();
  await page.waitForURL(app.address + '/');
  expect(await button('Back').isDisabled()).toBe(true);
});

it('offers an update on reconnect but waits for a safe page and an explicit reload, keeping a draft', async () => {
  await page.goto('/new');
  const name = page.getByLabel('Name', { exact: true });
  await name.fill('Blue box');
  await rollOut();
  await update();
  expect(await button('Reload').count()).toBe(0);
  await button('Keep working').click();
  expect(await name.inputValue()).toBe('Blue box');
  await tab('Find').click();
  await update();
  await button('Later').click();
  await page.setViewportSize({ width: 1104, height: 800 });
  await button('Update binventory').click();
  vi.unstubAllEnvs();
  app.update(site);
  await Promise.all([page.waitForEvent('load'), button('Reload').click()]);
  await page.getByRole('link', { name: 'Add', exact: true }).first().click();
  await page.getByText(/You filled this in before/).waitFor();
  expect(await name.inputValue()).toBe('Blue box');
  expect(await button('Update binventory').count()).toBe(0);
});

it('does not reload over unsaved stock', async () => {
  await app.running.add({ type: 'consumable', name: 'Bolts', quantity: 8 });
  await page.goto('/?q=Bolts');
  await rollOut();
  await page.route('**/pick', (route) => route.abort());
  await page.getByRole('button', { name: /^Take one Bolts/ }).click();
  await update();
  await page.getByText(/Wait for Take and Stow/).waitFor();
  expect(await button('Reload').count()).toBe(0);
});

it('waits for a photo and a label that are still on their way from a page that was left', async () => {
  const box = await app.running.add({ type: 'asset', name: 'Oil lamp' });
  const photo = await photoOf({ width: 600, height: 400, seed: 4, placed: [], conditions: CLEAR });
  const held: (() => void)[] = [];
  await page.route(/\/files\?|\/print\/jobs$/, async (route) => {
    await new Promise<void>((resolve) => held.push(resolve));
    await route.continue();
  });
  const waitsFor = async (reason: RegExp) => {
    await tab('Find').click();
    await update();
    await page.getByText(reason).waitFor();
    expect(await button('Reload').count()).toBe(0);
    await button('Keep working').click();
    held.pop()!();
    const close = page.getByRole('button', { name: /^(Later|Keep working)$/ });
    await expect.poll(async () => {
      await update();
      const answer = await close.innerText();
      await close.click();
      return answer;
    }).toBe('Later');
  };
  await page.goto(`/${box.code}`);
  await rollOut();
  await page.getByLabel('Add a photo').setInputFiles(photo);
  await expect.poll(() => held.length).toBe(1);
  await waitsFor(/still being saved/);
  expect((await app.running.detail(box.code)).files).toHaveLength(1);

  await tab('Add').click();
  await page.getByLabel('Name', { exact: true }).fill('Oil can');
  await page.getByLabel('Print its label').check();
  await button('Add').click();
  await expect.poll(() => held.length).toBe(1);
  await waitsFor(/until the labels are sent/);
});

it('waits for photos in an unfinished Add, even after leaving the form', async () => {
  await page.goto('/new');
  const photo = await photoOf({ width: 600, height: 400, seed: 3, placed: [], conditions: CLEAR });
  await page.locator('.label-photos input[type=file]').setInputFiles(photo);
  const keep = page.getByLabel('Keep this photo');
  await keep.check();
  await tab('Find').click();
  await rollOut();
  await update();
  await page.getByText(/Finish adding the photos/).waitFor();
  expect(await button('Reload').count()).toBe(0);
  await button('Keep working').click();
  await tab('Add').click();
  expect(await keep.isChecked()).toBe(true);
});

it('keeps navigation and the update inside the safe area as the phone opens and turns', async () => {
  await page.goto('/places');
  await rollOut();
  for (const [width, height, top, side, bottom] of [
    [382, 580, 59, 0, 34], [669, 867, 59, 0, 34], [951, 585, 0, 54, 21], [594, 368, 0, 54, 21],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.addStyleTag({ content: `:root { --inset-top: ${top}px; --inset-left: ${side}px; --inset-right: ${side}px; --inset-bottom: ${bottom}px }` });
    await page.locator('.update-mark').click();
    const parts = page.locator('.tabs > a, .tabs > .back, .more > button, .more-pages, .more-pages a, .more-pages .update');
    for (const part of await parts.all()) {
      const box = (await part.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(top);
      expect(box.y + box.height).toBeLessThanOrEqual(height - bottom + 1);
      expect(box.x).toBeGreaterThanOrEqual(side);
      expect(box.x + box.width).toBeLessThanOrEqual(width - side + 1);
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    await button('Update binventory').click();
    await button('Later').click();
  }
});
