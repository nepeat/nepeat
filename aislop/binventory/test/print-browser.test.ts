import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Browser, BrowserContext, Locator, Page } from 'playwright-core';
import { beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { RANDOM_NAMES } from '../src/client/random-name.js';
import { createChooser } from '../src/client/scanning/aim.js';
import { readCodes } from '../src/client/scanning/read.js';
import { openDirectory } from '../src/server/directory.js';
import { saveLabelFont } from '../src/server/label-font.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import type { Overview, Thing } from '../src/shared/types.js';
import { drawnLabel, openChromium } from './browser-app.js';
import { shown, startApp, tagOf } from './helpers.js';
import { labelFor, queue500More, readJobs, startPod } from './printing.js';
import { flatLabel, onBin, onPole } from './label-camera.js';
import { typeLikeScanner } from './scanner.js';
import { simulatePrinter, type SimulatedPrinter } from './usb-printer.js';

const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1440, height: 900 };
const CLOSED = { width: 382, height: 580 };
const OPEN_ON_ITS_SIDE = { width: 951, height: 585 };
const NO_RIBBON = 0x08;
const PAUSED = 0x10;

const site = inject('site');
let browser: Browser;

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

beforeAll(async () => {
  const wasm = createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm');
  await prepareZXingModule({
    overrides: { wasmBinary: new Uint8Array(readFileSync(wasm)).buffer },
    fireImmediately: true,
  });
  browser = await openChromium();
});

