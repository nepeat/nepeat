import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { missRailInsetOnce } from '@aislop/frontend/shots/browser';
import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it, vi } from 'vitest';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { CLEAR } from '../bench/scene.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { photoOf } from './photo.js';
import { readJobs } from './printing.js';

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
  const context = await browser.newContext({ baseURL: app.address, viewport: phone, hasTouch: true });
  page = await context.newPage();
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
      await page.goto('about:blank');
      await app.running.db.run('DELETE FROM sessions');
      await page.goto('/');
      await button('Login with Main').waitFor();
    }
    expect(await page.locator('link[rel=manifest]').getAttribute('href')).toBe('/manifest.webmanifest');
    expect(await page.locator('link[rel=apple-touch-icon]').getAttribute('href')).toBe('/apple-touch-icon.png?v=emma');
    expect(await page.locator('link[rel=icon]').getAttribute('href')).toBe('/icon.svg?v=emma');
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

it('offers an update on reconnect and waits for an explicit reload, keeping a draft', async () => {
  await page.goto('/new');
  const name = page.getByLabel('Name', { exact: true });
  await name.fill('Blue box');
  await rollOut();
  await update();
  await button('Reload').waitFor();
  await button('Later').click();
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

it('warns about unconfirmed stock and lets the person reload anyway', async () => {
  await app.running.add({ type: 'consumable', name: 'Bolts', quantity: 8 });
  await page.goto('/?q=Bolts');
  await rollOut();
  await page.route('**/pick', (route) => route.abort());
  await page.getByRole('button', { name: /^Take one Bolts/ }).click();
  await update();
  await page.getByText(/Take and Stow changes may not arrive/).waitFor();
  expect(await button('Reload').count()).toBe(0);
  await Promise.all([page.waitForEvent('load'), button('Reload anyway').click()]);
});

it('warns about a photo and a label still on their way after leaving the page', async () => {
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
    await button('Reload anyway').waitFor();
    held.pop()!();
    await button('Later').click();
  };
  await page.goto(`/${box.code}`);
  await rollOut();
  await page.getByLabel('Add a photo').setInputFiles(photo);
  await expect.poll(() => held.length).toBe(1);
  await waitsFor(/your photo may not arrive/);
  expect((await app.running.detail(box.code)).files).toHaveLength(1);

  await tab('Add').click();
  await page.getByLabel('Name', { exact: true }).fill('Oil can');
  await page.getByLabel('Print its label').check();
  await button('Add').click();
  await expect.poll(() => held.length).toBe(1);
  await waitsFor(/your labels may not arrive/);
});

it('warns about photos in an unfinished Add, even after leaving the form', async () => {
  await page.goto('/new');
  const photo = await photoOf({ width: 600, height: 400, seed: 3, placed: [], conditions: CLEAR });
  await page.locator('.label-photos input[type=file]').setInputFiles(photo);
  const keep = page.getByLabel('Keep this photo');
  await keep.check();
  await tab('Find').click();
  await rollOut();
  await update();
  await page.getByText('The photo in Add would be lost.').waitFor();
  expect(await button('Reload').count()).toBe(0);
  await button('Keep working').click();
  await tab('Add').click();
  expect(await keep.isChecked()).toBe(true);
  await update();
  await page.getByText('The photo in Add would be lost.').waitFor();
  await Promise.all([page.waitForEvent('load'), button('Reload anyway').click()]);
  await page.getByLabel('Name', { exact: true }).waitFor();
  expect(await keep.count()).toBe(0);
});

const reloadFromMore = async () => {
  await button('More').click();
  await button('Reload').click();
};

it('reloads a draft in the installed app without an update, but has no such menu item in a tab', async () => {
  await page.goto('/new');
  const name = page.getByLabel('Name', { exact: true });
  await name.fill('Blue box');
  await Promise.all([page.waitForEvent('load'), reloadFromMore()]);
  expect(await name.inputValue()).toBe('Blue box');

  const tab = await page.context().newPage();
  await tab.goto('/');
  await tab.getByRole('button', { name: 'More', exact: true }).click();
  expect(await tab.getByRole('button', { name: 'Reload' }).count()).toBe(0);
});

it('keeps the Edit draft but not the factory login or photos', async () => {
  const lamp = await app.running.add({ type: 'asset', name: 'Lamp' });
  await page.goto(`/${lamp.code}/edit`);
  const description = page.getByLabel('Description', { exact: true });
  await description.fill('Reading light');
  await button('Factory login').click();
  const host = page.getByLabel('Host name (DNS name)');
  await host.fill('light.example');
  const photo = await photoOf({ width: 600, height: 400, seed: 5, placed: [], conditions: CLEAR });
  await page.locator('.label-photos input[type=file]').setInputFiles(photo);
  await page.getByLabel('Keep this photo').waitFor();
  await reloadFromMore();
  const text = await page.getByRole('dialog').innerText();
  expect(text).toMatch(/factory login changes/);
  expect(text).toMatch(/photo in Edit/);
  expect(text).not.toMatch(/description/i);
  await Promise.all([page.waitForEvent('load'), button('Reload anyway').click()]);
  expect(await description.inputValue()).toBe('Reading light');
  await button('Factory login').click();
  expect(await host.inputValue()).toBe('');
  expect(await page.getByLabel('Keep this photo').count()).toBe(0);
});

it('offers reload during a save and reuses the same key after a lost answer', async () => {
  await page.goto('/new');
  await page.getByLabel('Name', { exact: true }).fill('Reading lamp');
  const arrived = Promise.withResolvers<void>();
  await page.route('**/api/things', async (route) => {
    await route.fetch();
    arrived.resolve();
  }, { times: 1 });
  await button('Add').click();
  await arrived.promise;
  await reloadFromMore();
  await page.getByText('If you reload now, your save may not arrive.').waitFor();
  await Promise.all([page.waitForEvent('load'), button('Reload anyway').click()]);
  await page.getByText(/Try Add again/).waitFor();
  await button('Add').click();
  await page.waitForURL('**/itm-*');
  expect(await app.running.search('Reading lamp')).toHaveLength(1);
});

it('keeps a count and warns only about the unsent entry on the count queue', async () => {
  const bin = await app.running.add({ name: 'Blue box', type: 'bin' });
  await app.running.add({ name: 'Torch', parent: bin.id });
  await page.goto('/count');
  const field = page.getByLabel('Code or name of another bin');
  await field.fill('Other bin');
  await rollOut();
  await update();
  await page.getByText(/your entry in “Code or name of another bin”/i).waitFor();
  await button('Keep working').click();
  await field.fill('');
  await update();
  await button('Later').click();
  await page.goto(`/count/${bin.code}`);
  const tick = page.getByRole('checkbox', { name: /Torch/ });
  await tick.check();
  await update();
  await Promise.all([page.waitForEvent('load'), button('Reload').click()]);
  expect(await tick.isChecked()).toBe(true);
});

it('keeps the order fields and warns only about its receipt file', async () => {
  await page.goto('/orders/new');
  const seller = page.getByLabel('Seller', { exact: true });
  await seller.fill('Sample shop');
  await page.locator('.label-photos input[type=file]:enabled').setInputFiles({
    name: 'sample.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 invented'),
  });
  await page.getByText(/sample.pdf is kept/).waitFor();
  await reloadFromMore();
  await page.getByText('The receipt file would be lost.').waitFor();
  await Promise.all([page.waitForEvent('load'), button('Reload anyway').click()]);
  expect(await seller.inputValue()).toBe('Sample shop');
  expect(await page.getByText(/sample.pdf is kept/).count()).toBe(0);
});

