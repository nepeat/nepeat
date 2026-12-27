import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareZXingModule } from 'zxing-wasm/writer';
import { CLEAR, render, type Label, type Placed, type Pose } from '../bench/scene.js';
import { launchChromium } from './browser-app.js';
import { toBmp, writeFeed } from './camera-feed.js';
import { fakeCamera, openScanner, serveScanApp, visitScanner } from './scan-browser-fixture.js';
import { typeLikeScanner } from './scanner.js';
import { shown } from './helpers.js';

const WIDTH = 720;
const HEIGHT = 1280;

const directory = mkdtempSync(join(tmpdir(), 'binventory-scan-'));
const site = join(directory, 'site');
const emptyFeed = join(directory, 'empty.y4m');
let app: Awaited<ReturnType<typeof serveScanApp>>;
let emptyCamera: Browser;
let browser: Browser | undefined;
let page: Page;

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const launchWithFeed = (feed: string) =>
  launchChromium([fakeCamera, '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${feed}`]);

beforeAll(async () => {
  const wasm = readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/writer/zxing_writer.wasm'));
  prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(wasm).buffer } });
  await build({ logLevel: 'error', build: { outDir: site } });
  writeFeed(emptyFeed, [{ picture: await draw([]), seconds: 1 }]);
  emptyCamera = await launchWithFeed(emptyFeed);
});
afterAll(async () => {
  await emptyCamera?.close();
  rmSync(directory, { recursive: true });
});

beforeEach(async () => {
  app = await serveScanApp(site);
});
afterEach(async () => {
  await page?.close();
  await browser?.close();
  await app?.close();
  browser = undefined;
});

const place = (label: Label, pose: Partial<Pose> = {}): Placed => ({
  label,
  pose: { x: 0, y: 0, rotation: 0, tilt: 0, tiltAxis: 0, pixelsPerModule: 5, ...pose },
});
const qr = (code: string, pose: Partial<Pose> = {}) =>
  place({ format: 'QRCode', text: `https://bins.example.com/${code}` }, pose);
const draw = (placed: Placed[]) => render({ width: WIDTH, height: HEIGHT, seed: 11, placed, conditions: CLEAR });

const setVisibility = (state: 'visible' | 'hidden') =>
  page.evaluate(`
    Object.defineProperty(document, 'visibilityState', { value: '${state}', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));`);
const isPickedInCentre = () =>
  page.evaluate<boolean>(`(() => {
    const video = document.querySelector('video').getBoundingClientRect();
    const picked = document.querySelector('.outlines .picked').getBoundingClientRect();
    const [x, y] = [video.left + video.width / 2, video.top + video.height / 2];
    return x > picked.left && x < picked.right && y > picked.top && y < picked.bottom;
  })()`);

async function open(path: string, scenes: { placed: Placed[]; seconds: number }[] = []) {
  const isEmpty = scenes.length === 1 && scenes[0]!.placed.length === 0;
  if (!isEmpty) {
    if (scenes.length > 0) {
      const feed = join(directory, 'feed.y4m');
      const pictures = await Promise.all(
        scenes.map(async ({ placed, seconds }) => ({ picture: await draw(placed), seconds })),
      );
      writeFeed(feed, pictures);
      browser = await launchWithFeed(feed);
    } else {
      browser = await launchChromium([fakeCamera]);
    }
  }
  const opened = await openScanner(browser ?? emptyCamera, app.address, path);
  page = opened.page;
  return opened.decoderRequests;
}

const camerasAsked = () => page.evaluate<number>('camera.asked');
const camerasLive = () => page.evaluate<number>('camera.live()');
const tapCamera = () => page.getByRole('button', { name: 'Open camera' }).click();