it('previews and queues custom copies, then reprints one or several confirmed jobs', async ({ onTestFinished }) => {
  const { running, openContext, bin } = await setUp(onTestFinished);
  const page = await (await openContext(CLOSED)).newPage();
  await page.goto('/labels');
  await page.getByText('Custom', { exact: true }).click();
  await page.getByRole('radio', { name: /^Small/ }).check();
  await page.getByLabel('Heading', { exact: true }).fill('工具');
  const text = page.getByLabel('Text', { exact: true });
  await text.fill('Schlüssel');
  const first = await drawnLabel(page);
  await page.setViewportSize({ width: 382, height: 318 });
  await page.getByPlaceholder('Link or text').fill('https://example.org');
  expect(await drawnLabel(page)).not.toBe(first);
  expect(await page.evaluate('document.body.scrollWidth')).toBeLessThanOrEqual(CLOSED.width);
  await text.fill('W'.repeat(400));
  await page.getByText(/Text is too long/).waitFor();
  const send = page.getByRole('button', { name: /^Send \d+ label/ });
  expect(await send.isDisabled()).toBe(true);
  await text.fill('钥匙');
  await page.getByRole('button', { name: 'More Copies' }).click();
  await send.click();
  await page.getByText(/Sent 2 labels to/).waitFor();
  expect(await readJobs(running)).toMatchObject([{ length: 30 }, { length: 30 }]);
  await running.send('POST', '/api/print/jobs', labelFor(bin.id, 100));
  await running.db.run("UPDATE print_jobs SET state = 'printed', picture = ''");
  await page.setViewportSize(LAPTOP);
  await page.getByText('Reprint', { exact: true }).click();
  const rows = page.locator('.reprint-row');
  await rows.first().getByRole('button').click();
  await page.getByText(/Sent 1 label to/).waitFor();
  await rows.first().getByRole('checkbox').check();
  await rows.nth(1).getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Reprint 2 labels' }).click();
  await expect.poll(async () => (await readJobs(running)).length).toBe(6);
  expect(await running.db.all('SELECT length FROM print_jobs WHERE id > 3 ORDER BY id')).toEqual([{ length: 100 }, { length: 100 }, { length: 30 }]);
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
      await page.getByText('Connected for other devices.').waitFor();
      return { context, page };
    },
    openPhone: async () => {
      const page = await (await openContext(PHONE)).newPage();
      await page.goto(`/labels?codes=${bin.code}`);
      return {
        page,
        status: page.locator('.printer-select [role="status"]'),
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
  const flat = flatLabel(label);
  const { data, width: height, height: width } = flat;
  let edge = width;
  for (let dot = 0; dot < width * height; dot++) {
    if (data[dot * 4] !== 0) continue;
    const [x, y] = [dot % height, Math.floor(dot / height)];
    edge = Math.min(edge, x, y, height - 1 - x, width - 1 - y);
  }
  const codes = await readBarcodes(flat as Parameters<typeof readBarcodes>[0], { formats: ['QRCode'] });
  return { height, edge, codes: codes.map(({ text, ecLevel, version }) => ({ text, ecLevel, version })) };
}

describe.concurrent('a label sent from a phone', () => {
  it('uses the household setting in the item dialog and queue, with independent overrides', async ({ expect, onTestFinished }) => {
    const { running, openContext } = await setUp(onTestFinished);
    const serialNumber = 'Test1234567890aBcD';
    const item = await running.add({ name: 'Pocket SSD', serialNumber });
    const page = await (await openContext(CLOSED)).newPage();
    const radio = (name: string) => page.getByRole('radio', { name, exact: true });
    await page.goto('/printer');
    const saved = page.waitForResponse((response) => response.url().includes('/api/print/item-label'));
    await radio('ID').check();
    expect((await saved).status()).toBe(204);
    await page.goto(`/${item.code}`);
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    await radio('ID').waitFor();
    expect(await radio('ID').isChecked()).toBe(true);
    const before = await drawnLabel(page);
    await radio('Serial number').check();
    await expect.poll(() => drawnLabel(page)).not.toBe(before);
    await page.getByRole('button', { name: 'Send, to print later' }).click();
    await expect.poll(() => readJobs(running)).toMatchObject([{ labelSerial: serialNumber }]);
    await page.goto(`/labels?codes=${item.code}`);
    await page.getByRole('radio', { name: /^Small/ }).check();
    expect(await radio('ID').isChecked()).toBe(true);
    const id = await drawnLabel(page);
    await radio('Serial number').check();
    await expect.poll(() => drawnLabel(page)).not.toBe(id);
    await page.getByRole('button', { name: /^Send 1 label/ }).click();
    await expect.poll(() => readJobs(running)).toMatchObject([{ labelSerial: serialNumber }, { labelSerial: serialNumber }]);
  });

  it('draws the slot to scale on a Big label with or without stock', async ({ onTestFinished }) => {
    const { running, openContext, printed, openLaptop, pod } = await setUp(onTestFinished);
    const page = await (await openContext(CLOSED)).newPage();
    const split = { axis: 'across' as const, cuts: [2] };
    const box = await running.add({ type: 'bin', name: 'Long parent name '.repeat(8), split });
    const [left] = (await running.detail(box.id)).contents;
    const stock = await running.add({ type: 'consumable', name: 'Clips', parent: left!.id });
    await openLaptop();
    const send = async (thing: Thing, partner?: Thing) => {
      await page.goto(`/labels?codes=${thing.code}`);
      if (partner) await page.getByRole('combobox', { name: 'Label kind' }).selectOption(partner.id);
      const count = printed.length;
      await page.getByRole('button', { name: 'Send 1 label to the printer' }).click();
      await untilPrinted(printed, count + 1);
      const label = printed[count]!;
      const flat = flatLabel(label);
      if (partner) {
        expect(flat.data.indexOf(0)).toBeGreaterThanOrEqual(36 * flat.width * 4);
        expect(flat.data.lastIndexOf(0)).toBeLessThan(364 * flat.width * 4);
      }
      const { codes } = await readLabel(label);
      const wanted = partner ? [thing, partner] : [thing];
      expect(codes.map(({ text }) => text).sort()).toEqual(wanted.map(({ code }) => `${pod.address}/${code}`.toUpperCase()).sort());
      expect(codes.every(({ ecLevel }) => ecLevel === (partner ? 'H' : 'M'))).toBe(true);
      return flat;
    };
    await send(left!);
    const paired = await send(stock, left!);
    expect(Buffer.from((await send(left!, stock)).data).equals(Buffer.from(paired.data))).toBe(true);
    const ink = (x: number, y: number) => paired.data[(y * paired.width + x) * 4] === 0;
    const start = Array.from({ length: paired.width / 2 }, (_, x) => x).find((x) => ink(x, 300))!;
    expect([10, 30, 50].map((offset) => ink(start + offset, 330))).toEqual([true, false, false]);
    const match = await running.add({ type: 'consumable', name: left!.name.toLowerCase(), parent: left!.id });
    const shared = await send(left!, match);
    expect(shared.data[4 * (296 * shared.width + shared.width / 2)]).toBe(255);
    const map = shared.data.indexOf(0, 300 * shared.width * 4) / 4;
    expect([10, 30, 50].map((x) => shared.data[4 * (map + x + 30 * shared.width)])).toEqual([0, 255, 255]);
    const deep = await running.add({ type: 'bin', name: 'Parts', split: { axis: 'deep', cuts: [2, 4] } });
    const [front] = (await running.detail(deep.id)).contents;
    const tape = await running.add({ type: 'consumable', name: 'Tape', parent: front!.id });
    const second = await send(front!, tape);
    const row = second.data.indexOf(0, 300 * second.width * 4) / 4 + 30;
    expect([10, 30, 50].map((y) => second.data[4 * (row + y * second.width)])).toEqual([255, 255, 0]);
  });

  it('reads the Pole QR and barcode on a 25 mm tube', { concurrent: false }, async ({ onTestFinished }) => {
    const { running, openContext, openLaptop, printed } = await setUp(onTestFinished);
    const id = 'q6r4pj'.padEnd(26, 'c');
    await running.db.run(
      `INSERT INTO things (id, type, name, portable, last_seen_at, created_at)
       VALUES (?, 'location', 'Studio rack', 0, 1, 1)`, id,
    );
    const page = await (await openContext(CLOSED)).newPage();
    const url = 'https://gear.example.org';
    await page.route('**/api/session', (route) => route.fulfill({ json: { publicUrl: url, name: 'Demo' } }));
    await page.goto('/labels?codes=loc-q6r4pj');
    const kind = page.getByRole('combobox', { name: 'Label kind' });
    expect(await kind.inputValue()).toBe('');
    await page.getByRole('radio', { name: /^Small/ }).check();
    await kind.selectOption('pole');
    expect(await page.getByRole('group', { name: 'Size' }).getByRole('radio').count()).toBe(1);
    expect(await page.getByRole('radio', { name: /^Big/ }).isChecked()).toBe(true);
    await page.getByRole('img', { name: 'Pole label for loc-q6r4pj' }).waitFor();
    await page.getByRole('button', { name: /^Send 1 label/ }).click();
    await page.locator('.job').getByText('Pole: Waiting').waitFor();
    const [job] = await readJobs(running);
    expect(job).toMatchObject({ pole: true, thing: { id }, length: 100 });
    await running.db.run("UPDATE print_jobs SET state = 'failed', problem = 'Tape' WHERE id = ?", job!.id);
    await page.reload();
    await page.getByRole('button', { name: 'Print it again' }).click();
    await openLaptop();
    await untilPrinted(printed, 1);
    const flat = flatLabel(printed[0]!);
    const code = 'LOC-Q6R4PJ';
    const address = `${url.toUpperCase()}/${code}`;
    const symbols = await readBarcodes(flat as Parameters<typeof readBarcodes>[0], { formats: ['QRCode', 'Code128'] });
    expect(symbols.filter(({ text, ecLevel }) => text === address && ecLevel === 'M')).toHaveLength(3);
    expect(symbols.some((s) => s.format === 'Code128' && s.text === code)).toBe(true);
    for (const angle of [-1.16, 0, 1.16]) {
      const qr = await readCodes(onPole(flat, angle, 1280, 150, 0.55, 0.18, 78));
      expect(qr.map(({ raw }) => raw)).toContain(address);
      const barcode = await readCodes(onPole(flat, angle, 1280, 150, 0.55, 0.18));
      expect(barcode.map(({ raw }) => raw)).toContain(code);
    }
  });

  it('reads both halves of a shared label, also after trimming, bending and glare', { concurrent: false }, async ({ onTestFinished }) => {
    const { running, openContext, printed, openLaptop } = await setUp(onTestFinished);
    const bin = '7x4j8v'.padEnd(26, 'd');
    const item = 'a5r8pz'.padEnd(26, 'd');
    await running.db.run(
      `INSERT INTO things (id, type, name, parent_id, quantity, portable, last_seen_at, created_at)
       VALUES (?, 'bin', ?, NULL, NULL, 1, 1, 1), (?, 'consumable', ?, ?, 8, 1, 1, 1)`,
      bin, 'Cold weather camping equipment', item, 'Waterproof storm matches for camping '.repeat(5), bin,
    );
    const url = 'https://gear.example.org';
    const page = await (await openContext(CLOSED)).newPage();
    await page.route('**/api/session', (route) => route.fulfill({ json: { publicUrl: url, name: 'Demo' } }));
    await page.goto('/itm-a5r8pz');
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('radio', { name: /^Small/ }).check();
    await dialog.getByRole('combobox', { name: 'Label kind' }).selectOption(bin);
    await dialog.getByRole('img', { name: 'Label for bin-7x4j8v and itm-a5r8pz' }).waitFor();
    await dialog.getByRole('button', { name: 'Send, to print later' }).click();
    await dialog.getByText('Big label: Waiting').waitFor();
    const [job] = await readJobs(running);
    expect(job).toMatchObject({ thing: { id: bin }, consumable: { id: item }, length: 100 });
    await running.db.run("UPDATE print_jobs SET state = 'failed', problem = 'Tape' WHERE id = ?", job!.id);
    await page.goto('/bin-7x4j8v');
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    await dialog.getByRole('button', { name: 'Print it again' }).click();
    await openLaptop();
    await untilPrinted(printed, 1);
    const label = printed[0]!;
    const expected = ['BIN-7X4J8V', 'ITM-A5R8PZ'].map((code) => `${url.toUpperCase()}/${code}`);
    const { height, codes } = await readLabel(label);
    expect(height).toBe(800);
    expect(codes.map(({ text }) => text).sort()).toEqual(expected);
    expect(codes.map(({ ecLevel }) => ecLevel)).toEqual(['H', 'H']);
    const flat = flatLabel(label);
    expect(flat.data.indexOf(0)).toBeGreaterThanOrEqual(36 * flat.width * 4);
    expect(flat.data.lastIndexOf(0)).toBeLessThan(364 * flat.width * 4);
    for (const [i, want] of expected.entries()) {
      for (const bent of [false, true]) {
        const frame = onBin(flat, i, bent);
        const found = await readCodes(frame);
        expect(found.map(({ raw }) => raw).sort(), `aim ${i}, bent ${bent}`).toEqual(expected);
        expect(createChooser()(found, frame.width, frame.height, 0)).toMatchObject({ isNew: true, picked: { raw: want } });
      }
    }
  });

  it('chooses one item for a bin in the queue, removes and restores the pair, and counts one piece of tape', async ({ onTestFinished }) => {
    const { running, bin, openPhone } = await setUp(onTestFinished);
    const first = await running.add({ type: 'consumable', name: 'Nuts', parent: bin.id });
    const second = await running.add({ type: 'consumable', name: 'Bolts', parent: bin.id });
    const { page, send, job } = await openPhone();
    await page.goto(`/labels?codes=${bin.code},${first.code}`);
    const share = page.getByRole('combobox', { name: 'Label kind' }).first();
    await share.selectOption(first.id);
    await page.getByRole('img', { name: `Label for ${bin.code} and ${first.code}` }).waitFor();
    expect(await page.locator('.labels canvas').count()).toBe(1);
    await share.selectOption(second.id);
    await page.getByRole('button', { name: /Do not print the label/ }).click();
    await page.getByRole('button', { name: 'Undo' }).click();
    await page.getByRole('img', { name: `Label for ${bin.code} and ${second.code}` }).waitFor();
    await page.getByText('About 10 cm').waitFor();
    await send();
    await job.getByText(/Bolts/).waitFor();
    expect(await job.innerText()).toContain(bin.name);
    const small = page.getByRole('radio', { name: /^Small/ });
    expect(await small.count()).toBe(0);
    await share.selectOption('');
    await small.check();
    await page.getByRole('img', { name: `Label for ${bin.code}`, exact: true }).waitFor();
    await share.selectOption(second.id);
    await page.getByRole('img', { name: `Label for ${bin.code} and ${second.code}` }).waitFor();
    expect(await small.count()).toBe(0);
    await share.selectOption('');
    expect(await small.isChecked()).toBe(true);
  });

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
    const crate = await running.add({ type: 'bin', name: 'Crate' });
    const { page } = await openPhone();
    await page.getByRole('button', { name: /^Send 1 label/ }).waitFor();
    await page.route('**/api/scan*', (route) => route.abort());
    await page.getByPlaceholder('Code or name to label').fill(crate.code);
    await page.keyboard.press('Enter');
    await page.waitForURL(`**/labels?codes=*,${crate.code}`);
    await page.getByText('No connection.').waitFor();
    expect(await page.getByRole('button', { name: /^Send \d+ label/ }).count()).toBe(0);
    expect(await page.locator('.labels').count()).toBe(0);
  });

  it('stops when the queue fills and sends just the rest on retry', async ({ onTestFinished }) => {
    const { running, bin, openPhone } = await setUp(onTestFinished);
    const second = await running.add({ type: 'bin', name: 'Pencils' });
    await running.send('POST', '/api/print/jobs', labelFor(bin.id, 42));
    await queue500More(running, (await readJobs(running))[0]!.id);
    await running.db.run("UPDATE print_jobs SET state = 'printed' WHERE request IN ('batch-1', 'batch-2')");
    const { page } = await openPhone();
    await page.goto(`/labels?codes=${bin.code},${second.code}`);
    const send = page.getByRole('button', { name: /^Send 2 labels/ });
    const response = page.waitForResponse((r) => r.url().endsWith('/api/print/jobs') && r.request().postDataJSON().thing === second.id);
    await send.click();
    expect((await response).status()).toBe(409);
    await page.getByRole('alert').filter({ hasText: '500 labels are waiting' }).waitFor();
    await page.getByText(/1 label left/).waitFor();
    await running.db.run("UPDATE print_jobs SET state = 'printed' WHERE request = 'batch-3'");
    await send.click();
    await send.waitFor();
    const latest = await running.db.all('SELECT thing_id FROM print_jobs ORDER BY id DESC LIMIT 2');
    expect(latest).toEqual([{ thing_id: second.id }, { thing_id: bin.id }]);
    expect(await running.db.first('SELECT count(*) AS n FROM print_jobs')).toEqual({ n: 503 });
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
    const repeat = page.getByRole('dialog', { name: 'Send another copy?' });
    await repeat.getByText(/Just sent 2 labels/).waitFor();
    await page.keyboard.press('Escape');
    await repeat.waitFor({ state: 'detached' });
    expect(await queued()).toEqual([second.code, bin.code]);
    await send.click();
    await repeat.getByRole('button', { name: 'Send again' }).click();
    await send.waitFor();
    expect(await queued()).toEqual([second.code, bin.code, second.code, bin.code]);
  });

  it('keeps sending and tracking both labels in this tab when saving the job numbers fails', async ({ onTestFinished }) => {
    const { bin, running, openPhone, states } = await setUp(onTestFinished);
    const second = await running.add({ type: 'bin', name: 'Crate' });
    const { page } = await openPhone();
    await page.addInitScript(() => {
      const save = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'sent-labels') throw new DOMException('Storage is full', 'QuotaExceededError');
        save.call(this, key, value);
      };
    });
    await page.goto(`/labels?codes=${bin.code},${second.code}`);
    const send = page.getByRole('button', { name: /^Send 2 labels/ });
    await send.click();
    await send.waitFor();
    expect(await states()).toEqual(['waiting', 'waiting']);
    await page.getByRole('link', { name: 'Places' }).click();
    await running.db.run("UPDATE print_jobs SET state = 'failed', problem = 'Out of tape' WHERE thing_id = ?", bin.id);
    await page.getByText(`${shown(bin)}: Failed. Out of tape`).waitFor();
    await running.db.run("UPDATE print_jobs SET state = 'cancelled' WHERE thing_id = ?", bin.id);
    await running.db.run("UPDATE print_jobs SET state = 'failed', problem = 'Out of tape' WHERE thing_id = ?", second.id);
    await page.getByText(`${shown(second)}: Failed. Out of tape`).waitFor();
  });

  it('keeps unfinished jobs above the folded history on both printing pages', async ({ onTestFinished }) => {
    const { running, bin, openPhone } = await setUp(onTestFinished);
    const pending = await running.add({ type: 'bin', name: 'Waiting crate' });
    const failed = await running.add({ type: 'bin', name: 'Failed crate' });
    for (const thing of [failed, pending, bin, bin, bin, bin, bin]) {
      await running.send('POST', '/api/print/jobs', labelFor(thing.id, 42));
    }
    await running.db.run("UPDATE print_jobs SET state = 'failed', problem = 'Tape' WHERE thing_id = ?", failed.id);
    await running.db.run("UPDATE print_jobs SET state = 'printed' WHERE thing_id = ?", bin.id);
    const { page } = await openPhone();
    for (const path of ['/labels', '/printer']) {
      await page.goto(path);
      const jobs = page.locator('.job');
      const more = page.getByRole('button', { name: 'Show 2 more' });
      await more.waitFor();
      expect(await jobs.count()).toBe(5);
      expect(await jobs.first().innerText()).toContain('Failed crate');
      expect(await jobs.nth(1).innerText()).toContain('Waiting crate');
      await more.press('Enter');
      expect(await jobs.count()).toBe(7);
      await page.getByRole('button', { name: 'Show fewer' }).click();
      expect(await jobs.count()).toBe(5);
    }
  });

  it('cancels all 501 waiting labels, including the one outside the recent jobs', async ({ onTestFinished }) => {
    const { bin, running, openPhone } = await setUp(onTestFinished);
    await running.send('POST', '/api/print/jobs', labelFor(bin.id, 42));
    await queue500More(running, (await readJobs(running))[0]!.id);
    await running.db.run('UPDATE print_jobs SET asked_at = asked_at - 3600000');
    const { page } = await openPhone();
    await page.getByRole('button', { name: /Sent: 501 never printed/ }).waitFor();
    await page.getByRole('button', { name: 'Print all 501 old ones' }).click();
    await page.getByRole('button', { name: 'Print it now' }).first().waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Cancel all 501 that wait' }).click();
    await page.getByRole('button', { name: /^Cancel/ }).first().waitFor({ state: 'detached' });
    expect(await running.db.all('SELECT DISTINCT state, attempt FROM print_jobs')).toEqual([
      { state: 'cancelled', attempt: 2 },
    ]);
  });

  it('prints on the computer that has the printer', async ({ onTestFinished }) => {
    const { running, pod, bin, printed, openLaptop, openPhone } = await setUp(onTestFinished);
    const phone = await openPhone();
    await phone.status.getByText('No computer online.').waitFor();
    const laptop = await openLaptop({ printsFor: 2_500 });
    await phone.status.locator('.printer-ready').waitFor();
    await phone.send();
    await phone.job.getByText('Printing on').waitFor();
    await phone.job.getByText('Printed', { exact: true }).waitFor();

    expect(printed).toHaveLength(1);
    expect(await readLabel(printed[0]!)).toMatchObject({
      height: 800,
      codes: [{ text: `${pod.address}/${bin.code}`.toUpperCase(), ecLevel: 'M' }],
    });
    await laptop.page.goto('/');
    await phone.page.getByRole('radio', { name: /^Small/ }).check();
    await phone.send();
    const corner = laptop.page.locator('.corner a[href="/printer"]');
    await corner.filter({ hasText: 'Label printer: printing' }).waitFor();
    await untilPrinted(printed, 2);
    await corner.waitFor({ state: 'detached' });
    expect((await readLabel(printed[1]!)).height).toBe(240);

    await running.send('PATCH', `/api/things/${bin.code}`, { name: 'Tarps' });
    await phone.page.reload();
    await phone.page.getByRole('img', { name: `Label for ${bin.code}` }).waitFor();
    await phone.send();
    await untilPrinted(printed, 3);
    expect(printed[2]!.equals(printed[1]!)).toBe(false);
  });

  it('uses the flat format instead of a saved 42 mm choice and opens the thing by its code', async ({ onTestFinished }) => {
    const { running, pod, printed, openLaptop, openPhone } = await setUp(onTestFinished);
    // These letters reach the furthest down.
    await running.db.run(
      "INSERT INTO things (id, type, name, portable, last_seen_at, created_at) VALUES (?, 'bin', 'Tote', 1, 1, 1)",
      'gjpqy2'.padEnd(26, 'a'),
    );
    const things = [await running.thing('bin-gjpqy2'), await running.add({ type: 'location', name: 'Hall' }), await running.add({ name: 'Drill' })];
    await openLaptop();
    const { page, send } = await openPhone();
    await page.evaluate(`localStorage.setItem('label-printer', JSON.stringify({ length: 42 }))`);
    for (const [index, { code }] of things.entries()) {
      await page.goto(`/labels?codes=${code}`);
      await page.getByRole('img', { name: `Label for ${code}` }).waitFor();
      expect(await page.getByRole('radio', { name: /^Small/ }).isChecked()).toBe(true);
      expect(await page.getByRole('group', { name: 'Size' }).innerText()).not.toContain('42');
      await send();
      await untilPrinted(printed, index + 1);
      const text = `${pod.address}/${code}`.toUpperCase();
      const tape = await readLabel(printed[index]!);
      expect(tape.edge).toBe(0);
      expect(tape).toMatchObject({ height: 240, codes: [{ text, ecLevel: 'M', version: '2' }] });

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
    const [standard, custom] = await Promise.all(printed.map(readLabel));
    expect(custom!.codes).toEqual(standard!.codes);
    expect(custom!.height).toBe(standard!.height);
    expect(custom!.edge).toBe(standard!.edge);
  });

  it('prints in the private font again after it did not arrive once', async ({ onTestFinished }) => {
    const { running, bin, printed, openLaptop, openPhone } = await setUp(onTestFinished);
    const other = '@fontsource/barlow-semi-condensed/files/barlow-semi-condensed-latin-700-italic.woff2';
    await saveLabelFont(openDirectory(running.directory), new Uint8Array(readFileSync(createRequire(import.meta.url).resolve(other))));
    await openLaptop();
    const { page, send } = await openPhone();
    const hasPrivateFont = () => page.evaluate<boolean>(`[...document.fonts].some(face => face.family === 'Label code' && face.status === 'loaded')`);
    await drawnLabel(page);
    expect(await hasPrivateFont()).toBe(true);
    await send();
    await untilPrinted(printed, 1);
    const url = '**/api/print/font*';
    let requests = 0;
    await page.route(url, (route) => requests++ ? route.continue() : route.fulfill({ status: 500 }));
    const failed = page.waitForResponse(url);
    await page.reload();
    await page.getByRole('img', { name: `Label for ${bin.code}` }).waitFor();
    expect((await failed).status()).toBe(500);
    await drawnLabel(page);
    await send();
    await untilPrinted(printed, 2);
    expect(requests).toBeGreaterThanOrEqual(2);
    expect(await hasPrivateFont()).toBe(true);
    expect(printed[1]!.equals(printed[0]!)).toBe(true);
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

  it('goes straight to a failed label from the printer page, including with the keyboard', async ({ onTestFinished }) => {
    const { running, bin, openContext } = await setUp(onTestFinished);
    await running.send('POST', '/api/print/jobs', labelFor(bin.id));
    await running.db.run("UPDATE print_jobs SET state = 'failed', problem = 'Tape'");
    const page = await (await openContext(CLOSED)).newPage();
    await page.goto('/printer');
    const link = page.getByRole('button', { name: 'Sent: 1 failed' });
    await link.press('Enter');
    const failed = page.getByText('Failed. Tape');
    const box = (await failed.boundingBox())!;
    expect(box.y).toBeGreaterThan(0);
    expect(box.y + box.height).toBeLessThan((await page.locator('.tabs').boundingBox())!.y);
    await page.keyboard.press('Tab');
    expect(await page.locator('button:focus').innerText()).toBe('Print it again');
    await page.getByRole('button', { name: 'Forget it' }).click();
    await link.waitFor({ state: 'detached' });
  });

  it('shows a fault of the printer, and prints when it is fixed', async ({ onTestFinished }) => {
    const { printed, states, openLaptop, openPhone } = await setUp(onTestFinished);
    const phone = await openPhone();
    const laptop = await openLaptop();
    await setPrinter(laptop.page, { fault: NO_RIBBON });
    await phone.status.getByText('No ribbon. Labels will wait.').waitFor();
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
    await phone.status.locator('.printer-ready').waitFor();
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

  it('previews a flat label in Add and sends the same 400 by 240 dots to the printer', async ({ onTestFinished }) => {
    const { openContext, openLaptop, running, printed, pod } = await setUp(onTestFinished);
    await openLaptop({ printsFor: 300 });
    const page = await (await openContext(CLOSED)).newPage();
    await page.goto('/new?as=portable+bin');
    await nameOf(page).fill('Sponges');
    await printIt(page).check();
    const design = page.getByRole('combobox', { name: 'Label kind' });
    await design.selectOption('pole');
    expect(await page.getByRole('radio', { name: /^Small/ }).count()).toBe(0);
    await design.selectOption('');
    await page.getByRole('radio', { name: /^Small/ }).check();
    await page.getByRole('img', { name: 'Label for bin-example' }).waitFor();
    expect(await page.getByRole('img', { name: 'Fold at 8 mm' }).count()).toBe(0);
    const size = () => page.locator('canvas').evaluate((node) => [node.getAttribute('width'), node.getAttribute('height')]);
    expect(await size()).toEqual(['400', '240']);
    await save(page);
    await untilPrinted(printed, 1);
    const { code } = await running.newest();
    const job = printed[0]!.toString('latin1');
    const header = 'BITMAP 29,5,50,235,0,';
    const start = job.indexOf(header) + header.length;
    expect(start).toBeGreaterThan(header.length);
    expect(job.slice(start + 235 * 50)).toBe('\r\nPRINT 1,1\r\n');
    expect(job.slice(start, start + 6 * 50)).toBe('\x00'.repeat(6 * 50));
    expect(job).toContain('BAR 29,0,400,5\r\nBAR 21,0,8,51\r\nBAR 429,0,8,51\r\nBITMAP');
    const data = new Uint8ClampedArray(400 * 240 * 4).fill(255);
    for (let dot = 0; dot < 400 * 235; dot++) {
      if (!(printed[0]![start + (dot >> 3)]! & (0x80 >> (dot & 7)))) data.fill(0, dot * 4, dot * 4 + 3);
    }
    expect((await readCodes({ data, width: 400, height: 240 })).map(({ raw }) => raw)).toContain(`${pod.address}/${code}`.toUpperCase());
    await page.goto(`/labels?codes=${code}`);
    await page.getByRole('img', { name: `Label for ${code}` }).waitFor();
    expect(await size()).toEqual(['200', '120']);
    await page.goto(`/${code}`);
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    await page.getByRole('img', { name: `Label for ${code}` }).waitFor();
    expect(await size()).toEqual(['400', '240']);
    await drawnLabel(page);
    const bytes = await page.evaluate<string>(`(() => {
      const data = document.querySelector('canvas').getContext('2d').getImageData(0, 0, 400, 240).data;
      const bits = new Uint8Array(12000);
      for (let i = 0; i < data.length; i += 4) if (data[i]) bits[i >> 5] |= 128 >> ((i >> 2) % 8);
      return btoa(String.fromCharCode(...bits));
    })()`);
    expect(Buffer.from(bytes, 'base64').subarray(0, 235 * 50).equals(printed[0]!.subarray(start, start + 235 * 50))).toBe(true);
  });

  it('offers Pole or a shared bin label for a new consumable and replaces the example when saving', async ({ expect, onTestFinished }) => {
    const { bin, running, openContext } = await setUp(onTestFinished);
    const page = await (await openContext(CLOSED)).newPage();
    await page.goto(`/new?in=${bin.code}&as=consumable`);
    await nameOf(page).fill('Cable ties');
    await printIt(page).check();
    const design = page.getByRole('combobox', { name: 'Label kind' });
    await design.selectOption('pole');
    await page.getByRole('img', { name: 'Pole label for itm-example' }).waitFor();
    await design.selectOption(bin.id);
    await page.getByRole('img', { name: `Label for ${bin.code} and itm-example` }).waitFor();
    await save(page);
    await page.waitForURL(/\/itm-/);
    const item = await running.newest();
    await expect.poll(() => readJobs(running)).toMatchObject([{ thing: { id: bin.id }, consumable: { id: item.id } }]);
  });

  it('updates the printer in an open Add form without submitting or changing the selection', async ({ onTestFinished }) => {
    const { openLaptop, openContext, states } = await setUp(onTestFinished);
    const page = await (await openContext(CLOSED)).newPage();
    await page.goto('/new?as=portable+bin');
    await nameOf(page).fill('Tripods');
    await printIt(page).check();
    const choice = page.getByRole('combobox', { name: 'Printer', exact: true });
    await page.getByText('No computer online.').waitFor();
    expect(await choice.inputValue()).toBe('1');
    const laptop = await openLaptop({ fault: NO_RIBBON });
    await page.getByText('No ribbon. Labels will wait.').waitFor();
    await setPrinter(laptop.page, { fault: 0 });
    await page.locator('.printer-select .printer-ready').waitFor();
    expect(await page.locator('.printer-hint').count()).toBe(0);
    expect(await choice.inputValue()).toBe('1');
    expect(await nameOf(page).inputValue()).toBe('Tripods');
    expect(await states()).toEqual([]);
  });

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
    await page.getByRole('img', { name: 'Label for bin-example' }).waitFor();
    expect(await page.getByText(/The real code is made on saving/).count()).toBe(0);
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
    await page.getByRole('img', { name: 'Label for itm-example' }).waitFor();
    const seen = new Set<string>();
    const steps = [
      () => nameOf(page).fill('Lamp'),
      () => page.getByRole('textbox', { name: 'Asset tag' }).fill('HOME-7'),
      () => page.getByRole('radio', { name: /^Small/ }).check(),
      async () => {
        await kind(page, 'Consumable').click();
        await printIt(page).check();
        await nameOf(page).fill('Bulbs');
      },
    ];
    for (const step of steps) {
      seen.add(await drawnLabel(page));
      await step();
      await until(async () => expect(seen).not.toContain(await drawnLabel(page)));
    }

    await kind(page, 'Location').click();
    expect([await printIt(page).isChecked(), await page.locator('canvas').count()]).toEqual([false, 0]);
    await page.goto('/new?as=asset');
    await page.getByRole('img', { name: 'Label for itm-example' }).waitFor();
    expect(await page.getByRole('radio', { name: /^Small/ }).isChecked()).toBe(true);
    await kind(page, 'Bin').click();
    expect(await printIt(page).isChecked()).toBe(false);
  });
});

describe.concurrent('the print dialog of a thing', () => {
  const dialogOf = (page: Page) => page.getByRole('dialog', { name: 'Print the label' });
  const isFocused = (part: Locator) => part.evaluate((node) => node === node.ownerDocument.activeElement);

  it('queues the Small preview even when the font changes before sending', async ({ onTestFinished }) => {
    const { running, bin, openContext } = await setUp(onTestFinished);
    const page = await (await openContext(CLOSED)).newPage();
    await page.goto(`/${bin.code}`);
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    const dialog = dialogOf(page);
    await dialog.getByRole('radio', { name: /^Small/ }).check();
    await drawnLabel(page);
    const preview = await page.evaluate<string>(`(() => {
      const data = document.querySelector('canvas.label-preview').getContext('2d').getImageData(0, 0, 400, 240).data;
      const bits = new Uint8Array(12000);
      for (let i = 0; i < data.length; i += 4) if (data[i]) bits[i >> 5] |= 128 >> ((i >> 2) % 8);
      return btoa(String.fromCharCode(...bits));
    })()`);
    const other = '@fontsource/barlow-semi-condensed/files/barlow-semi-condensed-latin-700-italic.woff2';
    await saveLabelFont(openDirectory(running.directory), new Uint8Array(readFileSync(createRequire(import.meta.url).resolve(other))));
    const job = page.waitForRequest('**/api/print/jobs');
    await dialog.getByRole('button', { name: 'Send, to print later' }).click();
    expect((await job).postDataJSON().picture === preview).toBe(true);
  });

  it('checks before sending the same label twice but not after changing the size', async ({ onTestFinished }) => {
    const { bin, openContext, states } = await setUp(onTestFinished);
    const page = await (await openContext(CLOSED)).newPage();
    await page.goto(`/${bin.code}`);
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    const dialog = dialogOf(page);
    const send = dialog.getByRole('button', { name: 'Send, to print later' });
    await send.click();
    await dialog.getByText(/Big label: Waiting/).waitFor();
    await send.press('Enter');
    const again = page.getByRole('dialog', { name: 'Send another copy?' });
    await again.getByText(/Just sent 1 label/).waitFor();
    await page.keyboard.press('Enter');
    await again.getByRole('button', { name: 'Cancel' }).click();
    expect(await states()).toEqual(['waiting']);
    await dialog.getByRole('radio', { name: /^Small/ }).check();
    await send.click();
    await dialog.getByText(/Small label: Waiting/).waitFor();
    expect(await states()).toEqual(['waiting', 'waiting']);
  });

  it('keeps the submitted size selected while a send is in flight', async ({ onTestFinished }) => {
    const { bin, openContext } = await setUp(onTestFinished);
    const page = await (await openContext(PHONE)).newPage();
    const release = Promise.withResolvers<void>();
    await page.route('**/api/print/jobs', async (route) => {
      await release.promise;
      await route.continue();
    });
    await page.goto(`/${bin.code}`);
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    const dialog = dialogOf(page);
    await dialog.getByRole('button', { name: 'Send, to print later' }).click();
    await dialog.getByRole('button', { name: 'Sending…' }).waitFor();
    const small = dialog.getByText('Small 30 mm', { exact: true });
    const box = (await small.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    release.resolve();
    await dialog.getByText('Big label: Waiting').waitFor();
    expect(await dialog.getByRole('radio', { name: /^Big/ }).isChecked()).toBe(true);
    await small.click();
    expect(await dialog.getByRole('radio', { name: /^Small/ }).isChecked()).toBe(true);
  });

  it.for([PHONE, LAPTOP])('prints over the page and leaves it as it was, at $width px', async (viewport, { onTestFinished }) => {
    const { pod, bin, printed, openLaptop, openContext } = await setUp(onTestFinished);
    const page = await (await openContext(viewport)).newPage();
    await page.goto(`/${bin.code}`);
    const print = page.getByRole('button', { name: 'Print', exact: true });
    const dialog = dialogOf(page);
    const more = page.getByRole('button', { name: 'More', exact: true });
    if (viewport.width === PHONE.width) await more.click();
    await print.focus();
    await page.keyboard.press('Enter');
    await dialog.getByRole('img', { name: `Label for ${bin.code}` }).waitFor();
    await dialog.getByText('No computer online. Labels will wait.').waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    expect([new URL(page.url()).pathname, await isFocused(viewport.width === PHONE.width ? more : print)]).toEqual([`/${bin.code}`, true]);

    await openLaptop();
    if (viewport.width === PHONE.width) {
      await page.keyboard.press('Enter');
      await print.focus();
    }
    await page.keyboard.press('Enter');
    await dialog.locator('.printer-ready').waitFor();
    await dialog.getByRole('radio', { name: /^Big/ }).focus();
    await page.keyboard.press('ArrowLeft');
    const send = dialog.getByRole('button', { name: 'Send to the printer' });
    await send.focus();
    await page.keyboard.press('Enter');
    await dialog.getByText('Small label: Printed', { exact: true }).waitFor();
    expect(await isFocused(send)).toBe(true);
    expect(await readLabel(printed[0]!)).toMatchObject({ height: 240, codes: [{ text: `${pod.address}/${bin.code}`.toUpperCase() }] });
    await dialog.getByRole('button', { name: 'Close' }).click();
    if (viewport.width === PHONE.width) await more.click();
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
    await dialog.getByText('Big label: Waiting').waitFor();
    expect(await states()).toEqual(['waiting']);

    const laptop = await openLaptop({ printsFor: 20_000 });
    await dialog.getByText('Big label: Printing on').waitFor();
    await setPrinter(laptop.page, { fault: NO_RIBBON });
    await dialog.getByText('Big label: Failed. There is no ribbon.').waitFor();
    await setPrinter(laptop.page, { fault: 0, printsFor: 300 });
    await dialog.getByRole('button', { name: 'Print it again' }).click();
    await dialog.getByText('Big label: Printed').waitFor();
    expect(printed).toHaveLength(1);
  });
});

describe.concurrent('the page for several labels', () => {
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
      sent: async () => (await readJobs(running)).reverse().map(({ thing }) => thing.code),
      openPage: async (viewport = CLOSED, address = `/labels?in=${basement.code}`) => {
        const page = await (await app.openContext(viewport)).newPage();
        await page.goto(address);
        await page.locator('.labels li').first().waitFor();
        return { page, ...partsOf(page) };
      },
    };
  }
  const partsOf = (page: Page) => {
    const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
    const pictures = page.getByRole('img', { name: /^Label for/ });
    return {
      button,
      box: (thing: Thing) => page.locator('.nest', { hasText: tagOf(thing) }).getByRole('checkbox').first(),
      leaveOut: (thing: Thing) => page.locator(`[data-label="${thing.id}"]`).getByRole('button'),
      /** The codes of the labels in the queue. */
      queue: () => pictures.evaluateAll((all) => all.map((each) => each.getAttribute('aria-label')!.slice('Label for '.length))),
      total: async () => [await button(/^Send/).innerText(), await page.locator('.send-bar .buttons p').innerText()],
      send: () => button(/^Send/).click(),
    };
  };
  const later = (count: string, tape: string) => [`Send ${count}, to print later`, `About ${tape}`];

  it('folds the long checklist to reach the queue and keeps the open rack and its ticks', async ({ onTestFinished }) => {
    const { levels, openPage } = await setUpBasement(onTestFinished);
    const { page, button, box, queue } = await openPage();
    await button('Show what is in Metal rack 1').click();
    await box(levels[0]!).uncheck();
    const chosen = await queue();
    await button('Hide list').press('Enter');
    expect(await box(levels[0]!).isVisible()).toBe(false);
    const first = (await page.locator('.labels li').first().boundingBox())!;
    expect(first.y + first.height).toBeLessThan((await page.locator('.send-bar').boundingBox())!.y);
    expect(await queue()).toEqual(chosen);
    await button('Show list').click();
    expect(await box(levels[0]!).isChecked()).toBe(false);
    expect(await queue()).toEqual(chosen);
  });
  const isHalf = (box: Locator) => box.evaluate((input) => (input as unknown as { indeterminate: boolean }).indeterminate);
  const focused = (page: Page) => page.evaluate('document.activeElement.ariaLabel ?? document.activeElement.textContent.trim()');

  it.for([CLOSED, OPEN_ON_ITS_SIDE, LAPTOP])('lists what is in a place and queues each level, at $width px', async (viewport, { onTestFinished }) => {
    const { basement, shelves, levels, tote, codes, openPage } = await setUpBasement(onTestFinished);
    const { page, button, box, queue, total } = await openPage(viewport);
    expect(await total()).toEqual(later('27 labels', '2.7 m'));
    expect(await queue()).toEqual(codes(levels));
    // On a phone, what is in a shelf shows only after a tap.
    expect(await box(levels[0]!).count()).toBe(viewport === CLOSED ? 0 : 1);
    for (const fold of await page.getByRole('button', { name: /^Show what is in Metal rack/ }).all()) await fold.click();
    for (const fold of await page.getByRole('button', { name: 'Show what is in Level 4', expanded: false }).all()) await fold.click();
    const names = (await page.locator('.nest > label:first-child').allInnerTexts()).map((text) => text.replace('\n', ''));
    expect(names.slice(0, 5)).toEqual([basement, shelves[0]!, levels[0]!, tote, levels[1]!].map(shown));
    expect(names).toHaveLength(35);
    for (const thing of [basement, tote, ...shelves]) expect(await box(thing).isChecked(), thing.name).toBe(false);
    for (const level of levels) expect(await box(level).isChecked()).toBe(true);
    expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
    if (viewport !== CLOSED) {
      for (const line of await page.locator('.nest').all()) expect((await line.boundingBox())!.height).toBeLessThan(50);
    }

    const whole = page.getByRole('checkbox', { name: 'All levels of Metal rack 1' });
    await box(shelves[0]!).check();
    expect([await total(), await whole.isChecked(), await isHalf(whole)]).toEqual([later('28 labels', '2.8 m'), true, false]);
    expect((await queue()).slice(0, 2)).toEqual(codes([shelves[0]!, levels[0]!]));
    await box(levels[1]!).uncheck();
    expect([await total(), await isHalf(whole)]).toEqual([later('27 labels', '2.7 m'), true]);
    await whole.click();
    expect([await box(levels[1]!).isChecked(), await isHalf(whole)]).toEqual([true, false]);
    await whole.uncheck();
    expect([await total(), await box(shelves[0]!).isChecked(), await isHalf(whole)]).toEqual([later('24 labels', '2.4 m'), true, false]);

    await button('All').click();
    expect(await total()).toEqual(later('35 labels', '3.5 m'));
    await page.getByText('Small 30 mm').click();
    expect(await total()).toEqual(later('35 labels', '1.1 m'));
    await button('None').click();
    await page.getByText('Nothing is chosen.').waitFor();
    expect([await queue(), await button(/^Send/).count()]).toEqual([[], 0]);
    await box(tote).check();
    expect([await total(), await queue()]).toEqual([later('1 label', '3 cm'), [tote.code]]);
  });

  it('leaves out the levels of a shelf on another shelf without opening either', async ({ onTestFinished }) => {
    const { running, levels, codes, openPage } = await setUpBasement(onTestFinished);
    const added = await running.send('POST', '/api/shelves', { name: 'Tower', parent: levels[0]!.id, tiers: 4 });
    const nested = (await added.json() as Thing[]).filter(({ tier }) => tier);
    const { page, button, queue } = await openPage();
    const group = page.getByRole('checkbox', { name: 'Nested levels of Metal rack 1' });
    await group.uncheck();
    expect(await queue()).toEqual(codes(levels));
    expect(await page.getByRole('checkbox', { name: 'All levels of Metal rack 1' }).isChecked()).toBe(true);
    expect(await button('Show what is in Metal rack 1').getAttribute('aria-expanded')).toBe('false');
    await group.press('Space');
    expect(await queue()).toEqual(codes([levels[0]!, ...nested, ...levels.slice(1)]));
    await page.locator(`[data-label="${nested[1]!.id}"] button`).click();
    expect(await isHalf(group)).toBe(true);
  });

  it.for([CLOSED, OPEN_ON_ITS_SIDE, LAPTOP])('keeps the order of its parts and the way to send in reach, at $width px', async (viewport, { expect, onTestFinished }) => {
    const { basement, running, openPage } = await setUpBasement(onTestFinished);
    await running.send('POST', '/api/print/jobs', labelFor(basement.id));
    const { page, button } = await openPage(viewport);
    const top = async (part: Locator) => (await part.boundingBox())!.y;
    const send = button(/^Send 27/);
    const isInSight = async () => {
      const { y, height } = (await send.boundingBox())!;
      const tabs = viewport === CLOSED ? (await page.locator('.tabs').boundingBox())!.y : viewport.height;
      return y > 0 && y + height <= tabs;
    };
    const [length, queue, sent] = [page.getByText('Size', { exact: true }), page.locator('.labels'), page.getByRole('heading', { name: 'Sent labels' })];
    expect(await isInSight()).toBe(true);
    expect(await top(length)).toBeLessThanOrEqual((await top(queue)) + 1);
    expect(await top(queue)).toBeLessThan(await top(sent));
    await page.locator('.labels li').nth(10).scrollIntoViewIfNeeded();
    expect(await isInSight()).toBe(true);
    await button('Sent: 1 waiting').click();
    await expect.poll(async () => (await top(sent)) < viewport.height / 2 || (await page.evaluate('scrollY + innerHeight >= document.documentElement.scrollHeight - 1'))).toBe(true);
    expect(await top(send)).toBeLessThan(await top(sent));
  });

  it.for([CLOSED, OPEN_ON_ITS_SIDE, LAPTOP])('takes a label out of the queue, and back, at $width px', async (viewport, { onTestFinished }) => {
    const { running, levels, codes, openPage } = await setUpBasement(onTestFinished);
    const { page, button, box, leaveOut, queue, total } = await openPage(viewport);
    const [first, second, third] = levels.slice(5) as [Thing, Thing, Thing];
    const where = async (thing: Thing) => ({ scroll: await page.evaluate('scrollY'), ...(await leaveOut(thing).boundingBox())! });
    await leaveOut(first).evaluate((node) => (node as unknown as { scrollIntoView(where: object): void }).scrollIntoView({ block: 'center' }));
    const before = await where(first);
    const picture = (await page.getByRole('img', { name: `Label for ${first.code}` }).boundingBox())!;
    expect([before.x >= picture.x + picture.width, before.width >= 36, before.height >= 36]).toEqual([true, true, true]);
    expect(await leaveOut(first).getAttribute('aria-label')).toBe(`Do not print the label of Metal rack 2, ${shown(first)}`);

    await leaveOut(first).click();
    await page.getByText('Removed Metal rack 2, Level 3').waitFor();
    expect(await queue()).toEqual(codes(levels.filter((level) => level !== first)));
    expect(await total()).toEqual(later('26 labels', '2.6 m'));
    expect(await where(second)).toEqual(before);
    expect(await focused(page)).toBe(`Do not print the label of Metal rack 2, ${shown(second)}`);
    await page.keyboard.press('Enter');
    await page.getByText('Removed 2 labels').waitFor();
    expect(await focused(page)).toBe(`Do not print the label of Metal rack 2, ${shown(third)}`);
    await button('Undo').click();
    expect([await queue(), await focused(page)]).toEqual([codes(levels), `Do not print the label of Metal rack 2, ${shown(first)}`]);
    expect(await button('Undo').count()).toBe(0);

    await leaveOut(first).click();
    const fold = page.getByRole('button', { name: 'Show what is in Metal rack 2' });
    if (viewport === CLOSED) await fold.click();
    expect(await box(first).isChecked()).toBe(false);
    await box(first).check();
    expect([await queue(), await button('Undo').count()]).toEqual([codes(levels), 0]);
    expect((await running.thing(first.code)).name).toBe('Level 3');
  });

  it('dismisses Undo when the label selection is cleared', async ({ expect, onTestFinished }) => {
    const { bin, tote, openPage } = await setUpBasement(onTestFinished);
    const { page, button, leaveOut, queue } = await openPage(CLOSED, `/labels?codes=${bin.code},${tote.code}`);
    await leaveOut(bin).click();
    await button('Undo').waitFor();
    await button('Clear').click();
    await page.getByText('Choose what to label.').waitFor();
    expect(await button('Undo').count()).toBe(0);
    await page.getByPlaceholder('Code or name to label').fill(tote.code);
    await page.keyboard.press('Enter');
    await expect.poll(queue).toEqual([tote.code]);
    expect(await button('Undo').count()).toBe(0);
  });

  it('says that nothing is chosen after the last label, and still brings it back', async ({ onTestFinished }) => {
    const { bin, openPage } = await setUpBasement(onTestFinished);
    const { page, button, leaveOut, queue } = await openPage(CLOSED, `/labels?codes=${bin.code}`);
    await leaveOut(bin).click();
    await page.getByText('Nothing is chosen.').waitFor();
    expect([await focused(page), await button(/^Send/).count()]).toEqual(['Undo', 0]);
    await settle(9_000);
    await page.keyboard.press('Enter');
    expect(await queue()).toEqual([bin.code]);
  });

  it('loads a large batch of place codes together, still checking other and partial codes', async ({ onTestFinished }) => {
    const { running, levels, codes, openContext } = await setUpBasement(onTestFinished);
    const drill = await running.add({ name: 'Drill' });
    const page = await (await openContext(CLOSED)).newPage();
    const scanned: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname === '/api/scan') scanned.push(url.searchParams.get('code')!);
    });
    const batch = codes([levels[0]!, drill, ...levels.slice(1)]);
    await page.goto(`/labels?codes=${batch.join(',')}`);
    await page.locator('.labels li').first().waitFor();
    expect(await partsOf(page).queue()).toEqual(batch);
    expect(new Set(scanned)).toEqual(new Set([drill.code]));
    const partial = levels[0]!.code.slice(0, -1);
    await page.goto(`/labels?codes=${batch.join(',')},${partial}`);
    await page.getByText('A label could not be matched.').waitFor();
    expect(scanned).toContain(partial);
    expect(await partsOf(page).queue()).toEqual([]);
  });

  it('adds one thing after the other, and all places, and opens old addresses', async ({ expect, onTestFinished }) => {
    const { running, bin, basement, shelves, levels, tote, codes, openPage } = await setUpBasement(onTestFinished);
    const drill = await running.add({ name: 'Drill' });
    const { page, button, box, leaveOut, queue } = await openPage(CLOSED, `/labels?codes=${bin.code},${levels[0]!.code}&paper=sheet&width=62&height=29`);
    await page.evaluate(`localStorage.setItem('labels', '{"width":62,"height":29,"paper":"sheet"}')`);
    await page.reload();
    await expect.poll(queue).toEqual(codes([bin, levels[0]!]));
    expect((await page.locator('.nest').nth(1).innerText()).replace('\n', '')).toBe(`Metal rack 1, ${shown(levels[0]!)}`);
    const pick = async (code: string) => {
      await page.getByPlaceholder('Code or name to label').fill(code);
      await page.keyboard.press('Enter');
    };
    await pick(drill.code);
    await expect.poll(queue).toEqual(codes([bin, levels[0]!, drill]));
    await leaveOut(bin).click();
    await pick(bin.code);
    await expect.poll(queue).toEqual(codes([bin, levels[0]!, drill]));
    await pick(bin.code);
    await page.getByText('Already chosen.').waitFor();
    await box(drill).uncheck();
    expect(await queue()).toEqual(codes([bin, levels[0]!]));
    expect(await button('Add every location and bin').count()).toBe(0);
    await page.goto(`/labels?in=${basement.code}&codes=${bin.code},${drill.code}`);
    await box(basement).waitFor();
    await button('All').click();
    await expect.poll(async () => (await queue()).length).toBe(37);
    expect(new Set(await queue())).toEqual(new Set(codes([bin, drill, basement, tote, ...shelves, ...levels])));
    await button('Clear').click();
    await page.getByText('Choose what to label.').waitFor();
    expect(await page.locator('.labels-choice > .buttons').count()).toBe(0);
    expect(await button('Add every location and bin').count()).toBe(0);
    for (const text of ['Print dialog', 'Paper', 'Width in mm']) expect(await page.getByText(text).count()).toBe(0);
  });

  it('is opened by a place only when there is a place inside', async ({ expect, onTestFinished }) => {
    const { bin, basement, shelves, levels, tote, codes, openContext } = await setUpBasement(onTestFinished);
    const page = await (await openContext(CLOSED)).newPage();
    const { queue, box } = partsOf(page);
    const inside = page.getByRole('link', { name: 'Print inside' });
    for (const [place, count] of [[basement, 1], [levels[0]!, 1], [levels[1]!, 0], [tote, 0], [bin, 0], [shelves[3]!, 1]] as const) {
      await page.goto(`/${place.code}`);
      if (place === bin || place === tote) await page.getByRole('button', { name: 'More', exact: true }).click();
      await page.getByRole('button', { name: 'Print', exact: true }).waitFor();
      expect(await inside.count(), place.name).toBe(count);
    }
    await inside.click();
    await expect.poll(queue).toEqual(codes(levels.slice(12, 17)));
    const [name, whole] = [page.locator('.nest .words').first(), page.locator('.nest-levels').first()];
    expect(await name.evaluate((node) => node.scrollWidth <= node.clientWidth || node.clientWidth === 0)).toBe(true);
    expect((await whole.boundingBox())!.y).toBeGreaterThanOrEqual((await name.boundingBox())!.y + (await name.boundingBox())!.height);
    expect(await box(shelves[3]!).isChecked()).toBe(false);
    await page.goBack();
    await page.waitForURL(`**/${shelves[3]!.code}`);
  });

  it('prints in the order of the queue, and a fault in the middle repeats none', { timeout: 120_000 }, async ({ onTestFinished }) => {
    const { pod, levels, printed, codes, openLaptop, openPage } = await setUpBasement(onTestFinished);
    // The page would ask for the status of each label every 250 milliseconds.
    const laptop = await openLaptop({ skipsPausesOf: 250, printsFor: 50, holdsLabel: 6 });
    const { page, button, send } = await openPage();
    await page.locator('.printer-ready').waitFor();
    await send();
    await vi.waitFor(async () => expect(await laptop.page.evaluate('printer.isHolding')).toBe(true), { timeout: 15_000 });
    await button('Sent: 1 printing, 21 waiting').waitFor();
    await setPrinter(laptop.page, { fault: NO_RIBBON });
    await button('Sent: 1 failed, 21 waiting').waitFor();
    const failed = page.locator('.job', { hasText: 'Failed. There is no ribbon.' });
    expect(await page.locator('.job').first().innerText()).toContain('Failed.');
    await settle();
    expect(printed).toHaveLength(5);
    await page.getByText('No ribbon. Labels will wait.').waitFor();

    await setPrinter(laptop.page, { fault: 0 });
    await button('Sent: 1 failed').waitFor({ timeout: 60_000 });
    expect(printed).toHaveLength(26);
    await failed.getByRole('button', { name: 'Print it again' }).click();
    await button('Sent: 27 of 27 printed').waitFor();

    const read = await Promise.all(printed.map(async (label) => (await readLabel(label)).codes[0]!.text));
    const wanted = codes(levels).map((code) => `${pod.address}/${code}`.toUpperCase());
    expect(read).toEqual([...wanted.slice(0, 5), ...wanted.slice(6), wanted[5]]);
  });

  it('can be stopped while labels are sent and while they print', async ({ onTestFinished }) => {
    const { running, levels, printed, codes, sent, states, openLaptop, openPage } = await setUpBasement(onTestFinished);
    const { page, button, send, leaveOut } = await openPage();
    await page.route('**/api/print/jobs', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      await route.continue();
    });
    await send();
    await button(/^Sending [5-9] of 27$/).waitFor();
    expect(await leaveOut(levels[0]!).isDisabled()).toBe(true);
    await button('Stop').click();
    await button(/^Sent: 0 of \d+ printed$/).waitFor();
    const stopped = await sent();
    expect(stopped.length).toBeLessThan(10);
    expect(stopped).toEqual(codes(levels).slice(0, stopped.length));
    expect(new Set(await states())).toEqual(new Set(['cancelled']));
    await page.unroute('**/api/print/jobs');

    await openLaptop();
    await send();
    await untilPrinted(printed, 2);
    await button(/^Send 27 labels/).waitFor();
    await button(/^Cancel all \d+ that wait$/).click();
    await page.getByRole('button', { name: /^Cancel/ }).first().waitFor({ state: 'detached' });
    const count = printed.length;
    await settle(3_000);
    expect(printed.length).toBeLessThanOrEqual(count + 1);
    const jobs = (await readJobs(running)).slice(0, levels.length);
    expect(jobs.filter(({ state }) => state === 'printed')).toHaveLength(printed.length);
    expect(jobs.filter(({ state }) => state === 'cancelled')).toHaveLength(levels.length - printed.length);
  });

  it('sends no more labels after all that wait are cancelled', async ({ onTestFinished }) => {
    const { states, openPage } = await setUpBasement(onTestFinished);
    const { page, button, send } = await openPage();
    await page.route('**/api/print/jobs', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      await route.continue();
    });
    await send();
    await button(/^Cancel all \d+ that wait$/).click();
    await button(/^Send 27 labels/).waitFor();
    await button(/^Sent: 0 of \d+ printed$/).waitFor();
    const all = await states();
    expect(all.length).toBeLessThan(27);
    expect(new Set(all)).toEqual(new Set(['cancelled']));
  });

  it('still stops the batch when the last send went through but its reply was lost', async ({ onTestFinished }) => {
    const { levels, states, openPage } = await setUpBasement(onTestFinished);
    const { page, button, send } = await openPage();
    await page.route('**/api/print/jobs', async (route) => {
      if (route.request().postDataJSON().thing !== levels[1]!.id) return route.continue();
      await route.fetch();
      await button('Stop').click();
      await route.abort();
    });
    await send();
    await button(/^Send 27 labels/).waitFor();
    expect(await states()).toEqual(['cancelled', 'cancelled']);
    await page.unroute('**/api/print/jobs');
    await send();
    await button('Sent: 27 waiting').waitFor();
    expect(await states()).toEqual([...Array(27).fill('waiting'), 'cancelled', 'cancelled']);
  });

  it('sends no label twice when sending breaks off, and says what waits', async ({ onTestFinished }) => {
    const { levels, codes, sent, openPage } = await setUpBasement(onTestFinished);
    const { page, button, total, send } = await openPage();
    let count = 0;
    await page.route('**/api/print/jobs', async (route) => {
      if (++count < 10) return route.continue();
      await route.fetch();
      await route.abort();
    });
    await send();
    await page.getByText('No connection.').waitFor();
    expect((await total())[1]).toBe('18 labels left, about 1.8 m');
    await button('Sent: 10 waiting').waitFor();
    await page.unroute('**/api/print/jobs');
    await send();
    await button('Sent: 27 waiting').waitFor();
    expect(await sent()).toEqual(codes(levels));
    await page.reload();
    await button('Sent: 27 waiting').waitFor();
  });

  it('leaves the edge beside the names white, and the widest code inside its bar', async ({ onTestFinished }) => {
    const { running, printed, openLaptop, openPage } = await setUpBasement(onTestFinished);
    // An ID has a letter and a digit at least, and nothing is as wide as these.
    const ids = ['mmmmm4', 'wwwww4', 'mwmwm8', 'gjpqy2'];
    for (const id of ids) {
      await running.db.run(
        "INSERT INTO things (id, type, name, portable, last_seen_at, created_at) VALUES (?, 'location', ?, 0, 1, 1)",
        id.padEnd(26, 'a'),
        'A name that is much longer than there is room for on a label of any size',
      );
    }
    await openLaptop({ printsFor: 300 });
    const { send } = await openPage(LAPTOP, `/labels?codes=${ids.map((id) => `loc-${id}`).join(',')}`);
    await send();
    await untilPrinted(printed, ids.length);
    for (const label of printed) {
      const { data, width, height } = flatLabel(label);
      let edge = height;
      for (let dot = 0; dot < width * height; dot++) {
        const [x, y] = [dot % width, Math.floor(dot / width)];
        if (data[dot * 4] === 0 && x > 350) edge = Math.min(edge, y, height - 1 - y, width - 1 - x);
        if (y < 48 && (x < 7 || (x > 342 && x < 350))) expect(data[dot * 4]).toBe(0);
      }
      // 8 dots are a millimetre.
      expect(edge).toBeGreaterThanOrEqual(13);
    }
  });

  it.for([CLOSED, { width: 669, height: 867 }, OPEN_ON_ITS_SIDE, { width: 1104, height: 840 }])(
    'sets one label kind inside a rack, including later ticks and deeper bins, at $width px',
    async (viewport, { onTestFinished }) => {
      const { shelves, levels, tote, openPage } = await setUpBasement(onTestFinished);
      const rack = shelves[0]!;
      const { page, box } = await openPage(viewport, `/labels?in=${rack.code}`);
      const inside = page.getByRole('combobox', { name: `Label kind inside ${rack.name}` });
      const whole = page.getByRole('checkbox', { name: `All levels of ${rack.name}` });
      const first = page.getByRole('combobox', { name: `Label kind for ${levels[0]!.name}` });
      const poles = page.getByRole('img', { name: /^Pole label for/ });
      expect(await inside.locator('option').allTextContents()).toEqual(['QR code', 'Pole']);
      expect(Math.abs((await whole.boundingBox())!.y - (await inside.boundingBox())!.y)).toBeLessThan(12);
      expect(Math.abs((await first.boundingBox())!.y - (await box(levels[0]!).boundingBox())!.y)).toBeLessThan(12);
      await box(rack).check();
      await box(levels[1]!).uncheck();
      await inside.selectOption('pole');
      expect(await poles.count()).toBe(3);
      await whole.check();
      await box(tote).check();
      expect(await poles.count()).toBe(5);
      expect(await page.getByRole('img', { name: `Label for ${rack.code}` }).count()).toBe(1);
      expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
      await first.selectOption('');
      expect(await inside.locator('option:checked').innerText()).toBe('Mixed');
      expect(await poles.count()).toBe(4);
      await inside.selectOption('pole');
      const small = page.getByRole('radio', { name: /^Small/ });
      expect([await poles.count(), await small.count()]).toEqual([5, 0]);
      await inside.selectOption('');
      expect(await poles.count()).toBe(0);
      await small.check();
      await first.selectOption('pole');
      expect([await poles.count(), await small.count()]).toEqual([1, 0]);
      await box(levels[0]!).uncheck();
      expect([await poles.count(), await small.isChecked()]).toEqual([0, true]);
    },
  );

  it('can make the kind of the only ticked level the default for the others', async ({ onTestFinished }) => {
    const { shelves, levels, openPage } = await setUpBasement(onTestFinished);
    const { page, box, button } = await openPage(CLOSED, `/labels?in=${shelves[0]!.code}`);
    const rack = page.getByRole('combobox', { name: 'Label kind inside Metal rack 1' });
    await button('None').click();
    await box(levels[0]!).check();
    await page.getByRole('combobox', { name: `Label kind for ${levels[0]!.name}` }).selectOption('pole');
    expect(await rack.inputValue()).toBe('mixed');
    await rack.selectOption('pole');
    await page.getByRole('checkbox', { name: 'All levels of Metal rack 1' }).check();
    expect(await page.getByRole('img', { name: /^Pole label for/ }).count()).toBe(4);
  });

  it('changes folded branches without unpairing a bin or changing a separate item', async ({ onTestFinished }) => {
    const { basement, tote, running, openPage } = await setUpBasement(onTestFinished);
    const item = await running.add({ type: 'consumable', name: 'Buttons', parent: tote.id });
    const extra = await running.add({ type: 'asset', name: 'Sewing kit', parent: tote.id });
    const { page, box, button } = await openPage(CLOSED, `/labels?in=${basement.code}&codes=${extra.code}`);
    const all = page.getByRole('combobox', { name: 'Label kind inside Basement' });
    const rack = page.getByRole('combobox', { name: 'Label kind inside Metal rack 1' });
    const poles = page.getByRole('img', { name: /^Pole label for/ });
    await all.selectOption('pole');
    expect(await poles.count()).toBe(27);
    await rack.selectOption('');
    expect(await poles.count()).toBe(23);
    expect(await all.inputValue()).toBe('mixed');
    await button('Show what is in Metal rack 1').click();
    await button('Show what is in Level 4').click();
    await box(tote).check();
    const kind = page.getByRole('combobox', { name: `Label kind for ${tote.name}` });
    expect(await kind.inputValue()).toBe('');
    await kind.selectOption(item.id);
    await all.selectOption('pole');
    expect(await poles.count()).toBe(27);
    expect(await rack.inputValue()).toBe('mixed');
    expect(await kind.inputValue()).toBe(item.id);
    await page.getByText(/Paired labels kept their kind/).waitFor();
    await page.getByRole('img', { name: `Label for ${tote.code} and ${item.code}` }).waitFor();
    await page.getByRole('img', { name: `Label for ${extra.code}` }).waitFor();
    await box(tote).uncheck();
    await all.selectOption('');
    await box(tote).check();
    expect(await kind.inputValue()).toBe('');
    expect(await poles.count()).toBe(0);
  });
});

