import type { Page } from 'playwright-core';
import type { Step } from '@aislop/frontend/shots/contact';
import type { Areas } from '@aislop/frontend/shots/selection';
import { onBench } from './site.js';

export const pages = /^(src|dev)\//;

export const areas: Areas = {
  scanner: { tours: ['scanner'], files: /^src\/client\/(guide|pages\/scanner)/ },
  settings: { tours: ['settings'], files: /^src\/(settings\/|client\/pages\/settings)/ },
  imager: { tours: ['imager'], files: /^src\/(imager\/|client\/pages\/imager)/ },
  codes: { tours: ['codes'], files: /^src\/(barcode\/|pairing\/|client\/pages\/(codes|pairing))/ },
  extras: { tours: ['extras'], files: /^src\/(extras\/|client\/(extras\/|pages\/extras))/ },
  probe: { tours: ['probe'], files: /^src\/(probe\/|client\/pages\/probe)/ },
};

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const connected = (page: Page) => button(page, 'Disconnect').waitFor();

function step(name: string, hash: string, show?: (page: Page) => Promise<unknown>): Step {
  return { name, path: `/?simulate#${hash}`, do: async page => {
    await connected(page);
    await show?.(page);
  } };
}

const read = (page: Page) => page.getByRole('button', { name: 'Save as profile', disabled: false }).waitFor();

async function saveProfile(page: Page) {
  await read(page);
  await button(page, 'Save as profile').click();
  const dialog = page.getByRole('dialog', { name: 'Save as profile' });
  await dialog.getByLabel('Name').fill('Shop counter');
  await dialog.getByRole('button', { name: 'Save' }).click();
}

async function change(page: Page) {
  await page.getByRole('searchbox', { name: 'Search' }).fill('UPC-A');
  const toggle = page.locator('[data-id="1"]').getByRole('switch');
  await toggle.click();
  await page.locator('[data-id="1"]').getByRole('switch', { checked: false }).waitFor();
}

async function camera(page: Page) {
  await onBench(page, 'Camera model');
  await page.getByText('SIM-CAM').waitFor();
}

async function viewer(page: Page) {
  await page.getByRole('searchbox', { name: 'Search' }).fill('UPC-A');
  await button(page, 'Disable UPC-A').click();
  await page.getByRole('dialog', { name: 'UPC-A' }).waitFor();
}

export const tours: Record<string, Step[]> = {
  scanner: [
    { name: 'guide', path: '/' },
    step('connected', 'scanner'),
    step('scans', 'scanner', async page => {
      await onBench(page, 'EAN-13', 'QR link', 'GS1 Data Matrix');
      await page.getByRole('article').nth(3).waitFor();
    }),
  ],
  settings: [
    step('list', 'settings', async page => {
      await read(page);
      await change(page);
    }),
    step('profiles', 'settings', async page => {
      await saveProfile(page);
      await page.evaluate(() => { location.hash = '#settings/profiles'; });
      await page.getByRole('heading', { name: 'Shop counter' }).waitFor();
    }),
    step('apply', 'settings', async page => {
      await saveProfile(page);
      await change(page);
      await button(page, 'Apply').click();
      await page.getByRole('dialog', { name: 'Apply profile' }).getByRole('combobox', { name: 'Profile' }).selectOption({ label: 'Shop counter' });
    }),
    step('compare', 'settings', async page => {
      await saveProfile(page);
      await change(page);
      await page.evaluate(() => { location.hash = '#settings/compare'; });
      await page.getByRole('combobox', { name: 'First' }).selectOption({ label: 'Shop counter' });
      await page.getByRole('combobox', { name: 'Second' }).selectOption({ label: 'Scanner now' });
    }),
  ],
  imager: [
    step('refused', 'imager/camera', async page => {
      await button(page, 'Take picture').click();
      await page.getByRole('alert').waitFor();
    }),
    step('aim', 'imager/camera', async page => {
      await camera(page);
      await button(page, 'Take picture').hover();
      await page.mouse.down();
      await page.getByRole('img', { name: 'View finder' }).waitFor();
    }),
    step('picture', 'imager/camera', async page => {
      await camera(page);
      for (const shown of ['main figure a[download]', 'main ul li:nth-child(2) img']) {
        await button(page, 'Take picture').click({ delay: 300 });
        await page.locator(shown).waitFor();
        await page.getByText(/^(Hold still|Picture arriving)/).waitFor({ state: 'detached' });
      }
    }),
    step('box', 'imager/box'),
  ],
  codes: [
    step('all', 'codes'),
    step('viewer', 'codes', viewer),
    step('sheet', 'codes', async page => {
      await viewer(page);
      await button(page, 'Add to sheet').click();
      await button(page, 'Close').click();
      await page.evaluate(() => { location.hash = '#codes/sheet'; });
      await page.getByRole('checkbox', { name: 'Factory defaults first' }).check();
    }),
    step('pairing', 'codes/pairing'),
    step('address', 'codes/pairing', async page => {
      await button(page, 'Add').click();
      await page.getByRole('dialog').getByLabel('Bluetooth address').fill('00:11:22:33:44:55');
    }),
  ],
  extras: [
    step('tunes', 'extras/tunes'),
    step('lights', 'extras/lights', page => button(page, 'Green').click()),
    step('dex', 'extras/dex', page => onBench(page, 'EAN-13', 'QR link')),
    step('race', 'extras/race', page => button(page, 'Start').click()),
    step('count', 'extras/count', page => onBench(page, 'EAN-13', 'Code 128')),
    step('reader', 'extras/reader', page => onBench(page, 'GS1 Data Matrix')),
  ],
  probe: [
    { name: 'start', path: '/#probe' },
    step('checked', 'probe', async page => {
      await onBench(page, 'Cradle answers');
      await button(page, 'In the cradle').click();
      await button(page, 'Look behind the cradle').click();
      await page.getByText('Model by flag 32').waitFor();
      await page.getByRole('status').waitFor({ state: 'detached' });
    }),
  ],
};