it('warns about unfinished loan details, not the gathered entries on a pick list', async () => {
  const bag = await app.running.add({ name: 'Bag', type: 'bin' });
  const item = { id: bag.id, quantity: 1 };
  await app.running.send('POST', '/api/picks', { target: { name: 'Kit' }, items: [item] });
  await app.running.send('POST', '/api/picks/1', { kind: 'mark', revision: 1, ...item });
  await page.goto('/picks/1');
  await button('Finish (1)').click();
  await button('Lend to a friend').click();
  await page.getByLabel('Lend to', { exact: true }).fill('Alice');
  await reloadFromMore();
  await page.getByText('The loan details you entered would be lost.').waitFor();
  await Promise.all([page.waitForEvent('load'), button('Reload anyway').click()]);
  await button('Finish (1)').waitFor();
});

it('keeps the print queue and retries an interrupted batch without printing twice', async () => {
  const box = await app.running.add({ type: 'bin', name: 'Toolbox' });
  const bag = await app.running.add({ type: 'bin', name: 'Bag' });
  await page.goto(`/labels?codes=${box.code},${bag.code}`);
  await page.getByRole('button', { name: /^Do not print the label of Bag/ }).click();
  await reloadFromMore();
  await page.getByText(/undo removing labels from the queue/).waitFor();
  await button('Keep working').click();
  await button('Undo').click();
  const send = page.getByRole('button', { name: /^Send 2 labels/ });
  const arrived = Promise.withResolvers<void>();
  await page.route('**/api/print/jobs', async (route) => {
    if (route.request().postDataJSON().thing !== bag.id) return route.continue();
    await route.fetch();
    arrived.resolve();
  });
  await send.click();
  await arrived.promise;
  await reloadFromMore();
  await page.getByRole('dialog').waitFor();
  expect(await page.getByRole('dialog').innerText()).toContain('your labels may not arrive');
  await Promise.all([page.waitForEvent('load'), button('Reload anyway').click()]);
  await page.unroute('**/api/print/jobs');
  await send.click();
  await send.waitFor();
  expect((await readJobs(app.running)).map(({ thing }) => thing.code)).toEqual([bag.code, box.code]);
});

