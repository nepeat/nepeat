import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { prepareZXingModule } from 'zxing-wasm/writer';
import { hostile } from '../bench/hostile.js';
import { CLEAR, render, type Label, type Placed, type Pose } from '../bench/scene.js';
import type { Thing } from '../src/shared/types.js';
import { launchChromium } from './browser-app.js';
import { toBmp, writeFeed } from './camera-feed.js';
import { fakeCamera, openScanner, serveScanApp, visitScanner } from './scan-browser-fixture.js';
import { typeLikeScanner } from './scanner.js';
import { shown } from './helpers.js';

const WIDTH = 720;
const HEIGHT = 1280;
const CLOSED_PHONE = { width: 382, height: 580 };

const directory = mkdtempSync(join(tmpdir(), 'binventory-scan-'));
const site = inject('site');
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

/** The camera is off, and what moved is on the screen without scrolling. */
async function expectMoved() {
  const result = page.getByRole('status').filter({ hasText: 'is now here:' });
  await result.waitFor();
  await expect.poll(camerasLive).toBe(0);
  await page.getByRole('button', { name: 'Open camera' }).waitFor();
  const [{ y, height }, tabs] = [(await result.boundingBox())!, (await page.getByRole('navigation', { name: 'Main' }).boundingBox())!];
  expect([y >= 0, y + height <= tabs.y]).toEqual([true, true]);
}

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
    await page.getByRole('link', { name: 'Scan', exact: true }).click();
    await page.getByRole('button', { name: 'Open camera' }).waitFor();
    await expectOff();
    expect(await camerasAsked()).toBe(3);
  });
});