describe('the camera stays off until it is asked for', () => {
  it('loads nothing for the camera on any page until the button is tapped', async () => {
    const decoderRequests = await open('/scan', [{ placed: [], seconds: 1 }]);
    for (const path of ['/scan', '/move', '/stow', `/stow/${app.bin.code}`, `/count/${app.bin.code}`]) {
      await visitScanner(page, path);
      expect([path, await camerasAsked(), decoderRequests()]).toEqual([path, 0, []]);
    }
    await tapCamera();
    await expect.poll(camerasLive).toBe(1);
    await expect.poll(() => decoderRequests().some((each) => each.endsWith('.wasm'))).toBe(true);
    expect(await camerasAsked()).toBe(1);
  });

  it('stops the camera when it is closed, when the page is hidden and when the page is left', async () => {
    await open('/scan', [{ placed: [], seconds: 1 }]);
    const start = async () => {
      await tapCamera();
      await expect.poll(camerasLive).toBe(1);
    };
    const expectOff = async () => {
      await expect.poll(camerasLive).toBe(0);
      expect(await page.locator('video').count()).toBe(0);
    };
    await start();
    await page.getByRole('button', { name: 'Close the camera' }).click();
    await expectOff();

    await start();
    await setVisibility('hidden');
    await expectOff();
    await setVisibility('visible');
    await expectOff();

    await start();
    await page.getByRole('link', { name: 'Places' }).click();
    await expectOff();
    await page.getByRole('link', { name: 'Scan' }).click();
    await page.getByRole('button', { name: 'Open camera' }).waitFor();
    await expectOff();
    expect(await camerasAsked()).toBe(3);
  });
});

