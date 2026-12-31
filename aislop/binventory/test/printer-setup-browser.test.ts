import { join } from 'node:path';
import { expect, inject, it, vi } from 'vitest';
import { connect } from '../src/daemon/api.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import type { PrintOverview } from '../src/shared/printing.js';
import { drawnLabel, openChromium } from './browser-app.js';
import { startApp } from './helpers.js';
import { readJobs, startPod } from './printing.js';
import { typeLikeScanner } from './scanner.js';

async function setup() {
  const app = await startApp();
  const cookie = sessionCookie(await createSession(app.db, app.loginId));
  const pod = await startPod(app, { site: inject('site'), splash: inject('splash') }, cookie);
  const browser = await openChromium();
  const page = await browser.newPage({ baseURL: pod.address, viewport: { width: 382, height: 580 } });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const overview = () => app.get<PrintOverview>('/api/print');
  const close = async () => {
    await page.close();
    await pod.stop();
    await app.close();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  };
  return { app, pod, page, button, overview, close };
}

it('pairs from a fragment, confirms the fingerprint, and cuts an active connection off', async ({ onTestFinished }) => {
  const { app, pod, page, button, overview, close } = await setup();
  onTestFinished(close);
  vi.stubEnv('BINV_STATE_DIR', join(app.directory, 'daemon'));
  const log = vi.spyOn(console, 'info').mockImplementation(() => {});
  const api = await connect(pod.address, undefined, async (notice) => {
    if ('error' in notice) throw new Error(notice.error);
    await page.goto(`/printer#pair=${notice.code}`);
    await page.getByText(notice.fingerprint.slice(0, 8), { exact: true }).waitFor();
    expect(await page.getByText('Continue only if this code is on your own label or in your station’s log.').isVisible()).toBe(true);
    expect(await page.getByText('Restart the machine for a new code.').isVisible()).toBe(true);
    expect(page.url()).toBe(`${pod.address}/printer`);
    await page.getByLabel('Daemon name').fill('Workroom');
    await button('Confirm and pair').click();
    await page.getByText('Workroom', { exact: true }).waitFor();
  });
  expect(await api('poll', {})).toEqual([]);
  expect(log.mock.calls.filter(([line]) => String(line).startsWith('security '))).toEqual([
    ['security event=station-paired person=1 station=1'],
  ]);
  expect((await overview()).daemons[0]).toMatchObject({ name: 'Workroom', method: 'paired', online: true });
  await button('Revoke').click();
  await button('Revoke access').click();
  await page.getByText('Paired · Revoked').waitFor();
  await expect(api('poll', {})).rejects.toThrow('401');
});

it('scans a new IP, remembers the Zebra, moves its job to tape and prints a sticker without creating a thing', async ({ onTestFinished }) => {
  const { app, page, button, overview, close } = await setup();
  onTestFinished(close);
  const bin = await app.add({ name: 'New supplies', type: 'bin' });
  await page.goto('/printer');
  await button('Add daemon').click();
  await page.getByLabel('Sign in with').selectOption('key');
  await page.getByLabel('Daemon name').fill('Workshop');
  await button('Create API key').click();
  const key = page.getByLabel('API key', { exact: true });
  await key.waitFor();
  expect((await key.inputValue()).startsWith('bpd_')).toBe(true);
  await button('Done').click();
  await page.goto(`/labels?codes=${bin.code}`);
  const printer = page.getByRole('combobox', { name: 'Printer', exact: true });
  await button('Scan or enter IP').click();
  await page.getByLabel('Printer code or IP address').waitFor();
  await typeLikeScanner(page, '192.0.2.18\n');
  await page.getByLabel('Printer name').fill('Mobile cart');
  await button('Add printer').click();
  await expect.poll(() => printer.inputValue()).toBe('2');
  expect(await page.getByText('Size', { exact: true }).count()).toBe(0);
  await button('Send 1 label, to print later').click();
  await expect.poll(() => readJobs(app)).toMatchObject([{ printerId: 2, length: 25, state: 'waiting' }]);
  await page.reload();
  await expect.poll(() => printer.inputValue()).toBe('2');
  await button('Change printer').click();
  const dialog = page.getByRole('dialog', { name: 'Change printer' });
  await dialog.getByText('Scan or enter IP').click();
  await page.getByLabel('Printer code or IP address').waitFor();
  await typeLikeScanner(page, 'prn-1\n');
  await button('Send to this printer').click();
  await expect.poll(() => readJobs(app)).toMatchObject([{ printerId: 1, length: 30, attempt: 2 }]);
  await dialog.waitFor({ state: 'hidden' });
  await page.getByRole('link', { name: 'Manage printers' }).click();
  await page.locator('.printer-row', { hasText: 'Mobile cart' }).getByText('Print sticker').click();
  await page.setViewportSize({ width: 1280, height: 800 });
  const stretched = () => page.locator('dialog .label-preview').evaluate((each) => {
    const { width, height, clientWidth, clientHeight } = each as unknown as Record<'width' | 'height' | 'clientWidth' | 'clientHeight', number>;
    return Math.abs((clientWidth * height) / (clientHeight * width) - 1);
  });
  await expect.poll(stretched).toBeLessThan(0.03);
  await button('Send sticker').click();
  await expect.poll(async () => (await overview()).jobs[0]).toMatchObject({ stickerId: 2, printerId: 1, state: 'waiting' });
  expect(await app.db.first('SELECT count(*) AS total FROM things')).toEqual({ total: 1 });
  expect(await app.db.first('SELECT count(*) AS total FROM events')).toEqual({ total: 1 });
});