describe.concurrent('a computer that prints', () => {
  it('reopens the printer after a USB read fails', async ({ onTestFinished }) => {
    const { openLaptop } = await setUp(onTestFinished);
    const { page } = await openLaptop({ failNextRead: true });
    await page.locator('.computer-status .printer-ready').waitFor({ timeout: 10_000 });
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
    await second.getByText('Connected for other devices.').waitFor();
    await phone.send();
    await phone.page.getByRole('button', { name: 'Send again' }).click();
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
    await phone.status.locator('.printer-ready').waitFor();
  });

  it('notices when the printer does not answer or is unplugged', async ({ onTestFinished }) => {
    const { printed, openLaptop } = await setUp(onTestFinished);
    const laptop = await openLaptop();
    await setPrinter(laptop.page, { isSilent: true });
    await laptop.page.getByText('The printer does not answer.').waitFor();
    await setPrinter(laptop.page, { isSilent: false, isPluggedIn: false });
    await laptop.page.getByText('The printer is not connected.').waitFor();
    await setPrinter(laptop.page, { isPluggedIn: true });
    await laptop.page.locator('.computer-status .printer-ready').waitFor();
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
    await page.locator('.computer-status .printer-ready').waitFor();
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
    await page.locator('.computer-status .printer-ready').waitFor();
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
    await page.locator('.computer-status .printer-ready').waitFor();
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
    await silent.locator('.computer-status .printer-ready').waitFor();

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