it('offers updates in Admin without opening the household change feed', async () => {
  const sockets: string[] = [];
  page.on('websocket', (socket) => sockets.push(socket.url()));
  await page.goto('/admin');
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  vi.stubEnv('COMMIT', 'another-build');
  app.update(site);
  await page.evaluate('dispatchEvent(new Event("online"))');
  await button('Update binventory').click();
  await Promise.all([page.waitForEvent('load'), button('Reload').click()]);
  expect(new URL(page.url()).pathname).toBe('/admin');
  expect(sockets).toEqual([]);
});

it('lines up the tabs, their rule and More with the page beside a status strip', async () => {
  await page.setViewportSize({ width: 408, height: 594 });
  await page.goto('/');
  await page.addStyleTag({ content: ':root { --inset-right: 48px; --inset-bottom: 14px }' });
  await button('More').tap();
  const search = (await page.locator('main .search').boundingBox())!;
  const start = search.x;
  const end = start + search.width;
  const rule = await page.evaluate(`(() => {
    const style = getComputedStyle(document.querySelector('.tabs'), '::before');
    return [parseFloat(style.left), innerWidth - parseFloat(style.right)];
  })()`);
  expect(rule).toEqual([start, end]);
  expect((await button('Back').boundingBox())!.x).toBe(start);
  for (const part of [button('More'), page.locator('.more-pages')]) {
    const { x, width } = (await part.boundingBox())!;
    expect(x).toBeGreaterThanOrEqual(start);
    expect(x + width).toBeCloseTo(end, 0);
  }
  for (const part of await page.locator('.tabs > a, .tabs > .back, .more > button').all()) {
    expect((await part.boundingBox())!.width).toBeGreaterThanOrEqual(44);
  }
});

