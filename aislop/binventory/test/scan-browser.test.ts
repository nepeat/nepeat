import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareZXingModule } from 'zxing-wasm/writer';
import { CLEAR, render, type Label, type Placed, type Pose } from '../bench/scene.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { recognizeLogin } from '../src/server/users.js';
import type { Thing } from '../src/shared/types.js';
import { toBmp, writeFeed } from './camera-feed.js';
import { EMAIL, identityOf, MAIN, startApp, type TestApp } from './helpers.js';

/** A phone held upright. The app shows only the middle of this picture. */
const WIDTH = 720;
const HEIGHT = 1280;

const directory = mkdtempSync(join(tmpdir(), 'binventory-scan-'));
const site = join(directory, 'site');
let running: TestApp;
let server: ServerType;
let address: string;
let browser: Browser | undefined;
let page: Page;
let shelf: Thing;
let bin: Thing;

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeAll(async () => {
  const wasm = readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/writer/zxing_writer.wasm'));
  prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(wasm).buffer } });
  await build({ logLevel: 'error', build: { outDir: site } });
});
afterAll(() => rmSync(directory, { recursive: true }));

beforeEach(async () => {
  running = await startApp();
  const app = running.open({ site });
  const login = (await recognizeLogin(running.db, MAIN.key, identityOf(EMAIL)))!;
  const cookie = sessionCookie(await createSession(running.db, login));
  const fetchSignedIn = (request: Request) => {
    const headers = new Headers(request.headers);
    headers.set('cookie', cookie);
    return app.fetch(new Request(request, { headers }));
  };
  server = await new Promise<ServerType>((resolve) => {
    const started = serve({ fetch: fetchSignedIn, hostname: '127.0.0.1', port: 0 }, () => resolve(started));
  });
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  shelf = await running.add({ type: 'location', name: 'Shelf' });
  bin = await running.add({ type: 'bin', name: 'Tote', parent: shelf.code });
});
afterEach(async () => {
  await browser?.close();
  browser = undefined;
  await new Promise((resolve) => server.close(resolve));
  await running.close();
});

const place = (label: Label, pose: Partial<Pose> = {}): Placed => ({
  label,
  pose: { x: 0, y: 0, rotation: 0, tilt: 0, tiltAxis: 0, pixelsPerModule: 5, ...pose },
});
const qr = (code: string, pose: Partial<Pose> = {}) =>
  place({ format: 'QRCode', text: `https://bins.example.com/${code}` }, pose);
const draw = (placed: Placed[]) => render({ width: WIDTH, height: HEIGHT, seed: 11, placed, conditions: CLEAR });

async function visit(path: string) {
  await page.goto(address + path);
  await page.getByRole('button', { name: 'Open camera' }).waitFor();
}

const WATCH_CAMERA = `
  const tracks = [];
  const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  window.camera = { asked: 0, live: () => tracks.filter((track) => track.readyState === 'live').length };
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    camera.asked++;
    const stream = await getUserMedia(constraints);
    tracks.push(...stream.getTracks());
    return stream;
  };`;
const SCAN_WHEN_PANEL_APPEARS = `
  new MutationObserver((_, observer) => {
    if (location.pathname !== '/scan' || !document.querySelector('.camera-open')) return;
    observer.disconnect();
    for (const key of [...'EARLY-1', 'Enter']) {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
  }).observe(document.body, { childList: true, subtree: true });`;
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

