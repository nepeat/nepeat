import type { Browser, Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { openChromium } from './browser-app.js';
import { fakeCamera, openScanner, serveScanApp, visitScanner } from './scan-browser-fixture.js';
import { typeLikeScanner } from './scanner.js';
import { shown, tagOf } from './helpers.js';

const site = inject('site');
let browser: Browser;
let app: Awaited<ReturnType<typeof serveScanApp>>;
let page: Page;

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeAll(async () => {
  browser = await openChromium([fakeCamera]);
});
beforeEach(async () => {
  app = await serveScanApp(site);
});
afterEach(async () => {
  await page?.close();
  await app?.close();
});

async function open(path: string) {
  const opened = await openScanner(browser, app.address, path);
  page = opened.page;
  return opened.decoderRequests;
}

const SCAN_WHEN_PANEL_APPEARS = `
  new MutationObserver((_, observer) => {
    if (location.pathname !== '/scan' || !document.querySelector('.camera-open')) return;
    observer.disconnect();
    for (const key of [...'EARLY-1', 'Enter']) {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
  }).observe(document.body, { childList: true, subtree: true });`;
const scan = (text: string, gap?: number) => typeLikeScanner(page, text, gap);
const typeByHand = (text: string) => page.keyboard.type(text, { delay: 90 });
const parentOf = async (code: string) => (await app.running.thing(code)).parent;

const camerasAsked = () => page.evaluate<number>('camera.asked');

describe('scans on a slow connection', () => {
  const hold = async (url: string, fail = false) => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await page.route(url, async (route) => {
      started.resolve();
      await release.promise;
      if (fail) await route.abort();
      else await route.continue();
    }, { times: 1 });
    return { started: started.promise, finish: release.resolve };
  };
  const rescan = () => page.getByText(/scan again/i).first().isVisible();

  it.each(['save', 'lookup', 'unknown'])('does not use the next source as a destination after an unresolved move (%s)', async (failure) => {
    const first = await app.running.add({ name: 'Meter' });
    const second = await app.running.add({ type: 'bin', name: 'Case' });
    await open('/move');
    await scan(`${first.code}\n`);
    await page.getByText('Move something else').waitFor();
    const pending = await hold(failure === 'save' ? '**/move' : '**/api/search?*', failure !== 'unknown');
    await scan(`${failure === 'unknown' ? 'NOT-FOUND' : app.bin.code}\n`);
    await pending.started;
    await scan(`${second.code}\n${app.shelf.code}\n`);
    pending.finish();
    await expect.poll(rescan).toBe(true);
    expect(await page.locator('main').innerText()).toContain(failure === 'unknown' ? 'Nothing matches' : 'No connection');
    expect(await parentOf(first.code)).toBeNull();
    expect(await parentOf(second.code)).toBeNull();
    await scan(`${app.bin.code}\n`);
    await expect.poll(() => parentOf(first.code)).toBe(app.bin.id);
  });

  it.each(['count', 'stow'])('keeps a failed %s scan visible with another one waiting', async (action) => {
    const first = await app.running.add({ name: 'Meter' });
    const second = await app.running.add({ name: 'Charger' });
    await open(`/${action}/${app.bin.code}`);
    const pending = await hold(action === 'stow' ? '**/move' : '**/api/search?*', true);
    await scan(`${first.code}\n`);
    await pending.started;
    await scan(`${second.code}\n`);
    pending.finish();
    await expect.poll(rescan).toBe(true);
    expect(await page.locator('main').innerText()).toContain('No connection');
    expect(await parentOf(second.code)).toBeNull();
    if (action === 'count') expect(await page.locator('.sticky').innerText()).toContain('0 ticked');
    await scan(`${first.code}\n${second.code}\n`);
    if (action === 'count') await page.getByText('Compare (2 ticked)').waitFor();
    else await page.getByText('Stowed just now (2)').waitFor();
  });

  it('waits for the last scan before allowing Compare', async () => {
    const item = await app.running.add({ name: 'Meter', parent: app.bin.id });
    await open(`/count/${app.bin.code}`);
    const pending = await hold('**/api/search?*');
    await scan(`${item.code}\n`);
    await pending.started;
    const blocked = await page.getByRole('button', { name: /^Compare/ }).isDisabled();
    pending.finish();
    expect(blocked).toBe(true);
    await page.getByText('Compare (1 ticked)').click();
    await page.getByText('1 confirmed here.').waitFor();
  });

  it('takes a destination while the selected item is still loading', async () => {
    const item = await app.running.add({ name: 'Meter' });
    await open('/move');
    const pending = await hold('**/api/scan?*');
    await page.goto(`/move?from=${item.code}`);
    await pending.started;
    await scan(`${app.bin.code}\n`);
    pending.finish();
    await expect.poll(() => parentOf(item.code)).toBe(app.bin.id);
  });

  it('does not turn the destination into the source when loading the item fails', async () => {
    const item = await app.running.add({ name: 'Meter' });
    await open('/move');
    const pending = await hold('**/api/scan?*', true);
    await page.goto(`/move?from=${item.code}`);
    await pending.started;
    await scan(`${app.bin.code}\n`);
    pending.finish();
    await expect.poll(rescan).toBe(true);
    expect(await page.locator('main').innerText()).toContain('No connection');
    await scan(`${item.code}\n${app.bin.code}\n`);
    await expect.poll(() => parentOf(item.code)).toBe(app.bin.id);
  });

  it('takes a scan while saving a new item on Stow', async () => {
    const item = await app.running.add({ name: 'Meter' });
    await open(`/stow/${app.bin.code}`);
    await scan('NEW-1001\n');
    await page.getByLabel('What is it?').fill('Charger');
    const pending = await hold('**/api/things');
    await page.getByText('Add it here').click();
    await pending.started;
    await scan(`${item.code}\n`);
    pending.finish();
    await expect.poll(() => parentOf(item.code)).toBe(app.bin.id);
    await page.getByText('Stowed just now (2)').waitFor();
  });

  it('stows scans made during both the bin lookup and the wait for its contents', async () => {
    const first = await app.running.add({ name: 'Meter' });
    const second = await app.running.add({ name: 'Charger' });
    await open('/stow');
    const lookup = await hold('**/api/search?*');
    const contents = await hold(`**/api/things/${app.bin.code}`);
    await scan(`${app.bin.code}\n`);
    await lookup.started;
    await scan(`${first.code}\n`);
    lookup.finish();
    await contents.started;
    await scan(`${second.code}\n`);
    contents.finish();
    await expect.poll(() => parentOf(first.code)).toBe(app.bin.id);
    await expect.poll(() => parentOf(second.code)).toBe(app.bin.id);
  });

  it('does not pass a waiting scan on to a dialog or a different bin', async () => {
    const item = await app.running.add({ name: 'Meter' });
    await open('/stow');
    const pending = await hold('**/api/search?*');
    await scan(`${app.bin.code}\n`);
    await pending.started;
    await scan(`${item.code}\n`);
    await page.getByRole('button', { name: 'New item' }).click();
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await expect.poll(() => page.evaluate('history.state?.isOnTop ?? false')).toBe(false);
    const done = page.waitForResponse('**/api/search?*');
    pending.finish();
    await done;
    await scan(`${app.shelf.code}\n`);
    await page.getByLabel('What are you putting in?').waitFor();
    expect(page.url()).toBe(`${app.address}/stow/${app.shelf.code}`);
    expect(await parentOf(item.code)).toBeNull();
  });

  it('never replays a waiting scan after going back and forward during loading', async () => {
    const item = await app.running.add({ name: 'Meter' });
    await open('/stow');
    const pending = await hold(`**/api/things/${app.bin.code}`);
    await scan(`${app.bin.code}\n`);
    await pending.started;
    await scan(`${item.code}\n`);
    await page.goBack();
    await page.getByLabel('Code or name of the bin').waitFor();
    pending.finish();
    await page.goForward();
    await page.getByLabel('What are you putting in?').waitFor();
    const other = await app.running.add({ name: 'Saw' });
    await scan(`${other.code}\n`);
    await expect.poll(() => parentOf(other.code)).toBe(app.bin.id);
    expect(await parentOf(item.code)).toBeNull();
  });

  it('does not replay waiting scans when a failed bin load recovers', async () => {
    const item = await app.running.add({ name: 'Meter' });
    const other = await app.running.add({ name: 'Saw' });
    await open('/stow');
    const url = `**/api/things/${app.bin.code}`;
    await page.route(url, (route) => route.abort());
    const pending = await hold(url, true);
    await scan(`${app.bin.code}\n`);
    await pending.started;
    await scan(`${item.code}\n`);
    pending.finish();
    await expect.poll(rescan).toBe(true);
    await page.unroute(url);
    await page.evaluate("dispatchEvent(new Event('online'))");
    await page.getByLabel('What are you putting in?').waitFor();
    await scan(`${other.code}\n`);
    await expect.poll(() => parentOf(other.code)).toBe(app.bin.id);
    expect(await parentOf(item.code)).toBeNull();
  });
});