it('uses the camera column for the tabs, including after turning without a resize', async () => {
  const session = await page.context().newCDPSession(page);
  await page.goto('/places');
  const tabs = page.locator('.tabs > a, .tabs > .back, .more > button');
  for (const [width, height, left, right, start, end] of [
    [466, 678, 0, 84, 170, 644],
    [678, 466, 84, 0, 72, 432],
    [678, 466, 0, 84, 8, 394],
    [951, 669, 0, 84, 106, 635],
  ] as const) {
    await page.setViewportSize({ width, height });
    await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { left, right, bottom: 34 } });
    await expect.poll(async () => (await page.locator('.tabs').boundingBox())?.x).toBe(left ? 14 : width - right);
    const open = width === 951;
    await expect.poll(() => tabs.allTextContents()).toEqual(['Back', 'Find', 'Places', 'Scan', 'Add', 'Move', ...(open ? ['Count'] : []), 'More']);
    const boxes = await tabs.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()));
    let previous = start;
    for (const box of boxes) {
      expect(box.left + box.width / 2).toBe(left ? 49 : width - 49);
      expect(box.left).toBeGreaterThanOrEqual(left ? 0 : width - right + 6);
      expect(box.right).toBeLessThanOrEqual(left ? left - 6 : width);
      expect(box.top).toBeGreaterThanOrEqual(previous);
      expect(box.bottom).toBeLessThanOrEqual(end);
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeCloseTo(boxes[0].height, 1);
      previous = box.bottom;
    }
    const main = (await page.locator('main').boundingBox())!;
    expect([main.x, main.width]).toEqual([left, width - left - right]);
    const pill = await tab('Places').evaluate((link) => {
      const style = link.ownerDocument.defaultView!.getComputedStyle(link, '::before');
      return [style.top, style.bottom];
    });
    expect(pill).toEqual(height === 466 ? ['3px', '3px'] : ['4px', '4px']);
    await button('More').tap();
    const menu = (await page.locator('.more-pages').boundingBox())!;
    expect(await page.locator('.more-pages a[href="/count"]').count()).toBe(open ? 0 : 1);
    expect(menu.x).toBeGreaterThan(left);
    expect(menu.x + menu.width).toBeLessThan(width - right);
    await page.keyboard.press('Escape');
  }
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 82, bottom: 34 } });
  await page.setViewportSize({ width: 669, height: 869 });
  await expect.poll(async () => (await page.locator('.tabs').boundingBox())?.width).toBe(669);
  expect(await tab('Count').count()).toBe(0);
});

it('keeps the tabs clear of the camera on the closed phone on its side at every page zoom', async () => {
  const session = await page.context().newCDPSession(page);
  await page.goto('/places');
  const tabs = page.locator('.tabs > a, .tabs > .back, .more > button');
  for (const zoom of [0.8, 0.85, 0.9, 0.95]) {
    const width = Math.round(678 / zoom);
    const height = Math.round(466 / zoom);
    const island = 147 / zoom;
    for (const side of ['left', 'right'] as const) {
      await page.setViewportSize({ width, height });
      await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { left: 0, right: 0, [side]: 84, bottom: 34 } });
      await expect.poll(async () => (await page.locator('.tabs').boundingBox())?.x).toBe(side === 'left' ? 14 : width - 84);
      const boxes = await tabs.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()));
      expect(boxes).toHaveLength(7);
      expect(boxes[0].top).toBeGreaterThanOrEqual(side === 'left' ? island : 8);
      expect(boxes[6].bottom).toBeLessThanOrEqual(height - (side === 'left' ? 8 : island));
      for (const box of boxes) expect(box.height).toBeGreaterThanOrEqual(44);
      expect(await page.locator('.tabs').evaluate((bar) => bar.scrollHeight - bar.clientHeight)).toBe(0);
    }
  }
});

it.each([
  [951, 669, 'left', 106, 627], [951, 669, 'right', 106, 627], [951, 587, 'right', 106, 545],
  [678, 466, 'left', 72, 432], [678, 466, 'right', 8, 394], [466, 678, 'right', 170, 636],
] as const)('leaves the tabs where they were at %i by %i with the camera %s', async (width, height, side, top, bottom) => {
  const session = await page.context().newCDPSession(page);
  await page.setViewportSize({ width, height });
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { [side]: 84, bottom: 34 } });
  await page.goto('/places');
  await expect.poll(async () => (await page.locator('.tabs').boundingBox())?.x).toBe(side === 'left' ? 14 : width - 84);
  expect((await button('Back').boundingBox())!.y).toBeCloseTo(top, 0);
  const last = (await button('More').boundingBox())!;
  expect(last.y + last.height).toBeCloseTo(bottom, 0);
});

