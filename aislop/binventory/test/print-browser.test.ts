import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Locator, Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { RANDOM_NAMES } from '../src/client/random-name.js';
import { openDirectory } from '../src/server/directory.js';
import { saveLabelFont } from '../src/server/label-font.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { PICTURE_WIDTH } from '../src/shared/printing.js';
import type { Overview, Thing } from '../src/shared/types.js';
import { launchChromium } from './browser-app.js';
import { shown, startApp, tagOf } from './helpers.js';
import { readJobs, startPod } from './printing.js';
import { typeLikeScanner } from './scanner.js';
import { simulatePrinter, type SimulatedPrinter } from './usb-printer.js';

const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1440, height: 900 };
const CLOSED = { width: 382, height: 580 };
const OPEN_ON_ITS_SIDE = { width: 951, height: 585 };
const NO_RIBBON = 0x08;
const PAUSED = 0x10;

const directory = mkdtempSync(join(tmpdir(), 'binventory-print-'));
const site = join(directory, 'site');
let browser: Browser;

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

beforeAll(async () => {
  const wasm = createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm');
  await prepareZXingModule({
    overrides: { wasmBinary: new Uint8Array(readFileSync(wasm)).buffer },
    fireImmediately: true,
  });
  await build({ logLevel: 'error', build: { outDir: site } });
  browser = await launchChromium();
});
afterAll(async () => {
  await browser.close();
  rmSync(directory, { recursive: true });
});

const setPrinter = (page: Page, change: Partial<SimulatedPrinter>) =>
  page.evaluate((change) => void Object.assign((globalThis as unknown as { printer: object }).printer, change), change);

/** An app with one bin, on its own, so that the tests can run at the same time. */
async function setUp(onTestFinished: (clean: () => Promise<void>) => void) {
  const running = await startApp();
  const cookie = sessionCookie(await createSession(running.db, running.loginId));
  const pod = await startPod(running, { site }, cookie);
  const bin = await running.add({ type: 'bin', name: 'USB cables and chargers' });
  const printed: Buffer[] = [];
  const contexts: BrowserContext[] = [];
  onTestFinished(async () => {
    await Promise.all(contexts.map((context) => context.close()));
    await pod.stop();
    await running.close();
  });

  const openContext = async (viewport: typeof PHONE, printer?: Partial<SimulatedPrinter>) => {
    const context = await browser.newContext({ baseURL: pod.address, viewport });
    contexts.push(context);
    if (printer) {
      await context.exposeFunction('labelPrinted', (label: string) => void printed.push(Buffer.from(label, 'base64')));
      await context.addInitScript(simulatePrinter, printer);
    }
    return context;
  };

  return {
    running,
    pod,
    bin,
    printed,
    openContext,
    states: async () => (await readJobs(running)).map(({ state }) => state),
    /** A computer with a printer, set up the way a person does it. */
    openLaptop: async (printer: Partial<SimulatedPrinter> = {}) => {
      const context = await openContext(LAPTOP, printer);
      const page = await context.newPage();
      await page.goto('/printer');
      await page.getByRole('button', { name: 'Connect the printer' }).click();
      await page.getByText('Simulated printer').waitFor();
      await page.getByRole('button', { name: 'Print what other devices send' }).click();
      await page.getByText('Labels sent from other devices print here.').waitFor();
      return { context, page };
    },
    openPhone: async () => {
      const page = await (await openContext(PHONE)).newPage();
      await page.goto(`/labels?codes=${bin.code}`);
      return {
        page,
        status: page.locator('.notice').first(),
        job: page.locator('.job').first(),
        send: () => page.getByRole('button', { name: /^Send 1 label/ }).click(),
      };
    },
  };
}

const untilPrinted = (printed: Buffer[], count: number) =>
  vi.waitFor(() => expect(printed).toHaveLength(count), { timeout: 15_000 });
const settle = (milliseconds = 2_000) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** Reads the QR code from the bytes that reached the printer. `edge` is how much stays white around everything. */
async function readLabel(label: Buffer) {
  const [, rowBytes, rows] = /BITMAP 3,0,(\d+),(\d+),0,/.exec(label.toString('latin1'))!;
  expect(Number(rowBytes) * 8).toBe(PICTURE_WIDTH);
  const start = label.indexOf(',0,', label.indexOf('BITMAP 3,0,') + 11) + 3;
  const height = Number(rows);
  const data = new Uint8ClampedArray(PICTURE_WIDTH * height * 4).fill(255);
  let edge = PICTURE_WIDTH;
  for (let dot = 0; dot < PICTURE_WIDTH * height; dot++) {
    if (label[start + (dot >> 3)]! & (0x80 >> (dot & 7))) continue;
    data.fill(0, dot * 4, dot * 4 + 3);
    const [x, y] = [dot % PICTURE_WIDTH, Math.floor(dot / PICTURE_WIDTH)];
    edge = Math.min(edge, x, y, PICTURE_WIDTH - 1 - x, height - 1 - y);
  }
  const picture = { data, width: PICTURE_WIDTH, height } as Parameters<typeof readBarcodes>[0];
  const codes = await readBarcodes(picture, { formats: ['QRCode'] });
  return { height, edge, codes: codes.map(({ text, ecLevel, version }) => ({ text, ecLevel, version })) };
}

