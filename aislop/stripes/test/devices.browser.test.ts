/** The built app in Chromium with fake devices behind WebHID, WebUSB and Web Serial: each is asked for and opened once. */
import { launchChromium } from '@aislop/frontend/shots/browser';
import type { Browser, Page } from 'playwright-core';
import { build as bundle, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { serve, SITE } from '../dev/site.js';

const out = inject('site');
let browser: Browser;
let page: Page;
let fakes: string;
let errors: string[];

const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
const go = (hash: string) => page.evaluate(to => { location.hash = to; }, hash);
const counts = () => page.evaluate(() => window.fake.counts);
const fault = () => page.locator('.fault').count();
const PAGES = ['scanner', 'settings', 'settings/profiles', 'settings/compare', 'imager/camera', 'imager/box', 'codes', 'codes/sheet', 'codes/pairing',
  'extras/tunes', 'extras/lights', 'extras/dex', 'extras/race', 'extras/count', 'extras/reader', 'probe'];

beforeAll(async () => {
  const built = await bundle({
    configFile: false, logLevel: 'error',
    build: { write: false, minify: false, lib: { entry: 'test/fake-devices.ts', formats: ['iife'], name: 'fakes' } },
  }) as Rolldown.RolldownOutput[];
  fakes = built[0]!.output[0].code;
  browser = await launchChromium();
}, 60_000);

afterAll(async () => {
  await browser?.close();
});

beforeEach(async () => {
  errors = [];
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(10_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(fakes);
  await serve(page, () => out);
  await page.goto(SITE);
});

afterEach(async () => {
  await page.close();
  expect(errors).toEqual([]);
});

async function walk() {
  for (const at of PAGES) {
    await go(at);
    await page.locator(`a[href="#${at}"][aria-current="page"]`).first().waitFor();
  }
}

async function takePicture() {
  await button('Take picture').hover();
  await page.mouse.down();
  await page.getByRole('img', { name: 'View finder' }).waitFor();
  await page.mouse.up();
  await page.getByRole('img', { name: /^Picture from/ }).first().waitFor();
}

describe('devices', { timeout: 60_000 }, () => {
  it('opens HID and pictures once for all pages, and again by itself after unplugging and after a reload', async () => {
    await page.evaluate(() => window.fake.camera());
    await button('Connect').first().click();
    await button('Disconnect').waitFor();

    await go('imager/camera');
    await page.getByText('Chrome asks once more').waitFor();
    await button('Photo').click();
    await page.getByText('The picture interface is closed').waitFor();
    await button('Open picture interface').click();
    await button('Picture interface open').waitFor();
    expect(await page.getByText('Chrome asks once more').count()).toBe(0);
    await takePicture();

    await go('scanner');
    await button('Beep').click();
    await page.getByText('Accepted').waitFor();
    await go('settings');
    await page.getByRole('button', { name: 'Save as profile', disabled: false }).waitFor();
    await go('extras/lights');
    await button('Green').click();
    await go('probe');
    await button('In the cradle').click();
    await page.getByText('4 of 4: 533, 534, 535, 20004').waitFor();
    await button('Try a picture').click();
    await page.getByRole('img', { name: 'Picture from the scanner' }).waitFor();
    await walk();
    expect(await counts()).toEqual({
      asked: { hid: 1, usb: 1, serial: 0 }, opened: { hid: 1, usb: 1, claim: 1, serial: 0 }, filters: [{ vendorId: 0x05e0, productId: 0x1900 }],
    });

    for (const [round, usbFirst] of [false, true].entries()) {
      await page.evaluate(() => window.fake.unplug());
      await button('Connect').first().waitFor();
      await page.evaluate(first => window.fake.plug(first), usbFirst);
      await button('Disconnect').waitFor();
      await go('imager/camera');
      await button('Picture interface open').waitFor();
      await takePicture();
      await page.waitForTimeout(400);
      expect(await fault()).toBe(0);
      expect(await counts()).toMatchObject({ asked: { hid: 1, usb: 1 }, opened: { hid: round + 2, usb: round + 2, claim: round + 2 } });
    }

    await page.reload();
    await button('Picture interface open').waitFor();
    await walk();
    expect(await counts()).toMatchObject({ asked: { hid: 0, usb: 0 }, opened: { hid: 1, usb: 1, claim: 1 } });
  });

  it('uses one serial port for all pages, and takes it back after unplugging and after a reload', async () => {
    await page.evaluate(() => window.fake.serialMode());
    await go('probe');
    await button('Look for a serial port').click();
    await page.getByText('Serial port 05e0:1701').waitFor();
    await button('Serial').click();
    await button('Disconnect').waitFor();
    await button('Look for a serial port').click();
    await walk();
    await go('imager/camera');
    expect(await button('Open picture interface').isDisabled()).toBe(true);
    expect(await counts()).toMatchObject({ asked: { hid: 0, usb: 0, serial: 1 }, opened: { hid: 0, usb: 0, serial: 1 } });

    await page.evaluate(() => window.fake.unplug());
    await button('Connect').first().waitFor();
    await page.evaluate(() => window.fake.plug(false));
    await button('Disconnect').waitFor();
    expect(await counts()).toMatchObject({ asked: { serial: 1 }, opened: { serial: 2 } });

    // The fake starts in the other mode, so the serial one is set before the app runs.
    await page.addInitScript(() => window.fake.serialMode());
    await page.reload();
    await button('Disconnect').waitFor();
    expect(await counts()).toMatchObject({ asked: { serial: 0 }, opened: { serial: 1 } });

    await button('Disconnect').click();
    await button('Serial').click();
    await button('Disconnect').waitFor();
    expect(await counts()).toMatchObject({ asked: { serial: 1 }, opened: { serial: 2 } });
  });
});
