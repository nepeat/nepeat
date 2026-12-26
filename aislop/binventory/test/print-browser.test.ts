import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { openDirectory } from '../src/server/directory.js';
import { saveLabelFont } from '../src/server/label-font.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { PICTURE_WIDTH } from '../src/shared/printing.js';
import { launchChromium } from './browser-app.js';
import { startApp } from './helpers.js';
import { readJobs, startPod } from './printing.js';
import { typeLikeScanner } from './scanner.js';
import { simulatePrinter, type SimulatedPrinter } from './usb-printer.js';

const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1440, height: 900 };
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
      codes: [{ text: `${pod.address}/${bin.code}`, ecLevel: 'H' }],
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

  it('can have only a QR code and a short code, which open the thing', async ({ onTestFinished }) => {
    const { running, pod, printed, openLaptop, openPhone } = await setUp(onTestFinished);
    for (const [code, name] of [['ITM-0001', 'Drill'], ['BIN-1234', 'Tote'], ['ITM-123456789', 'Lamp']] as const) {
      await running.db.run(
        'INSERT INTO things (code, type, name, portable, last_seen_at, created_at) VALUES (?, ?, ?, 1, 1, 1)',
        code,
        code.startsWith('BIN') ? 'bin' : 'asset',
        name,
      );
    }
    await openLaptop();
    const { page, send } = await openPhone();
    await page.getByText('42 mm, code only').click();
    const labels = [['ITM-0001', 'I1'], ['BIN-1234', 'B1234'], ['ITM-123456789', 'I123456789']] as const;
    for (const [index, [code, short]] of labels.entries()) {
      await page.goto(`/labels?codes=${code}`);
      await page.getByRole('img', { name: `Label for ${code}` }).waitFor();
      await send();
      await untilPrinted(printed, index + 1);
      const text = `${pod.address}/${short}`.toUpperCase();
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

    await page.goto('/scan');
    await page.getByPlaceholder('Code, name or serial').waitFor();
    await typeLikeScanner(page, 'B1234\n');
    await page.getByText('Nothing matches “B1234”.').waitFor();
    await page.getByText('Add it as an item').waitFor();
    await page.getByPlaceholder('Code, name or serial').fill('i1');
    await page.keyboard.press('Enter');
    await page.getByText('things match “i1”. Choose one.').waitFor();
    expect(await page.locator('.matches .row').first().innerText()).toContain('ITM-0001');
    expect(new URL(page.url()).pathname).toBe('/scan');
  });

  it('can write the short code in a private font', async ({ onTestFinished }) => {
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
    await phone.page.getByText(`${bin.code}: Failed.`).click();
    await phone.job.getByRole('button', { name: 'Print it again' }).click();
    await phone.job.getByText('Printed', { exact: true }).waitFor();
    expect(printed).toHaveLength(1);
  });
});

describe.concurrent('a computer that prints', () => {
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
    expect(lines).toEqual(expect.arrayContaining(['SENSOR TYPE = GAP', 'LIMIT FEED = 2032', 'GAP SIZE = ']));
    expect(lines.at(-1)).toBe('END = OK');
    const commands = (await sent()).join('').replaceAll('\x1b!?', '').replaceAll('\x1b!S', '').trimEnd().split('\r\n');
    expect(commands.length).toBeGreaterThan(10);
    for (const command of commands) expect(command).toMatch(/^OUT "[A-Z ]+ = ";(GETSETTING\$\("[A-Z]+","[A-Z]+","[A-Z ]+"\)|"OK")$/);
    await page.getByText('The printer is ready.').waitFor();
    expect(printed).toHaveLength(0);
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