describe('scanning with the camera', () => {
  it('reads a tilted label and opens what it belongs to', async () => {
    await open('/scan', [{ placed: [qr(app.bin.code, { rotation: 25, tilt: 40, tiltAxis: 60 })], seconds: 1 }]);
    await tapCamera();
    await page.waitForURL(`${app.address}/${app.bin.code}`);
  });

  it('picks the code in the centre, shows which one it is, and ignores codes that are off the screen', async () => {
    const small = { pixelsPerModule: 3 };
    const middle = place({ format: 'Code128', text: 'SN-00417' }, { ...small, rotation: 38, pixelsPerModule: 2.5 });
    const others = [qr(app.shelf.code, { ...small, x: -250, y: -190 }), qr(app.shelf.code, { ...small, x: 250, y: 190 })];
    const hidden = [qr('BIN-777', { ...small, y: -520 }), qr('BIN-778', { ...small, y: 520 })];
    await open(`/stow/${app.bin.code}`, [{ placed: [...others, ...hidden, middle], seconds: 1 }]);
    await tapCamera();
    await page.getByText('SN-00417 is new').waitFor();

    await expect.poll(() => page.locator('.outlines polygon').count()).toBe(3);
    expect(await isPickedInCentre()).toBe(true);
  });

  it('moves a bin with one tap, because the camera stays on between the two scans', async () => {
    const garage = await app.running.add({ type: 'location', name: 'Garage' });
    await open('/move', [
      { placed: [qr(app.bin.code)], seconds: 2 },
      { placed: [qr(garage.code)], seconds: 4 },
    ]);
    await tapCamera();
    await expect.poll(async () => (await app.running.thing(app.bin.code)).parent, { timeout: 10_000 }).toBe(garage.id);
    expect(await camerasAsked()).toBe(1);
  });

  it('keeps the camera on from choosing a bin to filling it', async () => {
    await open('/stow', [
      { placed: [qr(app.bin.code)], seconds: 2 },
      { placed: [place({ format: 'UPCA', text: '036000291452' }, { pixelsPerModule: 4, rotation: 50 })], seconds: 6 },
    ]);
    await tapCamera();
    await page.waitForURL(`${app.address}/stow/${app.bin.code}`);
    await page.getByText('036000291452 is new').waitFor();
    expect(await camerasLive()).toBe(1);
  });

  it('pauses while something new is added on the page for stowing, and then goes on with the same session', async () => {
    const drill = await app.running.add({ type: 'asset', name: 'Drill', assetTag: 'HOME-0042' });
    await open(`/stow/${app.bin.code}`, [{ placed: [], seconds: 1 }]);
    await typeLikeScanner(page, 'HOME-0042\n');
    await page.getByText('Stowed just now (1)').waitFor();
    await page.getByRole('textbox', { name: 'What are you putting in?' }).fill('left behind');
    await tapCamera();
    await expect.poll(camerasLive).toBe(1);

    const add = page.getByRole('button', { name: 'New item' });
    const dialog = page.getByRole('dialog', { name: 'New item' });
    await page.getByText('Consumables').click();
    await add.click();
    await expect.poll(camerasLive).toBe(0);
    await dialog.getByText('Tote').waitFor();
    expect(await dialog.getByRole('button', { name: 'Change' }).count()).toBe(0);
    expect(await dialog.getByRole('radio', { name: 'Consumable' }).isChecked()).toBe(true);
    await setVisibility('hidden');
    await setVisibility('visible');
    await dialog.getByRole('textbox', { name: 'Description' }).focus();
    await typeLikeScanner(page, 'SN-5512');
    expect(await dialog.getByRole('textbox', { name: 'Description' }).inputValue()).toBe('SN-5512');
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Zip ties');
    await dialog.getByRole('checkbox', { name: 'Print its label' }).check();
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();

    await page.getByText('Stowed just now (2)').waitFor();
    await dialog.waitFor({ state: 'detached' });
    await page.getByText(`The label of ${shown(await app.running.newest())} waits until a computer`).waitFor();
    await expect.poll(camerasLive).toBe(1);
    expect(await page.getByRole('textbox', { name: 'What are you putting in?' }).inputValue()).toBe('left behind');
    expect(await page.getByText('SN-5512 is new').count()).toBe(0);
    expect(new URL(page.url()).pathname).toBe(`/stow/${app.bin.code}`);
    const { contents } = await app.running.detail(app.bin.code);
    expect(contents.map(({ name, type }) => [name, type])).toEqual([['Drill', 'asset'], ['Zip ties', 'consumable']]);

    await add.click();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(camerasLive).toBe(1);
    expect(await page.getByText('Stowed just now (2)').count()).toBe(1);
    expect((await app.running.thing(drill.code)).parent).toBe(app.bin.id);
  });

  it('adds something new before a bin is chosen, and still asks for the bin', async () => {
    await open('/stow', [{ placed: [], seconds: 1 }]);
    await page.getByRole('button', { name: 'New item' }).click();
    const dialog = page.getByRole('dialog', { name: 'New item' });
    await dialog.getByText('No place chosen.').waitFor();
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Lamp');
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByText('Added just now (1)').waitFor();
    expect((await app.running.newest()).parent).toBe(null);
    await page.getByRole('button', { name: /Tote/ }).click();
    await page.waitForURL(`${app.address}/stow/${app.bin.code}`);
  });

  it('keeps the session and what is being added when the app asks for a reload', async () => {
    await app.running.add({ type: 'asset', name: 'Drill', assetTag: 'HOME-0042' });
    await open(`/stow/${app.bin.code}`, [{ placed: [], seconds: 1 }]);
    await typeLikeScanner(page, 'HOME-0042\n');
    await page.getByText('Stowed just now (1)').waitFor();
    await page.getByRole('button', { name: 'New item' }).click();
    const name = page.getByRole('dialog', { name: 'New item' }).getByRole('textbox', { name: 'Name', exact: true });
    await name.fill('Half finished');
    await page.evaluate("dispatchEvent(new Event('binventory:reloading'))");
    await page.reload();
    await expect.poll(() => name.inputValue()).toBe('Half finished');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByText('Stowed just now (1)').waitFor();
    await page.locator('.rows').getByText('Drill').waitFor();
  });

  it('offers a photo when the camera may not be used', async () => {
    await open('/scan');
    await tapCamera();
    await page.getByText('You can type the code, or take a photo of it').waitFor();
    const buffer = toBmp(await draw([qr(app.bin.code, { rotation: 30 })]));
    await page.locator('input[type=file]').setInputFiles({ name: 'label.bmp', mimeType: 'image/bmp', buffer });
    await page.waitForURL(`${app.address}/${app.bin.code}`);
  });

  it('closes the camera, because the scanner is in use', async () => {
    await open(`/stow/${app.bin.code}`, [{ placed: [], seconds: 1 }]);
    await tapCamera();
    await expect.poll(camerasLive).toBe(1);
    await typeLikeScanner(page, 'SN-5512\n');
    await page.getByText('SN-5512 is new').waitFor();
    expect(await camerasLive()).toBe(0);
  });
});