describe('scanning with a scanner that types', () => {
  it.each(['Confirm', 'Cancel'])('holds the next food scan until the current choice is settled with %s', async (decision) => {
    const food = (name: string) => app.running.add({ name, type: 'consumable', food: true, lots: [
      { number: '', kind: 'best_by', date: '', quantity: 2 },
    ] });
    const oats = await food('Oats');
    const rice = await food('Rice');
    await open(`/stow/${app.bin.code}`);
    await page.getByLabel('What are you putting in?').waitFor();
    await scan(`${oats.code}\n${rice.code}\n`);
    const choices = page.getByRole('list', { name: 'Matches' });
    await choices.getByRole('button', { name: /Oats/ }).click();
    await page.getByRole('button', { name: decision === 'Confirm' ? 'Move all 2 Oats here?' : 'Cancel', exact: true }).click();
    await choices.getByRole('button', { name: /Rice/ }).click();
    expect(await parentOf(oats.code)).toBe(decision === 'Confirm' ? app.bin.id : null);
    expect(await parentOf(rice.code)).toBeNull();
    await page.getByRole('button', { name: 'Move all 2 Rice here?' }).click();
    await expect.poll(() => parentOf(rice.code)).toBe(app.bin.id);
  });

  it('accepts Pole Code 128 from a typing scanner in Scan, Move, Count and Stow', async () => {
    const item = await app.running.add({ type: 'consumable', quantity: 12, name: 'Bolts' });
    const read = (thing: { code: string }) => scan(`]C0${thing.code.toUpperCase()}\n`);
    await open('/scan');
    await read(item);
    await page.waitForURL(`${app.address}/${item.code}`);
    await page.getByRole('button', { name: 'Take 1', exact: true }).click();
    await expect.poll(async () => (await app.running.thing(item.code)).quantity).toBe(11);
    await page.goto(`${app.address}/move`);
    await page.getByRole('textbox', { name: 'Code or name to move' }).waitFor();
    await read(item);
    await read(app.bin);
    await expect.poll(() => parentOf(item.code)).toBe(app.bin.id);
    await page.goto(`${app.address}/count/${app.bin.code}`);
    await page.getByText('Compare (0 ticked)').waitFor();
    await read(item);
    await page.getByText('Compare (1 ticked)').waitFor();
    const part = await app.running.add({ name: 'Driver' });
    await page.goto(`${app.address}/stow/${app.bin.code}`);
    await page.getByRole('textbox', { name: 'What are you putting in?' }).waitFor();
    await read(part);
    await expect.poll(() => parentOf(part.code)).toBe(app.bin.id);
  });

  it('takes the codes of one label as one scan when they arrive together, and the same code twice as two', async () => {
    const item = await app.running.add({ name: 'Meter' });
    const address = (thing: { code: string }) => `https://bins.example.com/${thing.code}`.toUpperCase();
    await open('/move');
    await scan(`${address(item)}\n${item.code.toUpperCase()}\n${address(item)}\n`);
    await page.getByText('Move something else').waitFor();
    await scan(`${app.bin.code.toUpperCase()}\n${address(app.bin)}\n`);
    await expect.poll(() => parentOf(item.code)).toBe(app.bin.id);
    expect(await page.locator('main').innerText()).not.toMatch(/scan again|skipped/i);

    const box = await app.running.add({ type: 'consumable', name: 'Bolts', quantity: 5 });
    await page.goto(`${app.address}/stow/${app.bin.code}`);
    await page.getByRole('textbox', { name: 'What are you putting in?' }).waitFor();
    await scan(`${address(box)}\n${box.code.toUpperCase()}\n`);
    await expect.poll(() => parentOf(box.code)).toBe(app.bin.id);
    await page.getByText('Stowed just now (1)').waitFor();
  });

  it('needs no selected field and no camera', async () => {
    const decoderRequests = await open('/scan');
    await scan(`https://bins.example.com/${app.bin.code}\n`);
    await page.waitForURL(`${app.address}/${app.bin.code}`);
    expect([await camerasAsked(), decoderRequests()]).toEqual([0, []]);
  });

  it('catches a scan from the moment the panel is on the page', async () => {
    await open('/move');
    await page.evaluate(SCAN_WHEN_PANEL_APPEARS);
    await page.getByRole('link', { name: 'Scan', exact: true }).click();
    await page.getByText('Nothing matches “EARLY-1”.').waitFor({ timeout: 5000 });
  });

  it('removes the AIM code that DataWedge can put in front', async () => {
    await open('/scan');
    await scan(`]Q3https://bins.example.com/${app.bin.code}\n`);
    await page.waitForURL(`${app.address}/${app.bin.code}`);
  });

  it('takes just the serial number into Add from a scan or a scanner in the serial field', async () => {
    await open('/scan');
    await scan(']d15CG0000ABC,1A2B3UC#ABA,HP EliteBook 640 G9\n');
    await page.getByText('Add it as an item').click();
    const serial = page.getByLabel('Serial number', { exact: true });
    expect(await serial.inputValue()).toBe('5CG0000ABC');
    await serial.fill('');
    await scan(']d15CG0000XYZ,1A2B3UC#ABA,HP EliteBook 640 G9\n');
    await expect.poll(() => serial.inputValue()).toBe('5CG0000XYZ');
  });

  it('keeps a leading zero in a Code 128 scan that looks like a retail number', async () => {
    await app.running.add({ type: 'consumable', name: 'Tape', barcode: '036000291452' });
    await open('/scan');
    await scan(']C00036000291452\n');
    await page.getByText('Nothing matches “0036000291452”.').waitFor();
    expect(await page.locator('.matches .row').first().innerText()).toContain('Add it as an item');
  });

  it('keeps a scan out of the field that is selected', async () => {
    const drill = await app.running.add({ type: 'asset', name: 'Drill', assetTag: 'HOME-0042' });
    await open(`/stow/${app.bin.code}`);
    const field = page.getByRole('textbox', { name: 'What are you putting in?' });
    await field.click();
    await typeByHand('cable');
    await page.keyboard.press('ArrowLeft');
    await scan('HOME-0042\n');
    await expect.poll(() => parentOf(drill.code)).toBe(app.bin.id);
    expect(await field.inputValue()).toBe('cable');
    expect(await page.evaluate('document.activeElement.selectionStart')).toBe(4);
    expect((await app.running.detail(app.bin.code)).contents.map(({ name }) => name)).toEqual(['Drill']);
  });

  it('takes a scan without a closing Enter, and a slow one with it', async () => {
    const first = await app.running.add({ type: 'asset', name: 'Drill', assetTag: 'HOME-0042' });
    const second = await app.running.add({ type: 'asset', name: 'Saw', assetTag: 'HOME-0043' });
    await open(`/stow/${app.bin.code}`);
    const field = page.getByRole('textbox', { name: 'What are you putting in?' });
    await field.click();
    await scan('HOME-0042');
    await expect.poll(() => parentOf(first.code)).toBe(app.bin.id);
    await scan('HOME-0043\n', 40);
    await expect.poll(() => parentOf(second.code)).toBe(app.bin.id);
    expect(await field.inputValue()).toBe('');
  });

  it('leaves typing by hand alone', async () => {
    await open(`/stow/${app.bin.code}`);
    const field = page.getByRole('textbox', { name: 'What are you putting in?' });
    await field.click();
    await typeByHand('Tape measure\n');
    await page.getByText('Nothing matches “Tape measure”.').waitFor();
    expect(await field.inputValue()).toBe('Tape measure');
    await page.getByRole('button', { name: 'Add “Tape measure” as new' }).click();
    await expect
      .poll(async () => (await app.running.detail(app.bin.code)).contents.map(({ name }) => name))
      .toEqual(['Tape measure']);

    await visitScanner(page, '/scan');
    await page.getByRole('textbox', { name: 'Code, name or serial' }).click();
    await typeByHand(`${app.bin.code}\n`);
    await page.waitForURL(`${app.address}/${app.bin.code}`);
  });

  it('does not press the button that has the focus', async () => {
    await open('/scan');
    await page.getByRole('button', { name: 'Open camera' }).focus();
    await scan('NOT KNOWN 1\n');
    await page.getByText('Nothing matches “NOT KNOWN 1”.').waitFor();
    expect(await camerasAsked()).toBe(0);
  });

  it('takes the scan and not the match that has the focus', async () => {
    const other = await app.running.add({ type: 'bin', name: 'Other tote', parent: app.shelf.id });
    await open('/move');
    const field = page.getByRole('textbox', { name: 'Code or name to move' });
    await field.click();
    await typeByHand('tote\n');
    await page.getByText('2 things match “tote”.').waitFor();
    await page.keyboard.press('ArrowDown');
    await scan(`${other.code}\n`);
    await page.getByText('Move something else').waitFor();
    expect(await page.locator('.moving .name-tag').first().innerText()).toBe(tagOf(other));
    expect(await page.getByRole('textbox', { name: 'Code or name of the new place' }).inputValue()).toBe('');
  });

  it('goes on with the next move without a tap', async () => {
    const garage = await app.running.add({ type: 'location', name: 'Garage' });
    const crate = await app.running.add({ type: 'bin', name: 'Crate', parent: app.shelf.id });
    await open('/move');
    for (const { code } of [app.bin, garage, crate, garage]) await scan(`${code}\n`);
    await expect.poll(() => parentOf(crate.code)).toBe(garage.id);
    expect(await parentOf(app.bin.code)).toBe(garage.id);
    await page.getByRole('status').filter({ hasText: `${shown(crate)} is now here:` }).waitFor();
    expect(await camerasAsked()).toBe(0);
  });

  it('loses no scan while the page is still busy with the last one', async () => {
    const tools = await Promise.all(
      ['A', 'B', 'C', 'D'].map((name) =>
        app.running.add({ type: 'asset', name, parent: app.bin.id, assetTag: `HOME-100${name}` }),
      ),
    );
    await open(`/count/${app.bin.code}`);
    const release = Promise.withResolvers<void>();
    await page.route('**/api/search*', async (route) => {
      await release.promise;
      await route.continue();
    }, { times: 1 });
    try {
      const [first, ...rest] = tools;
      await Promise.all([
        page.waitForRequest('**/api/search*', { timeout: 10_000 }),
        scan(`${first!.assetTag}\n`),
      ]);
      for (const { assetTag } of rest) await scan(`${assetTag}\n`);
    } finally {
      release.resolve();
    }
    await expect.poll(() => page.locator('.sticky').innerText(), { timeout: 10_000 }).toBe('Compare (4 ticked)');
  });
});