describe.concurrent('a label sent from a phone', () => {
  it('requires a choice for an incomplete or shared code in the label list', async ({ onTestFinished }) => {
    const { running, bin, openPhone } = await setUp(onTestFinished);
    for (const name of ['Red spool', 'Blue spool']) await running.add({ type: 'consumable', name, barcode: 'SPOOL' });
    const { page } = await openPhone();
    for (const text of [bin.code.slice(0, -1), 'SPOOL']) {
      await page.goto(`/labels?codes=${text}`);
      await page.getByText('A label could not be matched.').waitFor();
      expect(await page.locator('.labels').count()).toBe(0);
    }
  });

  it('does not offer the old selection when the new labels cannot load', async ({ onTestFinished }) => {
    const { running, openPhone } = await setUp(onTestFinished);
    await running.add({ type: 'bin', name: 'Crate' });
    const { page } = await openPhone();
    await page.getByRole('button', { name: /^Send 1 label/ }).waitFor();
    await page.route('**/api/scan*', (route) => route.abort());
    await page.getByRole('button', { name: 'Add every location and bin' }).click();
    await page.getByText('No connection.').waitFor();
    expect(await page.getByRole('button', { name: /^Send \d+ label/ }).count()).toBe(0);
    expect(await page.locator('.labels').count()).toBe(0);
  });

  it('retries a batch after a lost reply without repeating the labels already sent', async ({ onTestFinished }) => {
    const { bin, running, openPhone } = await setUp(onTestFinished);
    const second = await running.add({ type: 'bin', name: 'Crate' });
    const { page } = await openPhone();
    await page.goto(`/labels?codes=${bin.code},${second.code}`);
    const send = page.getByRole('button', { name: /^Send 2 labels/ });
    await page.route('**/api/print/jobs', async (route) => {
      if (route.request().postDataJSON().thing !== second.id) return route.continue();
      await route.fetch();
      await route.abort();
    });
    await send.click();
    await page.getByText('No connection.').waitFor();
    await page.unroute('**/api/print/jobs');
    await send.click();
    await send.waitFor();
    const queued = async () => (await readJobs(running)).map(({ thing }) => thing.code);
    expect(await queued()).toEqual([second.code, bin.code]);
    await send.click();
    await send.waitFor();
    expect(await queued()).toEqual([second.code, bin.code, second.code, bin.code]);
  });

  it('prints on the computer that has the printer', async ({ onTestFinished }) => {
    const { running, pod, bin, printed, openLaptop, openPhone } = await setUp(onTestFinished);
    const phone = await openPhone();
    await phone.status.getByText('No computer is ready to print.').waitFor();
    const laptop = await openLaptop({ printsFor: 2_500 });
    await phone.status.getByText('is ready to print.').waitFor();
    await phone.send();
    await phone.job.getByText('Printing on').waitFor();
    await phone.job.getByText('Printed', { exact: true }).waitFor();

    expect(printed).toHaveLength(1);
    expect(await readLabel(printed[0]!)).toMatchObject({
      height: 800,
      codes: [{ text: `${pod.address}/${bin.code}`.toUpperCase(), ecLevel: 'H' }],
    });
    await laptop.page.goto('/');
    await laptop.page.getByText('Label printer: ready').waitFor();
    await phone.page.getByText('75 mm, for small bins').click();
    await phone.send();
    await untilPrinted(printed, 2);
    expect((await readLabel(printed[1]!)).height).toBe(600);

    await running.send('PATCH', `/api/things/${bin.code}`, { name: 'Tarps' });
    await phone.page.reload();
    await phone.page.getByRole('img', { name: `Label for ${bin.code}` }).waitFor();
    await phone.send();
    await untilPrinted(printed, 3);
    expect(printed[2]!.equals(printed[1]!)).toBe(false);
  });

  it('can have only a QR code and the code, which open the thing', async ({ onTestFinished }) => {
    const { running, pod, printed, openLaptop, openPhone } = await setUp(onTestFinished);
    // These letters reach the furthest down.
    await running.db.run(
      "INSERT INTO things (id, type, name, portable, last_seen_at, created_at) VALUES (?, 'bin', 'Tote', 1, 1, 1)",
      'gjpqy2'.padEnd(26, 'a'),
    );
    const things = [await running.thing('bin-gjpqy2'), await running.add({ type: 'location', name: 'Hall' }), await running.add({ name: 'Drill' })];
    await openLaptop();
    const { page, send } = await openPhone();
    await page.getByText('42 mm, code only').click();
    for (const [index, { code }] of things.entries()) {
      await page.goto(`/labels?codes=${code}`);
      await page.getByRole('img', { name: `Label for ${code}` }).waitFor();
      await send();
      await untilPrinted(printed, index + 1);
      const text = `${pod.address}/${code}`.toUpperCase();
      expect(await readLabel(printed[index]!)).toEqual({
        height: 336,
        edge: 24,
        codes: [{ text, ecLevel: 'H', version: '3' }],
      });

      await page.goto(text);
      await page.waitForURL(`${pod.address}/${code}`);
      await page.locator('main h1').waitFor();
      await page.goto('/scan');
      await page.getByPlaceholder('Code, name or serial').waitFor();
      await typeLikeScanner(page, `${text}\n`);
      await page.waitForURL(`${pod.address}/${code}`);
    }
  });

  it('opens a thing by its label from before the IDs', async ({ onTestFinished }) => {
    const { running, pod, openPhone } = await setUp(onTestFinished);
    const { page } = await openPhone();
    for (const [old, short] of [['ITM-0001', 'I1'], ['BIN-1234', 'B1234'], ['ITM-123456789', 'I123456789']] as const) {
      const { code } = await running.addOld(old, `Old ${old}`);
      for (const text of [`${pod.address}/${old}`, `${pod.address}/${short}`.toUpperCase()]) {
        await page.goto(text);
        await page.waitForURL(`${pod.address}/${code}`);
        await page.locator('main').getByText(`Old code ${old}`).waitFor();
        await page.goto('/scan');
        await page.getByPlaceholder('Code, name or serial').waitFor();
        await typeLikeScanner(page, `${text}\n`);
        await page.waitForURL(`${pod.address}/${code}`);
      }
    }

    await page.goto('/scan');
    await page.getByPlaceholder('Code, name or serial').waitFor();
    await typeLikeScanner(page, 'B1234\n');
    await page.getByText('Nothing matches “B1234”.').waitFor();
    await page.getByText('Add it as an item').waitFor();
    await page.getByPlaceholder('Code, name or serial').fill('i1');
    await page.keyboard.press('Enter');
    await page.getByText('things match “i1”. Choose one.').waitFor();
    expect(await page.locator('.matches .row').first().innerText()).toContain('Old ITM-0001');
    expect(new URL(page.url()).pathname).toBe('/scan');
  });

  it('can write the code in a private font', async ({ onTestFinished }) => {
    const { running, bin, printed, openLaptop, openPhone } = await setUp(onTestFinished);
    await openLaptop();
    const { page, send } = await openPhone();
    await page.getByText('42 mm, code only').click();
    await send();
    await untilPrinted(printed, 1);

    const other = '@fontsource/barlow-semi-condensed/files/barlow-semi-condensed-latin-700-italic.woff2';
    const font = readFileSync(createRequire(import.meta.url).resolve(other));
    await saveLabelFont(openDirectory(running.directory), new Uint8Array(font));
    await page.reload();
    await page.getByRole('img', { name: `Label for ${bin.code}` }).waitFor();
    await send();
    await untilPrinted(printed, 2);
    expect(printed[1]!.equals(printed[0]!)).toBe(false);
    expect(await readLabel(printed[1]!)).toEqual(await readLabel(printed[0]!));
  });

  it('waits until a computer is there, and asks first when that took long', async ({ onTestFinished }) => {
    const { running, printed, openLaptop, openPhone } = await setUp(onTestFinished);
    const phone = await openPhone();
    await phone.send();
    await phone.job.getByText('Waiting').waitFor();
    await running.db.run('UPDATE print_jobs SET asked_at = asked_at - 3600000, created_at = created_at - 3600000');
    await phone.job.getByText('Sent 1 hour ago and never printed.').waitFor();
    await openLaptop();
    await settle();
    expect(printed).toHaveLength(0);
    await phone.job.getByRole('button', { name: 'Print it now' }).click();
    await phone.job.getByText('Printed', { exact: true }).waitFor();
    expect(printed).toHaveLength(1);
  });

  it('shows a fault of the printer, and prints when it is fixed', async ({ onTestFinished }) => {
    const { printed, states, openLaptop, openPhone } = await setUp(onTestFinished);
    const phone = await openPhone();
    const laptop = await openLaptop();
    await setPrinter(laptop.page, { fault: NO_RIBBON });
    await phone.status.getByText('There is no ribbon.').waitFor();
    await phone.send();
    await settle();
    expect([printed.length, await states()]).toEqual([0, ['waiting']]);
    await setPrinter(laptop.page, { fault: 0 });
    await phone.job.getByText('Printed', { exact: true }).waitFor();
    expect(printed).toHaveLength(1);
  });

  it('fails when the ribbon runs out in the middle, and is not repeated without asking', async ({ onTestFinished }) => {
    const { bin, printed, openLaptop, openPhone } = await setUp(onTestFinished);
    const phone = await openPhone();
    const laptop = await openLaptop({ printsFor: 20_000 });
    await phone.send();
    await phone.job.getByText('Printing on').waitFor();
    await setPrinter(laptop.page, { fault: NO_RIBBON });
    await phone.job.getByText('Failed. There is no ribbon.').waitFor();
    await setPrinter(laptop.page, { fault: 0, printsFor: 300 });
    await phone.status.getByText('is ready to print.').waitFor();
    await settle();
    expect(printed).toHaveLength(0);

    await phone.page.goto('/');
    await phone.page.getByText(`${shown(bin)}: Failed.`).click();
    await phone.job.getByRole('button', { name: 'Print it again' }).click();
    await phone.job.getByText('Printed', { exact: true }).waitFor();
    expect(printed).toHaveLength(1);
  });
});