describe('scanning with the camera', () => {
  it('takes only the UniFi MAC to Add, and keeps the whole QR in a pairing field on request', async () => {
    const text = '245A4C00AB01-aBcD12';
    await open('/scan', [{ placed: [place({ format: 'QRCode', text })], seconds: 1 }]);
    await tapCamera();
    await page.getByText('Add it as an item').click();
    const field = (label: string) => page.getByLabel(label, { exact: true });
    expect(await field('Serial number').inputValue()).toBe('245A4C00AB01');
    expect(await field('Vendor').inputValue()).toBe('Ubiquiti');
    expect(await field('Model').inputValue()).toBe('');
    expect(page.url()).not.toContain('aBcD12');
    await field('Add attribute').selectOption({ label: 'Matter code' });
    await page.getByRole('button', { name: 'Scan QR' }).click();
    expect(await field('UniFi setup code').inputValue()).toBe(text);
  });

  it('recognizes a Hue label from any pairing field and offers only missing unit and product details', async () => {
    const text = 'HUE:Z:83FED3407A939723A5C639B26916D505C3B5 M:000D6F0000000001 D:001 A:A101';
    const feed = join(directory, 'hue.y4m');
    writeFeed(feed, [{ picture: await draw([place({ format: 'QRCode', text })]), seconds: 1 }]);
    browser = await launchWithFeed(feed);
    page = await browser.newPage({ baseURL: app.address, viewport: CLOSED_PHONE });
    await page.goto('/new?as=asset');
    await page.locator('input[name=name]').fill('Reading light');
    await page.getByLabel('Add attribute').selectOption({ label: 'Matter code' });
    await page.getByRole('button', { name: 'Scan QR' }).click();
    const field = page.getByLabel('Zigbee install code', { exact: true });
    expect(await field.inputValue()).toBe(text);
    await page.getByRole('button', { name: 'Add EUI64 as another number' }).click();
    await page.getByRole('button', { name: 'Use model A101' }).click();
    expect(await page.getByRole('button', { name: /Add EUI64|Use model/ }).count()).toBe(0);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('img', { name: 'Pairing QR code' }).waitFor();
    const lamp = await app.running.newest();
    expect(lamp.identifiers).toEqual(['000D6F0000000001']);
    expect(lamp.product?.model).toBe('A101');
    expect((await app.running.detail(lamp.id)).attributes).toMatchObject([{ name: 'Zigbee install code', value: text }]);
  });

  it('keeps what is filled in when the camera sees another kind of code, or none for pairing', async () => {
    const zigbee = 'HUE:Z:83FED3407A939723A5C639B26916D505C3B5 M:000D6F0000000001 D:001 A:A101';
    for (const [text, answer] of [[zigbee, 'Zigbee install code is already filled in.'], ['https://example.com/manual', 'That is not a pairing code.']] as const) {
      const feed = join(directory, 'other.y4m');
      writeFeed(feed, [{ picture: await draw([place({ format: 'QRCode', text })]), seconds: 1 }]);
      browser = await launchWithFeed(feed);
      page = await browser.newPage({ baseURL: app.address, viewport: CLOSED_PHONE });
      await page.goto('/new?as=asset');
      const field = (name: string) => page.getByLabel(name, { exact: true });
      const values = { 'Zigbee install code': '83FED3407A939723A5C639B26916D505C3B5', 'Matter code': '3497-011-2332' };
      for (const [name, value] of Object.entries(values)) {
        await field('Add attribute').selectOption({ label: name });
        await field(name).fill(value);
      }
      await page.locator('.pairing-field', { hasText: 'Matter code' }).getByRole('button', { name: 'Scan QR' }).click();
      await page.getByRole('status').filter({ hasText: answer }).waitFor();
      for (const [name, value] of Object.entries(values)) expect(await field(name).inputValue()).toBe(value);
      await page.close();
      await browser.close();
    }
  });

  it('shows a hint while the worker tries a failed QR, then clears it on a read', async () => {
    const feed = join(directory, 'damaged.y4m');
    const { picture } = await hostile('QRCode', 'wrinkled', 10);
    const clear = await render({ width: picture.width, height: picture.height, seed: 11, placed: [qr(app.shelf.code)], conditions: CLEAR });
    writeFeed(feed, [{ picture, seconds: 4 }, { picture: clear, seconds: 4 }]);
    browser = await launchWithFeed(feed);
    page = (await openScanner(browser, app.address, `/stow/${app.bin.code}`)).page;
    await tapCamera();
    const hint = page.getByText('Hold still', { exact: true });
    await hint.waitFor({ timeout: 12_000 });
    await page.locator('.outlines .picked').first().waitFor({ timeout: 12_000 });
    expect(await hint.isVisible()).toBe(false);
  });

  it('reads the next label while the part for damaged ones is still on its way', async () => {
    const feed = join(directory, 'waiting.y4m');
    const { picture } = await hostile('QRCode', 'wrinkled', 10);
    const clear = await render({ width: picture.width, height: picture.height, seed: 11, placed: [qr(app.shelf.code)], conditions: CLEAR });
    writeFeed(feed, [{ picture, seconds: 4 }, { picture: clear, seconds: 4 }]);
    browser = await launchWithFeed(feed);
    page = (await openScanner(browser, app.address, `/stow/${app.bin.code}`)).page;
    const asked = Promise.withResolvers<void>();
    await page.route(/recover/, () => asked.resolve());
    await tapCamera();
    await asked.promise;
    await page.locator('.outlines .picked').first().waitFor({ timeout: 12_000 });
  });

  it('keeps scanning if the light fails and lets the next tap try again', async () => {
    await open('/scan', [{ placed: [], seconds: 1 }]);
    await page.evaluate(`
      MediaStreamTrack.prototype.getCapabilities = () => ({ torch: true });
      let first = true;
      MediaStreamTrack.prototype.applyConstraints = async () => {
        if (first) {
          first = false;
          throw new Error('Light unavailable');
        }
      };
    `);
    await tapCamera();
    const light = page.getByRole('button', { name: 'Turn the light on' });
    await light.click();
    await page.getByRole('alert').filter({ hasText: 'Could not turn the light on.' }).waitFor();
    expect(await camerasLive()).toBe(1);
    await light.click();
    await page.getByRole('button', { name: 'Turn the light off' }).waitFor();
    expect(await page.getByText('Could not turn the light on.').count()).toBe(0);
  });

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

  it('shows the current level above the tabs and keeps scanning after reading its curved QR', async () => {
    const response = await app.running.send('POST', '/api/shelves', { name: 'Tool rack', tiers: 1 });
    const [, level] = await response.json() as [Thing, Thing];
    const box = await app.running.add({ type: 'bin', name: 'Clamps', parent: level.id });
    const label = place(
      { format: 'QRCode', text: `HTTPS://GEAR.EXAMPLE.ORG/${level.code.toUpperCase()}` },
      { rotation: -90, tilt: 24, tiltAxis: 90, pixelsPerModule: 6 },
    );
    await open(`/move?from=${box.code}`, [{ placed: [{ ...label, cylinder: { diameterMm: 25, turn: 0 } }], seconds: 1 }]);
    await page.setViewportSize(CLOSED_PHONE);
    await page.getByRole('button', { name: 'Move something else' }).waitFor();
    await tapCamera();
    const notice = page.getByRole('status').filter({ hasText: 'No move needed.' });
    await notice.waitFor();
    expect(await notice.innerText()).toMatch(/Clamps.*is already in.*Level 1/s);
    await expect.poll(async () => {
      const box = (await notice.boundingBox())!;
      const tabs = (await page.getByRole('navigation', { name: 'Main' }).boundingBox())!;
      return box.y >= 0 && box.y + box.height <= tabs.y;
    }).toBe(true);
    expect(await camerasLive()).toBe(1);
    expect(await isPickedInCentre()).toBe(true);
    expect((await app.running.thing(box.code)).parent).toBe(level.id);
  });

  it('closes the camera once the move is saved, shows where it went, and starts the camera again for the next one', async () => {
    const garage = await app.running.add({ type: 'location', name: 'Garage' });
    // Each time the camera is opened it begins with an empty picture, or the next move would take the place of the last.
    await open('/move', [
      { placed: [], seconds: 1 },
      { placed: [qr(app.bin.code)], seconds: 2 },
      { placed: [qr(garage.code)], seconds: 6 },
    ]);
    await page.setViewportSize(CLOSED_PHONE);
    await tapCamera();
    await expectMoved();
    expect((await app.running.thing(app.bin.code)).parent).toBe(garage.id);
    await tapCamera();
    await expect.poll(camerasLive).toBe(1);
    expect([await camerasAsked(), await page.getByText('is now here:').count()]).toEqual([2, 1]);
  });

  it('takes nothing for the next move that the camera saw while the move was being saved', async () => {
    const garage = await app.running.add({ type: 'location', name: 'Garage' });
    const crate = await app.running.add({ type: 'bin', name: 'Crate', parent: app.shelf.id });
    await open('/move', [
      { placed: [qr(app.bin.code)], seconds: 2 },
      { placed: [qr(garage.code)], seconds: 2 },
      { placed: [qr(crate.code)], seconds: 6 },
    ]);
    await page.evaluate('window.seen = 0; navigator.vibrate = () => Boolean(++seen);');
    const release = Promise.withResolvers<void>();
    await page.route('**/api/things/*/move', async (route) => {
      await release.promise;
      await route.continue();
    });
    await tapCamera();
    await expect.poll(() => page.evaluate<number>('seen'), { timeout: 15_000 }).toBe(3);
    release.resolve();
    await expectMoved();
    await page.evaluate('new Promise((done) => setTimeout(done, 300))');
    expect(await page.getByText('Move something else').count()).toBe(0);
    await page.getByText('is now here:').waitFor();
  });

  it('closes the camera of a move that was finished with a tap or by typing', async () => {
    const garage = await app.running.add({ type: 'location', name: 'Garage' });
    await open('/move', [{ placed: [], seconds: 1 }]);
    await page.setViewportSize(CLOSED_PHONE);
    const enter = async (label: string, text: string) => {
      await page.getByRole('textbox', { name: label }).fill(text);
      await page.keyboard.press('Enter');
    };
    const finish = [
      () => enter('Code or name of the new place', garage.code),
      async () => {
        await page.getByRole('textbox', { name: 'Code or name of the new place' }).fill('shelf');
        await page.locator('.matches').getByRole('button', { name: /^Shelf/ }).click();
      },
      () => page.getByRole('button', { name: 'Let it stand on its own' }).click(),
    ];
    for (const [index, parent] of [garage.id, app.shelf.id, null].entries()) {
      await tapCamera();
      await expect.poll(camerasLive).toBe(1);
      await enter('Code or name to move', app.bin.code);
      await page.getByText('Move something else').waitFor();
      expect(await camerasLive()).toBe(1);
      await finish[index]!();
      await expectMoved();
      expect((await app.running.thing(app.bin.code)).parent).toBe(parent);
    }
  });

  it('keeps the camera for a move that is not saved yet, because of a question or a failure', async () => {
    const garage = await app.running.add({ type: 'location', name: 'Garage' });
    await open('/move', [{ placed: [], seconds: 1 }]);
    await tapCamera();
    await expect.poll(camerasLive).toBe(1);
    const field = (name: string) => page.getByRole('textbox', { name });
    const question = page.getByRole('dialog', { name: `${shown(garage)} is stationary.` });
    const answer = async (name: string) => {
      await field('Code or name of the new place').fill(app.shelf.code);
      await page.keyboard.press('Enter');
      await question.getByRole('button', { name, exact: true }).click();
      await question.waitFor({ state: 'detached' });
    };
    await field('Code or name to move').fill(garage.code);
    await page.keyboard.press('Enter');
    await answer('Cancel');
    await expect.poll(camerasLive).toBe(1);

    await page.route('**/api/things/*/move', (route) => route.abort(), { times: 1 });
    await answer('Move');
    await page.getByText('No connection.').waitFor();
    await expect.poll(camerasLive).toBe(1);
    await page.getByText('Move something else').waitFor();

    const asked = await camerasAsked();
    await answer('Move');
    await expectMoved();
    expect([await camerasAsked(), (await app.running.thing(garage.code)).parent]).toEqual([asked, app.shelf.id]);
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