it('keeps the bar fixed while scrolling through History across a fold and a turn', async () => {
  const session = await page.context().newCDPSession(page);
  for (let i = 0; i < 24; i++) await app.running.add({ name: `Cable ${i}` });
  await page.goto('/');
  await button('More').tap();
  await tab('History').tap();
  await page.locator('.history li').first().waitFor();
  for (const [width, height, top, right] of [
    [951, 669, 0, 84], [669, 869, 82, 0], [951, 587, 0, 84], [466, 678, 0, 84],
  ] as const) {
    await page.setViewportSize({ width, height });
    await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top, right, bottom: 34 } });
    const tabs = page.locator('.tabs');
    await expect.poll(async () => (await tabs.boundingBox())?.width).toBe(right ? 70 : width);
    const before = (await tabs.boundingBox())!;
    await page.evaluate(`scrollTo(0, document.documentElement.scrollHeight)`);
    await expect.poll(() => page.evaluate<number>('scrollY')).toBeGreaterThan(0);
    const after = (await tabs.boundingBox())!;
    expect(after).toEqual(before);
    expect(after.y + after.height).toBeCloseTo(right ? height - 42 : height, 0);
  }
});

it('only shortens the camera column for an actual keyboard, not a transient viewport during folding', async () => {
  const session = await page.context().newCDPSession(page);
  await page.setViewportSize({ width: 466, height: 678 });
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { right: 84, bottom: 34 } });
  await page.goto('/new?as=asset');
  const tabs = page.locator('.tabs');
  const height = () => tabs.evaluate((bar) => bar.clientHeight);
  const shrink = (visible: number) => page.evaluate(`Object.defineProperty(visualViewport, 'height', { value: ${visible}, configurable: true });
    visualViewport.dispatchEvent(new Event('resize'))`);
  await expect.poll(height).toBe(466);
  await shrink(-33554432);
  expect(await height()).toBe(466);
  const main = page.locator('main');
  await main.evaluate((el) => { el.scrollTop = 250; });
  expect(await main.evaluate((el) => el.scrollTop)).toBe(250);
  expect(await page.evaluate('scrollY')).toBe(0);
  expect((await tabs.boundingBox())!.y).toBe(170);
  await shrink(120);
  expect(await height()).toBe(466);
  await page.locator('input[name=name]').focus();
  await shrink(335);
  expect(await main.evaluate((el) => el.clientHeight)).toBe(678);
  await expect.poll(height).toBe(132);
  await tabs.evaluate((bar) => { bar.scrollTop = bar.scrollHeight; });
  await button('More').tap();
  await page.locator('.more-pages').waitFor();
  await shrink(678);
  await expect.poll(height).toBe(466);
  expect(await main.evaluate((el) => el.clientHeight)).toBeGreaterThan(678);
});

it('restores cover once after a turn loses the status band, keeping the dialog and its field', async () => {
  await page.clock.install();
  await page.setViewportSize({ width: 951, height: 587 });
  await page.goto('/picks');
  await button('New list').click();
  const name = page.getByRole('dialog').getByRole('textbox').first();
  await name.fill('Workshop');
  const original = await page.locator('meta[name=viewport]').getAttribute('content');
  await page.evaluate(`window.changes = [];
    const tag = document.querySelector('meta[name=viewport]');
    new MutationObserver(() => changes.push(tag.content)).observe(tag, { attributes: true });`);
  const turn = async (height: number, width = 951, scale = 1) => {
    await page.evaluate(`Object.defineProperties(window, {
      outerHeight: { value: ${height}, configurable: true },
      outerWidth: { value: ${width}, configurable: true }
    });
    Object.defineProperty(visualViewport, 'scale', { value: ${scale}, configurable: true });
    dispatchEvent(new Event('orientationchange'));
    dispatchEvent(new Event('resize'))`);
    await page.clock.runFor(800);
  };
  await turn(587);
  await turn(651);
  await turn(669, 951, 1.25);
  await turn(669, 1024);
  await turn(951, 669);
  expect(await page.evaluate('changes')).toEqual([]);
  await turn(669);
  await turn(669);
  expect(await page.evaluate('changes')).toEqual(['width=900, initial-scale=1.01', original]);
  expect(await name.inputValue()).toBe('Workshop');
  expect(await name.evaluate((input) => input.ownerDocument.activeElement === input)).toBe(true);
});