describe.concurrent('adding something', () => {
  const nameOf = (page: Page) => page.getByRole('textbox', { name: 'Name', exact: true });
  const kind = (page: Page, name: string) => page.locator('.form').getByText(name, { exact: true });
  const printIt = (page: Page) => page.getByRole('checkbox', { name: 'Print its label' });
  const save = (page: Page) => page.getByRole('button', { name: 'Add', exact: true }).click();
  const placeNames = async ({ running }: Awaited<ReturnType<typeof setUp>>) =>
    (await running.get<Overview>('/api/overview')).places.map(({ name }) => name);
  const until = (check: () => Promise<void>) => vi.waitFor(check, { timeout: 10_000 });
  const drawing = (page: Page) => page.locator('canvas').evaluate((canvas) => (canvas as unknown as { toDataURL(): string }).toDataURL());

  it.for([PHONE, LAPTOP])('rolls random names for a bin, also one that a place has, at $width px', async (viewport, { onTestFinished }) => {
    const app = await setUp(onTestFinished);
    const [first, second] = RANDOM_NAMES as [string, string];
    await app.running.add({ type: 'location', name: first });
    const context = await app.openContext(viewport);
    await context.addInitScript('Math.random = () => 0');
    const page = await context.newPage();
    await page.goto('/new?as=portable+bin');
    const button = page.getByRole('button', { name: 'Roll a random name' });
    await button.focus();
    await page.keyboard.press('Enter');
    await until(async () => expect(await nameOf(page).inputValue()).toBe(first));
    await page.keyboard.press('Enter');
    await until(async () => expect(await nameOf(page).inputValue()).toBe(second));
    expect(await printIt(page).isChecked()).toBe(false);
    await nameOf(page).press('End');
    await page.keyboard.type(' 2');
    await save(page);
    await page.getByRole('heading', { name: `${second} 2`, level: 1 }).waitFor();
    expect(await placeNames(app)).toContain(`${second} 2`);
    expect(await app.states()).toEqual([]);

    await page.goto('/new?as=stationary+bin');
    await button.waitFor();
    for (const other of ['Location', 'Shelf', 'Asset', 'Consumable']) {
      await kind(page, other).click();
      expect(await button.count()).toBe(1);
    }
  });

  it('prints the label with the code it got, and not the example', async ({ onTestFinished }) => {
    const { running, pod, printed, openLaptop, openContext } = await setUp(onTestFinished);
    const page = await (await openContext(PHONE)).newPage();
    await page.goto('/new?as=portable+bin');
    await nameOf(page).fill('Tarps');
    await printIt(page).press('Space');
    await page.getByRole('img', { name: 'Label for bin-k7f3qx' }).waitFor();
    await page.getByText('bin-k7f3qx is an example. The real code is made on saving.').waitFor();
    await save(page);
    await page.waitForURL(/\/bin-/);
    const tarps = await running.newest();
    expect(page.url()).toBe(`${pod.address}/${tarps.code}`);
    await page.getByText(`The label of ${shown(tarps)} waits until a computer with the label printer is ready.`).waitFor();
    await openLaptop();
    await page.getByText(`The label of ${shown(tarps)}: Printed.`).waitFor();
    expect((await readLabel(printed[0]!)).codes).toMatchObject([{ text: `${pod.address}/${tarps.code}`.toUpperCase() }]);

    await page.goto(`/labels?codes=${tarps.code}`);
    await page.getByRole('button', { name: 'Send 1 label to the printer' }).click();
    await untilPrinted(printed, 2);
    expect(printed[1]!.equals(printed[0]!)).toBe(true);
  });

  it('says that the thing is saved when its label cannot be sent, and never adds or prints it twice', async ({ onTestFinished }) => {
    const app = await setUp(onTestFinished);
    const page = await (await app.openContext(PHONE)).newPage();
    let isAnswerLost = false;
    await page.route('**/api/print/jobs', async (route) => {
      if (isAnswerLost) await route.fetch();
      await route.abort();
    });
    await page.goto('/new?as=portable+bin');
    await nameOf(page).fill('Tarps');
    await printIt(page).check();
    await save(page);
    await page.getByText(/is saved, but its label could not be sent/).waitFor();
    const tarps = shown(await app.running.newest());
    const notice = page.getByText(`${tarps} is saved, but its label could not be sent. There is no connection.`);
    await notice.waitFor();
    expect(await app.states()).toEqual([]);

    isAnswerLost = true;
    const again = page.getByRole('button', { name: 'Try again' });
    await again.focus();
    await page.keyboard.press('Enter');
    await until(async () => expect(await app.states()).toEqual(['waiting']));
    await again.waitFor();
    await page.unroute('**/api/print/jobs');

    await page.getByRole('link', { name: 'Places' }).click();
    await page.getByText(`${tarps}: Its label could not be sent.`).click();
    await notice.waitFor();
    await again.click();
    await page.getByText(`The label of ${tarps} waits until a computer`).waitFor();
    expect(await app.states()).toEqual(['waiting']);
    expect(await placeNames(app)).toEqual(['Tarps', app.bin.name]);
    await page.getByRole('link', { name: 'Places' }).click();
    await page.getByRole('heading', { name: 'Places' }).waitFor();
    expect(await page.getByText('Its label could not be sent.').count()).toBe(0);
  });

  it('shows the label as it is typed, and remembers for each kind of thing whether to print it', async ({ onTestFinished }) => {
    const { openContext } = await setUp(onTestFinished);
    const page = await (await openContext(PHONE)).newPage();
    await page.goto('/new?as=asset');
    await printIt(page).check();
    await page.getByRole('img', { name: 'Label for itm-k7f3qx' }).waitFor();
    const seen = new Set<string>();
    const steps = [
      () => nameOf(page).fill('Lamp'),
      () => page.getByRole('textbox', { name: 'Asset tag' }).fill('HOME-7'),
      () => page.getByText('75 mm, for small bins').click(),
      () => kind(page, 'Consumable').click().then(() => printIt(page).check()),
    ];
    for (const step of steps) {
      await settle(300);
      seen.add(await drawing(page));
      await step();
      await until(async () => expect(seen).not.toContain(await drawing(page)));
    }

    await kind(page, 'Location').click();
    expect([await printIt(page).isChecked(), await page.locator('canvas').count()]).toEqual([false, 0]);
    await page.goto('/new?as=asset');
    await page.getByRole('img', { name: 'Label for itm-k7f3qx' }).waitFor();
    expect(await page.getByRole('radio', { name: '75 mm, for small bins' }).isChecked()).toBe(true);
    await kind(page, 'Portable bin').click();
    expect(await printIt(page).isChecked()).toBe(false);
  });
});