/** Opens the app in Chromium. Without scenes there is a camera, but the browser may not use it. */
async function open(path: string, scenes: { placed: Placed[]; seconds: number }[] = []) {
  const feed = join(directory, 'feed.y4m');
  const pictures = await Promise.all(
    scenes.map(async ({ placed, seconds }) => ({ picture: await draw(placed), seconds })),
  );
  if (scenes.length > 0) writeFeed(feed, pictures);
  const args = ['--use-fake-device-for-media-stream'];
  if (scenes.length > 0) args.push('--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${feed}`);
  browser = await chromium.launch({ args }).catch(() => chromium.launch({ args, channel: 'chrome' }));
  const options: BrowserContextOptions = {
    viewport: { width: 390, height: 844 },
    ...(scenes.length === 0 && { permissions: [] }),
  };
  page = await (await browser.newContext(options)).newPage();
  const requests: string[] = [];
  page.on('request', (request) => requests.push(new URL(request.url()).pathname));
  await page.addInitScript({ content: WATCH_CAMERA });
  await visit(path);
  return { decoderRequests: () => requests.filter((each) => /zxing|worker/.test(each)) };
}

const camerasAsked = () => page.evaluate<number>('camera.asked');
const camerasLive = () => page.evaluate<number>('camera.live()');
const tapCamera = () => page.getByRole('button', { name: 'Open camera' }).click();
/** Sends keys with exact times, so that a slow test machine cannot make a scanner look like a person. */
async function scan(text: string, gap = 5) {
  const keyboard = await page.context().newCDPSession(page);
  const startedAt = Date.now() - text.length * gap;
  const sent = [...text].flatMap((character, at) => {
    const enter = { key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 };
    const key = character === '\n' ? enter : { key: character, text: character };
    const timestamp = (startedAt + at * gap) / 1000;
    return [
      keyboard.send('Input.dispatchKeyEvent', { type: 'keyDown', timestamp, ...key }),
      keyboard.send('Input.dispatchKeyEvent', { type: 'keyUp', timestamp, ...key }),
    ];
  });
  await Promise.all(sent);
  await keyboard.detach();
}
const typeByHand = (text: string) => page.keyboard.type(text, { delay: 90 });
const parentOf = async (code: string) => (await running.thing(code)).parent;

describe('the camera stays off until it is asked for', () => {
  it('loads nothing for the camera on any page until the button is tapped', async () => {
    const { decoderRequests } = await open('/scan', [{ placed: [], seconds: 1 }]);
    for (const path of ['/scan', '/move', '/stow', `/stow/${bin.code}`, `/count/${bin.code}`]) {
      await visit(path);
      await page.waitForLoadState('networkidle');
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
    await open('/scan', [{ placed: [qr(bin.code, { rotation: 25, tilt: 40, tiltAxis: 60 })], seconds: 1 }]);
    await tapCamera();
    await page.waitForURL(`${address}/${bin.code}`);
  });

  it('picks the code in the centre, shows which one it is, and ignores codes that are off the screen', async () => {
    const small = { pixelsPerModule: 3 };
    const middle = place({ format: 'Code128', text: 'SN-00417' }, { ...small, rotation: 38, pixelsPerModule: 2.5 });
    const others = [qr(shelf.code, { ...small, x: -250, y: -190 }), qr(shelf.code, { ...small, x: 250, y: 190 })];
    const hidden = [qr('BIN-777', { ...small, y: -520 }), qr('BIN-778', { ...small, y: 520 })];
    await open(`/stow/${bin.code}`, [{ placed: [...others, ...hidden, middle], seconds: 1 }]);
    await tapCamera();
    await page.getByText('SN-00417 is new').waitFor();

    await expect.poll(() => page.locator('.outlines polygon').count()).toBe(3);
    expect(await isPickedInCentre()).toBe(true);
  });

  it('moves a bin with one tap, because the camera stays on between the two scans', async () => {
    const garage = await running.add({ type: 'location', name: 'Garage' });
    await open('/move', [
      { placed: [qr(bin.code)], seconds: 2 },
      { placed: [qr(garage.code)], seconds: 4 },
    ]);
    await tapCamera();
    await expect.poll(() => parentOf(bin.code), { timeout: 10_000 }).toBe(garage.code);
    expect(await camerasAsked()).toBe(1);
  });

  it('keeps the camera on from choosing a bin to filling it', async () => {
    await open('/stow', [
      { placed: [qr(bin.code)], seconds: 2 },
      { placed: [place({ format: 'UPCA', text: '036000291452' }, { pixelsPerModule: 4, rotation: 50 })], seconds: 6 },
    ]);
    await tapCamera();
    await page.waitForURL(`${address}/stow/${bin.code}`);
    await page.getByText('036000291452 is new').waitFor();
    expect(await camerasLive()).toBe(1);
  });

  it('offers a photo when the camera may not be used', async () => {
    await open('/scan');
    await tapCamera();
    await page.getByText('You can type the code, or take a photo of it').waitFor();
    const buffer = toBmp(await draw([qr(bin.code, { rotation: 30 })]));
    await page.locator('input[type=file]').setInputFiles({ name: 'label.bmp', mimeType: 'image/bmp', buffer });
    await page.waitForURL(`${address}/${bin.code}`);
  });
});

describe('scanning with a scanner that types', () => {
  it('needs no selected field and no camera', async () => {
    const { decoderRequests } = await open('/scan');
    await scan(`https://bins.example.com/${bin.code}\n`);
    await page.waitForURL(`${address}/${bin.code}`);
    expect([await camerasAsked(), decoderRequests()]).toEqual([0, []]);
  });

  it('catches a scan from the moment the panel is on the page', async () => {
    await open('/move');
    await page.evaluate(SCAN_WHEN_PANEL_APPEARS);
    await page.getByRole('link', { name: 'Scan' }).click();
    await page.getByText('Nothing matches “EARLY-1”.').waitFor({ timeout: 5000 });
  });

  it('removes the AIM code that DataWedge can put in front', async () => {
    await open('/scan');
    await scan(`]Q3https://bins.example.com/${bin.code}\n`);
    await page.waitForURL(`${address}/${bin.code}`);
  });

  it('keeps a scan out of the field that is selected', async () => {
    const drill = await running.add({ type: 'asset', name: 'Drill', assetTag: 'HOME-0042' });
    await open(`/stow/${bin.code}`);
    const field = page.getByRole('textbox', { name: 'What are you putting in?' });
    await field.click();
    await typeByHand('cable');
    await page.keyboard.press('ArrowLeft');
    await scan('HOME-0042\n');
    await expect.poll(() => parentOf(drill.code)).toBe(bin.code);
    expect(await field.inputValue()).toBe('cable');
    expect(await page.evaluate('document.activeElement.selectionStart')).toBe(4);
    expect((await running.detail(bin.code)).contents.map(({ name }) => name)).toEqual(['Drill']);
  });

  it('takes a scan without a closing Enter, and a slow one with it', async () => {
    const first = await running.add({ type: 'asset', name: 'Drill', assetTag: 'HOME-0042' });
    const second = await running.add({ type: 'asset', name: 'Saw', assetTag: 'HOME-0043' });
    await open(`/stow/${bin.code}`);
    const field = page.getByRole('textbox', { name: 'What are you putting in?' });
    await field.click();
    await scan('HOME-0042');
    await expect.poll(() => parentOf(first.code)).toBe(bin.code);
    await scan('HOME-0043\n', 40);
    await expect.poll(() => parentOf(second.code)).toBe(bin.code);
    expect(await field.inputValue()).toBe('');
  });

  it('leaves typing by hand alone', async () => {
    await open(`/stow/${bin.code}`);
    const field = page.getByRole('textbox', { name: 'What are you putting in?' });
    await field.click();
    await typeByHand('Tape measure\n');
    await page.getByText('Nothing matches “Tape measure”.').waitFor();
    expect(await field.inputValue()).toBe('Tape measure');
    await page.getByRole('button', { name: 'Add “Tape measure” as new' }).click();
    await expect
      .poll(async () => (await running.detail(bin.code)).contents.map(({ name }) => name))
      .toEqual(['Tape measure']);

    await visit('/scan');
    await page.getByRole('textbox', { name: 'Code, name or serial' }).click();
    await typeByHand(`${bin.code}\n`);
    await page.waitForURL(`${address}/${bin.code}`);
  });

  it('does not press the button that has the focus', async () => {
    await open('/scan');
    await page.getByRole('button', { name: 'Open camera' }).focus();
    await scan('NOT KNOWN 1\n');
    await page.getByText('Nothing matches “NOT KNOWN 1”.').waitFor();
    expect(await camerasAsked()).toBe(0);
  });

  it('takes the scan and not the match that has the focus', async () => {
    const other = await running.add({ type: 'bin', name: 'Other tote', parent: shelf.code });
    await open('/move');
    const field = page.getByRole('textbox', { name: 'Code or name to move' });
    await field.click();
    await typeByHand('tote\n');
    await page.getByText('2 things match “tote”.').waitFor();
    await page.keyboard.press('ArrowDown');
    await scan(`${other.code}\n`);
    await page.getByText('Move something else').waitFor();
    expect(await page.locator('.moving .tag').innerText()).toBe(other.code);
    expect(await page.getByRole('textbox', { name: 'Code or name of the new place' }).inputValue()).toBe('');
  });

  it('loses no scan while the page is still busy with the last one', async () => {
    const tools = await Promise.all(
      ['A', 'B', 'C', 'D'].map((name) =>
        running.add({ type: 'asset', name, parent: bin.code, assetTag: `HOME-100${name}` }),
      ),
    );
    await open(`/count/${bin.code}`);
    await page.route('**/api/search*', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      await route.continue();
    });
    for (const { assetTag } of tools) await scan(`${assetTag}\n`);
    await expect.poll(() => page.locator('.sticky').innerText(), { timeout: 10_000 }).toBe('Compare (4 ticked)');
  });

  it('closes the camera, because the scanner is in use', async () => {
    await open(`/stow/${bin.code}`, [{ placed: [], seconds: 1 }]);
    await tapCamera();
    await expect.poll(camerasLive).toBe(1);
    await scan('SN-5512\n');
    await page.getByText('SN-5512 is new').waitFor();
    expect(await camerasLive()).toBe(0);
  });
});
