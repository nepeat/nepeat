/** The built app in Chromium against the simulated scanner. The steps share one page and build on each other. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launchChromium } from '@aislop/frontend/shots/browser';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bench, serve, SITE } from '../dev/site.js';
import { TUNES } from '../src/extras/beeper.js';
import { SOUNDS } from '../src/sim/beeps.js';

declare global {
  interface Window { tones: number }
}

const out = inject('site');
const errors: string[] = [];
let browser: Browser;
let page: Page;

const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
const go = (hash: string) => page.evaluate(to => { location.hash = to; }, hash);
const read = () => page.getByRole('button', { name: 'Save as profile', disabled: false }).waitFor();
const toggle = (id: number) => page.locator(`[data-id="${id}"]`).getByRole('switch');
const lamp = () => bench(page).locator('[data-led]').getAttribute('data-led');

async function flip(id: number, name: string) {
  await page.getByRole('searchbox', { name: 'Search' }).fill(name);
  const was = await toggle(id).isChecked();
  await toggle(id).click();
  await expect.poll(() => toggle(id).isChecked()).toBe(!was);
  return !was;
}

beforeAll(async () => {
  browser = await launchChromium();
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(10_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const start = OscillatorNode.prototype.start;
    window.tones = 0;
    OscillatorNode.prototype.start = function (when) {
      window.tones++;
      start.call(this, when);
    };
  });
  await serve(page, () => out);
  await page.goto(SITE);
}, 60_000);

afterAll(async () => {
  await browser?.close();
});

describe('the app with a simulated scanner', { timeout: 60_000 }, () => {
  it('connects', async () => {
    await button('Simulate').click();
    await button('Disconnect').waitFor();
  });

  it('reads, changes, saves and applies settings', async () => {
    await go('#settings');
    await read();

    const upc = await flip(1, 'UPC-A');
    await button('Read again').click();
    await read();
    expect(await toggle(1).isChecked()).toBe(upc);

    await button('Save as profile').click();
    const save = page.getByRole('dialog', { name: 'Save as profile' });
    await save.getByLabel('Name').fill('Shop counter');
    await save.getByRole('button', { name: 'Save' }).click();

    await flip(2, 'UPC-E');
    await flip(3, 'EAN-13');
    await flip(56, 'Beep after good decode');

    await button('Apply').click();
    const apply = page.getByRole('dialog', { name: 'Apply profile' });
    await apply.getByRole('combobox', { name: 'Profile' }).selectOption({ label: 'Shop counter' });
    await apply.getByRole('button', { name: 'Write 3' }).click();
    await page.getByText('3 written').waitFor();

    await go('#settings/compare');
    await page.getByRole('combobox', { name: 'First' }).selectOption({ label: 'Shop counter' });
    await page.getByRole('combobox', { name: 'Second' }).selectOption({ label: 'Scanner now' });
    await page.getByText('0 differences').waitFor();
  });

  it('lists every example code that was scanned', async () => {
    await go('#scanner');
    const examples = {
      'EAN-13': '4006381333931',
      'Code 128': 'STRIPES-0042',
      'QR link': 'https://example.com/stripes?from=sim',
      'Long QR': 'Line 12: black bars',
      'GS1 Data Matrix': '01095060001343521727123110LOT42',
      'Wi-Fi QR': 'S:Example Net',
    };
    for (const name of Object.keys(examples)) await bench(page).getByRole('button', { name, exact: true }).click();
    const listed = page.getByRole('listitem').getByRole('article');
    await expect.poll(() => listed.count()).toBe(6);
    for (const text of Object.values(examples)) expect(await listed.filter({ hasText: text }).count(), text).toBe(1);
  });

  it('makes a sheet of codes', async () => {
    await go('#codes');
    for (const [name, code] of [['UPC-A', 'Disable UPC-A'], ['UPC-E', 'Disable UPC-E'], ['EAN-13', 'Disable EAN-13/JAN-13']] as const) {
      await page.getByRole('searchbox', { name: 'Search' }).fill(name);
      await button(code).click();
      await button('Add to sheet').click();
      await button('Close').click();
    }
    await go('#codes/sheet');
    const codes = page.getByRole('main').locator('[data-code]');
    await expect.poll(() => codes.count()).toBe(3);
    await page.getByRole('checkbox', { name: 'Factory defaults first' }).check();
    await expect.poll(() => codes.count()).toBe(4);
  });

  it('keeps an added pairing code', async () => {
    await go('#codes/pairing');
    await button('Add').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name').fill('Bench computer');
    await dialog.getByLabel('Bluetooth address').fill('00:11:22:33:44:55');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('listitem').filter({ hasText: 'Bench computer' }).filter({ hasText: '00:11:22:33:44:55' }).waitFor();
  });

  it('plays a tune, one tone for every beep', async () => {
    await go('#extras/tunes');
    const tune = TUNES[0]!;
    const beeps = tune.steps.reduce<number>((sum, step) => sum + (step === null ? 0 : SOUNDS[step]!.length), 0);
    await button(tune.name).click();
    await bench(page).getByRole('button', { name: 'Muted' }).click();
    const before = await page.evaluate(() => window.tones);
    await button('Play').click();
    await button('Play').waitFor();
    await expect.poll(() => page.evaluate(() => window.tones)).toBe(before + beeps);
    await bench(page).getByRole('button', { name: 'Sound on' }).click();
  });

  it('leaves the lights off', async () => {
    await go('#extras/lights');
    await button('Green').click();
    await button('Red').click();
    await expect.poll(lamp).toBe('red');
    await go('#scanner');
    await expect.poll(lamp).toBe('off');

    await go('#extras/lights');
    await page.getByRole('checkbox', { name: 'Loop' }).check();
    await button('Start').click();
    await expect.poll(lamp).not.toBe('off');
    await go('#scanner');
    await page.waitForTimeout(1000);
    expect(await lamp()).toBe('off');
  });

  it('has no photo mode on the DS2278; on the camera model a hold aims and letting go takes the picture', async () => {
    await go('#imager/camera');
    await button('Photo').click();
    await page.getByRole('alert').filter({ hasText: 'sends no pictures' }).waitFor();

    await bench(page).getByRole('button', { name: 'Camera model' }).click();
    await page.getByText('SIM-CAM').waitFor();
    await button('Photo').click();
    const ready = () => page.getByText('Hold the trigger to aim').waitFor();
    const aiming = () => page.getByRole('img', { name: 'View finder' }).waitFor();
    const thumbnails = page.locator('main ul img');
    const take = button('Take picture');

    for (const held of [bench(page).getByRole('button', { name: 'Pull the trigger' }), take]) {
      await ready();
      await held.hover();
      await page.mouse.down();
      await aiming();
      await page.mouse.up();
      await page.getByText('Hold still').or(page.getByText('Picture arriving')).waitFor();
    }
    await ready();
    await expect.poll(() => thumbnails.count()).toBe(2);
    const shown = page.getByRole('img', { name: /^Picture from/ });
    await expect.poll(() => shown.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(1280);

    await ready();
    await take.hover();
    await page.mouse.down();
    await aiming();
    await page.mouse.move(5, 5);
    await page.mouse.up();
    await ready();
    await take.focus();
    await page.keyboard.down(' ');
    await aiming();
    await page.keyboard.press('Escape');
    await page.keyboard.up(' ');
    await ready();
    await page.waitForTimeout(700);
    expect(await thumbnails.count()).toBe(2);

    await page.keyboard.down('Enter');
    await aiming();
    await page.keyboard.up('Enter');
    await thumbnails.nth(2).waitFor();

    await button('Trace').click();
    const dialog = page.getByRole('dialog', { name: 'Trace' });
    const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Download' }).click()]);
    const { trace } = JSON.parse(readFileSync(await download.path(), 'utf8')) as { trace: { way: string; id?: string; data?: string; note?: string }[] };
    const notes = trace.flatMap(line => line.way === 'note' ? line.note! : []);
    for (const what of [/^Photo pull 1: held by hand/, /^Photo pull 1: let go, seen by notice 10/, /^Photo pull 1: jpeg, \d+ bytes/, /^Photo pull 3: cancelled/]) {
      expect(notes).toContainEqual(expect.stringMatching(what));
    }
    const bulk = trace.filter(line => line.way === 'bulk');
    expect(new Set(bulk.map(line => line.id))).toEqual(new Set(['0x02', '0x03']));
    expect(Math.max(...bulk.map(line => line.data!.length))).toBe(80);
    await dialog.getByRole('button', { name: 'Close' }).click();

    await ready();
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
      Reflect.deleteProperty(document, 'hidden');
    });
    await page.getByRole('button', { name: 'Barcode', exact: true, pressed: true }).waitFor();
    await button('Photo').click();
    await ready();

    await go('#scanner');
    await expect.poll(() => bench(page).locator('[data-aim]').getAttribute('data-aim')).toBe('false');
    await bench(page).getByRole('button', { name: 'EAN-13' }).click();
    await page.getByRole('article').filter({ hasText: '4006381333931' }).first().waitFor();
  });

  it('talks to a cradle that answers for itself', async () => {
    await page.goto(`${SITE}/?simulate#scanner`);
    await bench(page).getByRole('button', { name: 'Cradle answers' }).click();
    await page.getByRole('heading', { name: 'Cradle', exact: true }).waitFor();
    await page.getByRole('button', { name: 'No sound?' }).click();
    await expect.poll(() => page.getByRole('button', { name: 'In use' }).count()).toBe(1);
    await page.getByRole('listitem').filter({ hasText: 'Three beeps' }).getByRole('button', { name: 'In use' }).waitFor();
    await page.evaluate(() => { location.hash = 'imager/box'; });
    await page.getByRole('button', { name: 'Enable Signature Capture' }).waitFor();
    await page.evaluate(() => { location.hash = 'imager/camera'; });
    await bench(page).getByRole('button', { name: 'Asleep' }).click();
    await button('Photo').click();
    await page.getByRole('alert').filter({ hasText: 'does not answer through the cradle' }).waitFor();
    await bench(page).getByRole('button', { name: 'Asleep' }).click();
    await page.evaluate(() => { location.hash = 'imager/box'; });
    await page.getByRole('button', { name: 'Enable Signature Capture' }).waitFor();
    await bench(page).getByRole('button', { name: 'Cradle answers' }).click();
    await page.getByRole('button', { name: 'Enable Signature Capture' }).waitFor({ state: 'detached' });
  });

  it('keeps a captured box as a picture and in the trace', async () => {
    await page.goto(`${SITE}/?simulate#imager/box`);
    const box = bench(page).getByRole('button', { name: 'Capture box' });
    await box.waitFor();
    if (await page.getByRole('button', { name: 'Signature capture', exact: true }).count()) await page.getByRole('button', { name: 'Signature capture', exact: true }).click();
    await page.waitForTimeout(500);
    await box.click();
    const picture = page.locator('main img').first();
    await expect.poll(() => picture.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(400);
    await page.getByRole('button', { name: 'Trace' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Trace' });
    await expect.poll(() => dialog.locator('pre').innerText()).toContain('"withScans": true');
    expect(await dialog.locator('pre').innerText()).not.toContain('SIM0000000001');
    await dialog.getByRole('button', { name: 'Close' }).click();
    expect(errors).toEqual([]);
  });

  it('probes the connected scanner and exports it with the trace', async () => {
    await page.goto(`${SITE}/probe.html?simulate`);
    await button('Disconnect').waitFor();
    expect(new URL(page.url()).hash).toBe('#probe');
    await button('In the cradle').click();
    await page.getByText('4 of 4: 533, 534, 535, 20004').waitFor();
    await button('Read everything').click();
    await go('scanner');
    await go('probe');
    await page.getByText(/^(\d+) of \1 read$/).waitFor({ timeout: 30_000 });
    const one = page.getByRole('listitem').filter({ hasText: 'One beep' });
    await one.getByRole('button', { name: 'One beep' }).click();
    await one.getByRole('button', { name: 'It did', exact: true }).click();
    await bench(page).getByRole('button', { name: 'EAN-13', exact: true }).click();
    await page.getByText('4006381333931').first().waitFor();
    await button('Trace').click();
    const dialog = page.getByRole('dialog', { name: 'Trace' });
    const file = async () => {
      const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Download' }).click()]);
      return readFileSync(await download.path(), 'utf8');
    };
    const masked = await file();
    expect(masked).not.toContain('SIM0000000001');
    expect(JSON.parse(masked)).toMatchObject({
      mask: true, watched: { 'One beep': 'did' }, actions: [{ name: 'One beep', result: 'done' }],
      scans: [{ step: 'Scan a code', data: 'x'.repeat(13) }],
    });
    await dialog.getByRole('checkbox', { name: /^Mask/ }).uncheck();
    await expect.poll(file).toContain('SIM0000000001');
    await dialog.getByRole('button', { name: 'Close' }).click();
    expect(errors).toEqual([]);
  });

  it('runs from the disk, also from the old probe address', async () => {
    await page.goto(pathToFileURL(join(out, 'probe.html')).href);
    await page.getByRole('heading', { name: 'Probe', exact: true }).waitFor();
    await page.goto(pathToFileURL(join(out, 'index.html')).href);
    await page.getByRole('button', { name: 'Simulate' }).click();
    await bench(page).getByRole('button', { name: 'EAN-13', exact: true }).click();
    await page.getByText('4006381333931').first().waitFor();
    expect(errors).toEqual([]);
  });
});