describe.concurrent('the print dialog of a thing', () => {
  const dialogOf = (page: Page) => page.getByRole('dialog', { name: 'Print the label' });
  const isFocused = (part: Locator) => part.evaluate((node) => node === node.ownerDocument.activeElement);

  it.for([PHONE, LAPTOP])('prints over the page and leaves it as it was, at $width px', async (viewport, { onTestFinished }) => {
    const { pod, bin, printed, openLaptop, openContext } = await setUp(onTestFinished);
    const page = await (await openContext(viewport)).newPage();
    await page.goto(`/${bin.code}`);
    const print = page.getByRole('button', { name: 'Print', exact: true });
    const dialog = dialogOf(page);
    await print.focus();
    await page.keyboard.press('Enter');
    await dialog.getByRole('img', { name: `Label for ${bin.code}` }).waitFor();
    await dialog.getByText('No computer is ready to print. The label will wait for one.').waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    expect([new URL(page.url()).pathname, await isFocused(print)]).toEqual([`/${bin.code}`, true]);

    await openLaptop();
    await page.keyboard.press('Enter');
    await dialog.getByText('is ready to print.').waitFor();
    await dialog.getByRole('radio', { name: '100 mm' }).focus();
    await page.keyboard.press('ArrowRight');
    const send = dialog.getByRole('button', { name: 'Send to the printer' });
    await send.focus();
    await page.keyboard.press('Enter');
    await dialog.getByText('Label of 75 mm: Printed', { exact: true }).waitFor();
    expect(await isFocused(send)).toBe(true);
    expect(await readLabel(printed[0]!)).toMatchObject({ height: 600, codes: [{ text: `${pod.address}/${bin.code}`.toUpperCase() }] });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await print.click();
    await dialog.getByRole('img').waitFor();
    expect(await dialog.getByText('Printed').count()).toBe(0);
    await dialog.getByRole('link', { name: 'Print several' }).click();
    await page.waitForURL(`**/labels?codes=${bin.code}`);
    expect(printed).toHaveLength(1);
  });

  it('asks what to do with a label that failed, and prints only once when an answer was lost', async ({ onTestFinished }) => {
    const { running, bin, printed, states, openLaptop, openContext } = await setUp(onTestFinished);
    const page = await (await openContext(PHONE)).newPage();
    await page.route('**/api/print/jobs', async (route) => {
      await route.fetch();
      await route.abort();
    });
    const rice = await running.add({ type: 'consumable', name: 'Rice', parent: bin.id });
    await page.goto(`/${rice.code}`);
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    const dialog = dialogOf(page);
    await dialog.getByRole('button', { name: 'Send, to print later' }).click();
    await dialog.getByText('No connection.').waitFor();
    await page.unroute('**/api/print/jobs');
    await dialog.getByRole('button', { name: 'Send, to print later' }).click();
    await dialog.getByText('Label of 100 mm: Waiting').waitFor();
    expect(await states()).toEqual(['waiting']);

    const laptop = await openLaptop({ printsFor: 20_000 });
    await dialog.getByText('Label of 100 mm: Printing on').waitFor();
    await setPrinter(laptop.page, { fault: NO_RIBBON });
    await dialog.getByText('Label of 100 mm: Failed. There is no ribbon.').waitFor();
    await setPrinter(laptop.page, { fault: 0, printsFor: 300 });
    await dialog.getByRole('button', { name: 'Print it again' }).click();
    await dialog.getByText('Label of 100 mm: Printed').waitFor();
    expect(printed).toHaveLength(1);
  });
});