it('keeps another device’s resolution when an older printer form is saved', async ({ onTestFinished }) => {
  const { app, page, button, overview, close } = await setup();
  onTestFinished(close);
  const { id: daemonId } = await (await app.send('POST', '/api/print/daemons', { name: 'Station' })).json() as { id: number };
  const target = { name: 'Desk', kind: 'zebra', connection: 'network', daemonId, address: '192.0.2.40', dpi: 203, serialNumber: null };
  const { id } = await (await app.send('POST', '/api/print/printers', target)).json() as { id: number };
  await page.goto('/printer');
  await page.locator('.printer-row', { hasText: 'Desk' }).getByText('Edit', { exact: true }).click();
  await page.getByLabel('Printer name').fill('Desk cart');
  expect((await app.send('POST', '/api/print/printers', { ...target, id, dpi: 300 })).ok).toBe(true);
  const saved = page.waitForResponse('**/api/print/printers');
  await button('Save printer').click();
  expect((await saved).status()).toBe(409);
  expect(await page.getByLabel('Printer name').inputValue()).toBe('Desk cart');
  expect((await overview()).printers.find((printer) => printer.id === id)?.dpi).toBe(300);
});

it('keeps the sticker on the current address while its dialog is open', async ({ onTestFinished }) => {
  const { app, page, button, close } = await setup();
  onTestFinished(close);
  const { id: daemonId } = await (await app.send('POST', '/api/print/daemons', { name: 'Station' })).json() as { id: number };
  const target = { name: 'Desk', kind: 'zebra', connection: 'network', daemonId, address: '192.0.2.40', dpi: 203, serialNumber: 'DESK-123' };
  const { id } = await (await app.send('POST', '/api/print/printers', target)).json() as { id: number };
  await page.goto('/printer');
  await page.locator('.printer-row', { hasText: 'Desk' }).getByText('Print sticker').click();
  const before = await drawnLabel(page);
  const address = '192.0.2.41';
  expect((await app.send('POST', '/api/print/printers', { ...target, id, address })).ok).toBe(true);
  await page.locator('.printer-row', { hasText: address }).waitFor();
  expect(await drawnLabel(page) === before).toBe(false);
  const job = page.waitForRequest('**/api/print/jobs');
  await button('Send sticker').click();
  const sent = (await job).postDataJSON();
  expect(sent.stickerCode).toBe(address);
  await expect.poll(() => readJobs(app)).toHaveLength(1);
  const old = { ...sent, request: crypto.randomUUID(), stickerCode: target.address };
  expect((await app.send('POST', '/api/print/jobs', old)).status).toBe(409);
  expect(await readJobs(app)).toHaveLength(1);
});

it('shows the whole name of the printer on the closed phone once there are two', async ({ onTestFinished }) => {
  const { app, page, button, close } = await setup();
  onTestFinished(close);
  const bin = await app.add({ name: 'New supplies', type: 'bin' });
  const { id } = await (await app.send('POST', '/api/print/daemons', { name: 'Station' })).json() as { id: number };
  await app.send('POST', '/api/print/printers', {
    name: 'SignMaker · Shed', kind: 'signmaker', connection: 'usb', daemonId: id, address: null, dpi: 203, serialNumber: null,
  });
  await page.goto(`/${bin.code}`);
  await button('More').click();
  await button('Print').click();
  const printer = page.getByRole('combobox', { name: 'Printer', exact: true });
  await printer.waitFor();
  expect(await printer.inputValue()).toBe('1');
  const spare = await page.evaluate<number>(`(() => {
    const select = document.querySelector('select[aria-label="Printer"]');
    const style = getComputedStyle(select);
    const pen = document.createElement('canvas').getContext('2d');
    pen.font = style.font;
    const room = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return room - pen.measureText(select.selectedOptions[0].text).width;
  })()`);
  expect(spare).toBeGreaterThanOrEqual(0);
  const face = page.locator('.printer-value > span');
  expect(await face.innerText()).toBe('SignMaker · WebUSB');
  expect(await face.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await printer.selectOption('2');
  expect(await face.innerText()).toBe('SignMaker · Shed');
  expect(await face.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(await printer.locator('option:checked').innerText()).toBe('SignMaker · Shed · offline');
});