it('keeps ordinary landscape navigation with two phone insets, or on a tablet', async () => {
  const session = await page.context().newCDPSession(page);
  for (const [width, height, left, right] of [[844, 390, 59, 59], [1024, 768, 0, 84]] as const) {
    await page.setViewportSize({ width, height });
    await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { left, right, bottom: 21 } });
    await page.goto('/places');
    const bar = (await page.locator('.tabs').boundingBox())!;
    expect([bar.x, bar.width]).toEqual([0, 72 + left]);
    expect((await button('Back').boundingBox())!.x).toBe(left);
  }
});

it('leaves the camera column clear in dialogs, offline and at sign-in', async () => {
  const session = await page.context().newCDPSession(page);
  await page.setViewportSize({ width: 466, height: 678 });
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { right: 84, bottom: 34 } });
  await page.goto('/picks');
  await button('New list').tap();
  const dialog = (await page.getByRole('dialog').boundingBox())!;
  expect(dialog.x + dialog.width).toBeLessThan(382);
  await page.keyboard.press('Escape');
  await page.context().setOffline(true);
  const notice = (await page.locator('.connection-note').boundingBox())!;
  expect(notice.x + notice.width).toBe(382);
  expect((await button('More').boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.goto('about:blank');
  await page.context().setOffline(false);
  await app.running.db.run('DELETE FROM sessions');
  await page.goto('/');
  const login = (await button('Login with Main').boundingBox())!;
  expect(login.x + login.width).toBeLessThan(382);
});

it('keeps the side tabs when one resize misses the camera inset', async () => {
  const session = await page.context().newCDPSession(page);
  await page.setViewportSize({ width: 466, height: 678 });
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { right: 84, bottom: 34 } });
  await page.goto('/');
  const tabs = page.locator('.tabs');
  await expect.poll(async () => (await tabs.boundingBox())?.x).toBe(382);
  await missRailInsetOnce(page);
  expect((await tabs.boundingBox())?.x).toBe(382);
});

it('ignores a stale top safe area only while a phone is on its side', async () => {
  const bin = await app.running.add({ name: 'Blue box', type: 'bin' });
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 82 } });
  await page.setViewportSize({ width: 867, height: 669 });
  await page.goto(`/${bin.code}`);
  await page.getByRole('heading', { name: 'Blue box' }).waitFor();
  const padding = (selector: string) => expect.poll(() =>
    page.locator(selector).evaluate((el) => el.ownerDocument.defaultView!.getComputedStyle(el).paddingTop));
  await padding('main').toBe('16px');
  await page.setViewportSize({ width: 951, height: 669 });
  await padding('.pane').toBe('16px');
  await padding('.tabs').toBe('0px');
  await padding('main').toBe('16px');
  await page.setViewportSize({ width: 669, height: 869 });
  await padding('main').toBe('82px');
  await page.setViewportSize(phone);
  await padding('main').toBe('82px');
  await page.setViewportSize({ width: 1133, height: 744 });
  await padding('.desk').toBe('82px');

  await app.running.db.run('DELETE FROM sessions');
  await page.goto('/');
  await button('Login with Main').waitFor();
  await padding('body').toBe('82px');
  await page.setViewportSize({ width: 867, height: 669 });
  await padding('body').toBe('16px');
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
    expect(await page.locator('.more-pages').evaluate((menu) => [menu.scrollWidth - menu.clientWidth, menu.scrollHeight - menu.clientHeight])).toEqual([0, 0]);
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