describe.concurrent('the labels of the places in a place', () => {
  /** A basement with three shelves of 4 levels and three of 5, and one tote on the highest level of the first. */
  async function setUpBasement(onTestFinished: Parameters<typeof setUp>[0]) {
    const app = await setUp(onTestFinished);
    const { running } = app;
    const basement = await running.add({ type: 'location', name: 'Basement' });
    const addShelves = async (name: string, tiers: number) =>
      (await (await running.send('POST', '/api/shelves', { name, tiers, count: 3, parent: basement.id })).json()) as Thing[];
    const parts = [...(await addShelves('Metal rack 1', 4)), ...(await addShelves('Metal rack 4', 5))];
    const levels = parts.filter(({ tier }) => tier);
    const tote = await running.add({ type: 'bin', name: 'Winter jackets', parent: levels[0]!.id });
    return {
      ...app,
      basement,
      shelves: parts.filter(({ tier }) => tier === 0),
      levels,
      tote,
      codes: (things: Thing[]) => things.map(({ code }) => code),
      /** The codes of the labels in the order in which they were sent. */
      queued: async () => (await readJobs(running)).reverse().map(({ thing }) => thing.code),
      openDialog: async (viewport = CLOSED, place = basement) => {
        const page = await (await app.openContext(viewport)).newPage();
        await page.goto(`/${place.code}`);
        return { page, ...(await openDialog(page)) };
      },
    };
  }
  async function openDialog(page: Page) {
    await page.getByRole('button', { name: 'Print inside', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Print labels' });
    await dialog.getByRole('img', { name: /^Label for loc-/ }).waitFor();
    const button = (name: string | RegExp) => dialog.getByRole('button', { name, exact: true });
    return {
      dialog,
      button,
      box: (thing: Thing) => dialog.locator('.nest', { hasText: tagOf(thing) }).getByRole('checkbox').first(),
      total: () => dialog.locator('.sticky p').innerText(),
      send: () => button(/^Send/).click(),
    };
  }
  const isHalf = (box: Locator) => box.evaluate((input) => (input as unknown as { indeterminate: boolean }).indeterminate);

  it.for([CLOSED, OPEN_ON_ITS_SIDE, LAPTOP])('are chosen one by one, at $width px', async (viewport, { onTestFinished }) => {
    const { basement, shelves, levels, tote, openDialog } = await setUpBasement(onTestFinished);
    const { page, dialog, button, box, total } = await openDialog(viewport);
    expect(await total()).toBe('27 labels, about 2.7 m');
    const names = (await dialog.locator('.nest > :first-child').allInnerTexts()).map((text) => text.replace('\n', ''));
    expect(names.slice(0, 5)).toEqual([basement, shelves[0]!, levels[0]!, tote, levels[1]!].map(shown));
    expect(names).toHaveLength(35);
    for (const thing of [basement, tote, ...shelves]) expect(await box(thing).isChecked(), thing.name).toBe(false);
    for (const level of levels) expect(await box(level).isChecked()).toBe(true);
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    if (viewport !== CLOSED) {
      for (const line of await dialog.locator('.nest').all()) expect((await line.boundingBox())!.height).toBeLessThan(50);
    }

    const whole = dialog.getByRole('checkbox', { name: 'All levels of Metal rack 1' });
    await box(shelves[0]!).check();
    expect([await total(), await whole.isChecked(), await isHalf(whole)]).toEqual(['28 labels, about 2.8 m', true, false]);
    await box(levels[1]!).uncheck();
    expect([await total(), await isHalf(whole)]).toEqual(['27 labels, about 2.7 m', true]);
    await whole.click();
    expect([await box(levels[1]!).isChecked(), await isHalf(whole)]).toEqual([true, false]);
    await whole.uncheck();
    expect([await total(), await box(shelves[0]!).isChecked(), await isHalf(whole)]).toEqual(['24 labels, about 2.4 m', true, false]);

    await button('All').click();
    expect(await total()).toBe('35 labels, about 3.5 m');
    await dialog.getByText('42 mm').click();
    expect(await total()).toBe('35 labels, about 1.5 m');
    await button('None').click();
    expect([await total(), await button(/^Send/).isDisabled()]).toEqual(['0 labels', true]);
    await box(tote).check();
    expect(await total()).toBe('1 label, about 4 cm');
    await dialog.getByRole('img', { name: `Label for ${tote.code}` }).waitFor();

    await page.waitForTimeout(400);
    await page.mouse.click(4, 4);
    await dialog.waitFor({ state: 'detached' });
    expect(await page.getByRole('dialog').count()).toBe(0);
  });

  it('are offered only where there is a place inside', async ({ onTestFinished }) => {
    const { bin, basement, shelves, levels, tote, openDialog } = await setUpBasement(onTestFinished);
    const { page, dialog, box, total } = await openDialog(CLOSED, shelves[3]!);
    expect([await total(), await box(shelves[3]!).isChecked()]).toEqual(['5 labels, about 50 cm', false]);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    const inside = page.getByRole('button', { name: 'Print inside' });
    for (const [place, count] of [[basement, 1], [levels[0]!, 1], [levels[1]!, 0], [tote, 0], [bin, 0]] as const) {
      await page.goto(`/${place.code}`);
      await page.getByRole('button', { name: 'Print', exact: true }).waitFor();
      expect(await inside.count(), place.name).toBe(count);
    }
  });

  it('come out in the order of the list, and a fault in the middle repeats none', { timeout: 120_000 }, async ({ onTestFinished }) => {
    const { pod, levels, printed, codes, openLaptop, openDialog } = await setUpBasement(onTestFinished);
    const laptop = await openLaptop();
    const { dialog, button, send } = await openDialog();
    await dialog.getByText('is ready to print.').waitFor();
    await send();
    await untilPrinted(printed, 5);
    await setPrinter(laptop.page, { printsFor: 20_000 });
    await settle(1_000);
    await setPrinter(laptop.page, { fault: NO_RIBBON });
    const failed = dialog.locator('.job', { hasText: 'Failed. There is no ribbon.' });
    await failed.waitFor();
    expect(await dialog.locator('.job').first().innerText()).toContain('Failed.');
    await settle();
    expect(printed).toHaveLength(5);
    await dialog.getByText('cannot print now. There is no ribbon.').waitFor();

    await setPrinter(laptop.page, { fault: 0, printsFor: 600 });
    await dialog.getByText('26 of 27 labels printed').waitFor({ timeout: 60_000 });
    await settle();
    expect(printed).toHaveLength(26);
    await failed.getByRole('button', { name: 'Print it again' }).click();
    await dialog.getByText('27 of 27 labels printed').waitFor();
    await button('Close').click();

    const read = await Promise.all(printed.map(async (label) => (await readLabel(label)).codes[0]!.text));
    const wanted = codes(levels).map((code) => `${pod.address}/${code}`.toUpperCase());
    expect(read).toEqual([...wanted.slice(0, 5), ...wanted.slice(6), wanted[5]]);
  });

  it('can be stopped while they are sent and while they print', async ({ onTestFinished }) => {
    const { running, levels, printed, codes, queued, states, openLaptop, openDialog } = await setUpBasement(onTestFinished);
    const { page, dialog, button, send } = await openDialog();
    await page.route('**/api/print/jobs', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      await route.continue();
    });
    await send();
    await button(/^Sending [5-9] of 27$/).waitFor();
    await button('Stop').click();
    await dialog.getByText(/^0 of \d+ labels printed$/).waitFor();
    const stopped = await queued();
    expect(stopped.length).toBeLessThan(10);
    expect(stopped).toEqual(codes(levels).slice(0, stopped.length));
    expect(new Set(await states())).toEqual(new Set(['cancelled']));
    await page.unroute('**/api/print/jobs');
    await button('Close').click();

    await openLaptop();
    await page.getByRole('button', { name: 'Print inside', exact: true }).click();
    await send();
    await untilPrinted(printed, 2);
    await button(/^Cancel all \d+ that wait$/).click();
    await dialog.getByRole('button', { name: /^Cancel/ }).first().waitFor({ state: 'detached' });
    const count = printed.length;
    await settle(3_000);
    expect(printed.length).toBeLessThanOrEqual(count + 1);
    const jobs = (await readJobs(running)).slice(0, levels.length);
    expect(jobs.filter(({ state }) => state === 'printed')).toHaveLength(printed.length);
    expect(jobs.filter(({ state }) => state === 'cancelled')).toHaveLength(levels.length - printed.length);
  });

  it('are not sent twice when sending breaks off, and the dialog tells of those that wait', async ({ onTestFinished }) => {
    const { levels, codes, queued, states, openDialog } = await setUpBasement(onTestFinished);
    const { page, dialog, button, total, send } = await openDialog();
    let count = 0;
    await page.route('**/api/print/jobs', async (route) => {
      if (++count < 10) return route.continue();
      await route.fetch();
      await route.abort();
    });
    await send();
    await dialog.getByText('No connection.').waitFor();
    expect(await total()).toBe('18 labels, about 1.8 m');
    await dialog.getByText('10 labels from here were sent before and not printed yet.').waitFor();
    await page.unroute('**/api/print/jobs');
    await send();
    await dialog.getByText('0 of 27 labels printed').waitFor();
    expect(await queued()).toEqual(codes(levels));

    await button('Close').click();
    await page.getByRole('button', { name: 'Print inside', exact: true }).click();
    await dialog.getByText('27 labels from here were sent before and not printed yet.').waitFor();
    await button('Cancel the 27 that wait').click();
    await dialog.getByText('sent before and not printed yet.').waitFor({ state: 'detached' });
    expect(new Set(await states())).toEqual(new Set(['cancelled']));
  });
});

describe.concurrent('a computer that prints', () => {
  it('reopens the printer after a USB read fails', async ({ onTestFinished }) => {
    const { openLaptop } = await setUp(onTestFinished);
    const { page } = await openLaptop({ failNextRead: true });
    await page.getByText('The printer is ready.').waitFor({ timeout: 10_000 });
  });

  it('marks an incomplete USB transfer unclear without waiting for a print', async ({ onTestFinished }) => {
    const { openLaptop, openPhone, printed } = await setUp(onTestFinished);
    await openLaptop({ shortWrite: true });
    const phone = await openPhone();
    await phone.send();
    await phone.job.getByText('Unclear. The connection to the printer broke').waitFor({ timeout: 6_000 });
    expect(printed).toHaveLength(0);
  });

  it('finishes the label and reports it when the connection is lost in the middle', async ({ onTestFinished }) => {
    const { pod, printed, states, openLaptop, openPhone } = await setUp(onTestFinished);
    const phone = await openPhone();
    const laptop = await openLaptop({ printsFor: 4_000 });
    await laptop.context.route('**/assets/ticker-*', (route) => route.abort());
    await phone.send();
    await phone.job.getByText('Printing on').waitFor();
    await laptop.context.setOffline(true);
    for (const socket of pod.sockets.clients) socket.terminate();
    await untilPrinted(printed, 1);
    expect(await states()).toEqual(['printing']);
    await laptop.context.setOffline(false);
    await phone.job.getByText('Printed', { exact: true }).waitFor();
    await settle();
    expect(printed).toHaveLength(1);
  });

  it('leaves the decision to a person when the page is closed in the middle', async ({ onTestFinished }) => {
    const { printed, openLaptop, openPhone } = await setUp(onTestFinished);
    const phone = await openPhone();
    const laptop = await openLaptop({ printsFor: 20_000 });
    await phone.send();
    await phone.job.getByText('Printing on').waitFor();
    await laptop.page.close({ runBeforeUnload: false });
    const again = await laptop.context.newPage();
    await again.goto('/');
    await phone.job.getByText('Unclear. The page was closed or reloaded while it was printing.').waitFor();
    await setPrinter(again, { printsFor: 300 });
    await settle();
    expect(printed).toHaveLength(0);
    await phone.job.getByRole('button', { name: 'Print it again' }).click();
    await phone.job.getByText('Printed', { exact: true }).waitFor();
    expect(printed).toHaveLength(1);
  });

  it('prints from one tab only, and the other takes over', async ({ onTestFinished }) => {
    const { printed, openLaptop, openPhone } = await setUp(onTestFinished);
    const phone = await openPhone();
    const laptop = await openLaptop();
    const second = await laptop.context.newPage();
    await second.goto('/printer');
    await second.getByText('Another tab of this browser has the printer.').waitFor();
    await phone.send();
    await phone.job.getByText('Printed', { exact: true }).waitFor();
    await settle();
    expect(printed).toHaveLength(1);
    await laptop.page.close();
    await second.getByText('Labels sent from other devices print here.').waitFor();
    await phone.send();
    await untilPrinted(printed, 2);
  });

  it('says so when the printer takes a label and does nothing', async ({ onTestFinished }) => {
    const { bin, openLaptop, openPhone } = await setUp(onTestFinished);
    const phone = await openPhone();
    await openLaptop({ ignoresJobs: true });
    await phone.send();
    await phone.job.getByText('The printer took the label but did not start printing.').waitFor();
    await phone.status.getByText(`It waits for a decision about ${bin.code}.`).waitFor();
    await phone.job.getByRole('button', { name: 'Forget it' }).click();
    await phone.status.getByText('is ready to print.').waitFor();
  });

  it('notices when the printer does not answer or is unplugged', async ({ onTestFinished }) => {
    const { printed, openLaptop } = await setUp(onTestFinished);
    const laptop = await openLaptop();
    await setPrinter(laptop.page, { isSilent: true });
    await laptop.page.getByText('The printer does not answer.').waitFor();
    await setPrinter(laptop.page, { isSilent: false, isPluggedIn: false });
    await laptop.page.getByText('The printer is not connected.').waitFor();
    await setPrinter(laptop.page, { isPluggedIn: true });
    await laptop.page.getByText('The printer is ready.').waitFor();
    expect(printed).toHaveLength(0);
  });

  it('prints nothing until it is told to, except a test label', async ({ onTestFinished }) => {
    const { printed, openContext, states, openPhone } = await setUp(onTestFinished);
    const phone = await openPhone();
    await phone.send();
    await phone.job.getByText('Waiting').waitFor();
    const page = await (await openContext(LAPTOP, {})).newPage();
    await page.goto('/printer');
    await page.getByRole('button', { name: 'Connect the printer' }).click();
    await page.getByText('The printer is ready.').waitFor();
    await settle();
    expect([printed.length, await states()]).toEqual([0, ['waiting']]);
    await page.getByRole('button', { name: 'Print a test label' }).click();
    await page.getByText('The printer says the test label is done.').waitFor();
    expect(printed.map((label) => label.toString('latin1'))).toEqual([expect.stringContaining('PRINTER TEST')]);
  });

  it('shows the settings of the printer, and asks with commands that move no tape', async ({ onTestFinished }) => {
    const { printed, openLaptop } = await setUp(onTestFinished);
    const { page } = await openLaptop();
    const sent = () => page.evaluate(() => (globalThis as unknown as { printer: SimulatedPrinter }).printer.sent);
    await page.getByRole('button', { name: 'Read the settings' }).click();
    const text = page.locator('.readings');
    await text.waitFor();
    const lines = (await text.innerText()).split('\n');
    expect(lines.slice(1, 4)).toEqual(['STATUS = 00', 'DETAILS = @@@@', 'MODEL = TX200']);
    expect(lines).toEqual(expect.arrayContaining(['SENSOR TYPE = GAP', 'LIMIT FEED = 2030', 'GAP SIZE = ']));
    expect(lines.at(-1)).toBe('END = OK');
    const commands = (await sent()).join('').replaceAll('\x1b!?', '').replaceAll('\x1b!S', '').trimEnd().split('\r\n');
    expect(commands.length).toBeGreaterThan(10);
    for (const command of commands) expect(command).toMatch(/^OUT "[A-Z ]+ = ";(GETSETTING\$\("[A-Z]+","[A-Z]+","[A-Z ]+"\)|"OK")$/);
    await page.getByText('The printer is ready.').waitFor();
    expect(printed).toHaveLength(0);
  });

  it('shortens the feed limit and puts it back, without moving tape', async ({ onTestFinished }) => {
    const { printed, openLaptop } = await setUp(onTestFinished);
    const { page } = await openLaptop();
    const changes = async () => {
      const sent = await page.evaluate(() => (globalThis as unknown as { printer: SimulatedPrinter }).printer.sent);
      return sent.filter((text) => text.startsWith('LIMITFEED'));
    };
    await page.getByText('The limit is 2030 dots (254 mm).').waitFor();
    await settle();
    expect(await changes()).toEqual([]);
    expect(await page.getByRole('button', { name: 'Put back' }).count()).toBe(0);

    await page.getByRole('button', { name: 'Shorten it to 240 dots (30 mm)' }).click();
    await page.getByText('The limit is 240 dots (30 mm). It was 2030 dots (254 mm).', { exact: true }).waitFor();
    expect(await changes()).toEqual(['LIMITFEED 240 dot\r\n']);
    await page.getByRole('button', { name: 'Put back 2030 dots (254 mm)' }).click();
    await page.getByText('The limit is 2030 dots (254 mm).').waitFor();
    expect(await changes()).toEqual(['LIMITFEED 240 dot\r\n', 'LIMITFEED 2030 dot\r\n']);

    await setPrinter(page, { isPluggedIn: false });
    await page.getByText('The printer is not connected.').waitFor();
    await setPrinter(page, { isPluggedIn: true });
    await page.getByText('The limit is 2030 dots (254 mm).').waitFor();
    await settle();
    expect(await changes()).toHaveLength(2);
    expect(printed).toHaveLength(0);
  });

  it('sets a short feed limit again when the printer has forgotten it', async ({ onTestFinished }) => {
    const { printed, openLaptop, openPhone } = await setUp(onTestFinished);
    const phone = await openPhone();
    const { page } = await openLaptop({ feedLimit: 1500 });
    await page.getByRole('button', { name: 'Shorten it to 240 dots' }).click();
    await page.getByText('It was 1500 dots (188 mm).').waitFor();
    await setPrinter(page, { isPluggedIn: false });
    await page.getByText('The printer is not connected.').waitFor();
    await setPrinter(page, { isPluggedIn: true, feedLimit: 1500 });
    await page.getByText('The printer had forgotten it, so this computer set it again.').waitFor();
    await page.getByText('The limit is 240 dots (30 mm).').waitFor();

    await page.reload();
    await page.getByText('The printer had forgotten it, so this computer set it again.').waitFor();
    await phone.send();
    await untilPrinted(printed, 1);
    await page.getByText('The printer is ready.').waitFor();
    await page.getByRole('button', { name: 'Put back 1500 dots (188 mm)' }).click();
    await page.getByText('The limit is 1500 dots (188 mm).').waitFor();
    expect(await page.getByRole('button', { name: 'Put back' }).count()).toBe(0);
  });

  it('leaves the feed limit alone when the printer does not tell it or does not take it', async ({ onTestFinished }) => {
    const { openContext } = await setUp(onTestFinished);
    const open = async (printer: Partial<SimulatedPrinter>) => {
      const page = await (await openContext(LAPTOP, printer)).newPage();
      await page.goto('/printer');
      await page.getByRole('button', { name: 'Connect the printer' }).click();
      return page;
    };
    const silent = await open({ tellsSettings: false });
    await silent.getByText('This printer does not tell its limit, so it cannot be changed here.').waitFor();
    expect(await silent.getByRole('button', { name: 'Shorten it' }).count()).toBe(0);
    await silent.getByText('The printer is ready.').waitFor();

    const stubborn = await open({ takesFeedLimit: false });
    const shorten = stubborn.getByRole('button', { name: 'Shorten it' });
    await shorten.waitFor();
    await setPrinter(stubborn, { fault: NO_RIBBON });
    await stubborn.getByText('There is no ribbon.').waitFor();
    expect(await shorten.isDisabled()).toBe(true);
    await setPrinter(stubborn, { fault: 0 });
    await shorten.click();
    await stubborn.getByText('The printer did not take the limit. It is 2030 dots').waitFor();
    expect(await stubborn.getByRole('button', { name: 'Put back' }).count()).toBe(0);
  });

  it('ends a pause of the printer, and does not ask a paused one for its settings', async ({ onTestFinished }) => {
    const { printed, openLaptop, openPhone } = await setUp(onTestFinished);
    const phone = await openPhone();
    const { page } = await openLaptop({ fault: PAUSED });
    await page.getByText('The printer is paused.', { exact: true }).waitFor();
    await phone.send();
    await page.getByRole('button', { name: 'Read the settings' }).click();
    await page.getByText('The printer tells its settings only when it is ready.').waitFor();
    expect(await page.locator('.readings').innerText()).toContain('STATUS = 10\nDETAILS = `@@@');
    expect(printed).toHaveLength(0);

    await page.getByRole('button', { name: 'Continue' }).click();
    await untilPrinted(printed, 1);
    await page.getByRole('button', { name: 'Read the settings again' }).click();
    await page.getByText('SENSOR TYPE = GAP').waitFor();
    expect(await page.locator('.readings').innerText()).toContain('STATUS = 10');
    expect(await page.getByRole('button', { name: 'Continue' }).count()).toBe(0);
  });
});
