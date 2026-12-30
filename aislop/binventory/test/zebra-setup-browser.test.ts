import { expect, inject, it } from 'vitest';
import { openChromium } from './browser-app.js';
import { mobileZebras } from './mobile-zebras.js';
import { typeLikeScanner } from './scanner.js';

it('reviews a scanned address, encrypts one password for its host, renames the printer and restores from the cradle', async ({ onTestFinished }) => {
  const app = await mobileZebras(inject('site'));
  onTestFinished(app.close);
  const page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 } });
  onTestFinished(() => page.context().close());
  const submitted: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') submitted.push(request.postData() ?? '');
  });
  await page.goto('/printer');
  await page.getByRole('link', { name: 'Mobile Zebras' }).click();
  await page.getByLabel('Printer IP address').waitFor();
  await typeLikeScanner(page, `${app.blue.address}\n`);
  const preview = page.getByRole('dialog', { name: 'Review setup' });
  await preview.waitFor();
  expect(app.blue.writes).toEqual([]);
  await preview.getByLabel('Printer name').fill('Blue cart');
  await preview.getByLabel('Wi-Fi profile').selectOption('Workshop');
  await preview.getByLabel('One-time Wi-Fi password').fill('once for test');
  expect(await preview.textContent()).not.toContain('once for test');
  await preview.getByRole('button', { name: 'Send settings' }).click();
  await page.getByText('Waiting for Wi-Fi', { exact: true }).waitFor();
  expect(app.blue.vars['wlan.wpa.psk']).toHaveLength(64);
  expect(JSON.stringify(submitted)).not.toContain('once for test');
  expect(JSON.stringify(submitted)).not.toContain('Demo workshop');
  expect(JSON.stringify(await app.running.db.all('SELECT * FROM printers'))).not.toContain('once for test');
  expect(await app.running.get('/api/history')).toEqual([]);
  expect(await app.running.db.all('SELECT * FROM print_jobs')).toEqual([]);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('once for test');
  await page.getByLabel('Printer IP address').fill(app.green.address);
  await page.getByRole('button', { name: 'Read printer' }).click();
  await preview.waitFor();
  expect(await preview.getByLabel('Wi-Fi profile').inputValue()).toBe('Workshop');
  expect(await preview.getByLabel('One-time Wi-Fi password').inputValue()).toBe('');
  await preview.getByLabel('Wi-Fi profile').selectOption('Studio');
  await preview.getByRole('button', { name: 'Send settings' }).click();
  await page.getByRole('button', { name: 'Send again to all' }).waitFor();
  expect(app.green.vars['wlan.essid']).toBe('Demo wireless');
  app.green.vars['device.friendly_name'] = 'Changed';
  await page.getByRole('button', { name: 'Send again to all' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Send again' }).click();
  await page.getByText('Settings checked against the printers.').waitFor();
  expect(app.green.vars['device.friendly_name']).not.toBe('Changed');
  const row = page.locator('.zq-list li').filter({ hasText: 'Blue cart' });
  await row.getByRole('button', { name: 'Restore' }).click();
  await page.getByRole('button', { name: 'Restore settings' }).click();
  await row.getByText('Not set up').waitFor();
  expect(app.blue.vars['display.root_wml']).toBe('Z:INDEX.WML');
  expect(app.green.vars['display.root_wml']).toBe('E:BINV.WML');
  expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
});

it('says that the print host does not list an address, and reads the printer once it is listed', async ({ onTestFinished }) => {
  const app = await mobileZebras(inject('site'));
  onTestFinished(app.close);
  const page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 } });
  onTestFinished(() => page.context().close());
  await page.goto('/printer/zebra');
  const read = async (address: string) => {
    await page.getByLabel('Printer IP address').fill(address);
    await page.getByRole('button', { name: 'Read printer' }).click();
  };
  await read('198.51.100.7');
  await page.getByText('This address is not on the print host’s list. Check printerNetworks there, then try again.').waitFor();
  await read(app.blue.address);
  await page.getByRole('dialog', { name: 'Review setup' }).waitFor();
});

it('reviews a printer that was just read, also when an older list is still on its way', async ({ onTestFinished }) => {
  const app = await mobileZebras(inject('site'));
  onTestFinished(app.close);
  const page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 } });
  onTestFinished(() => page.context().close());
  await page.goto('/printer/zebra');
  await page.getByLabel('Printer IP address').fill(app.blue.address);
  const isRead = Promise.withResolvers<void>();
  let polls = 0;
  await page.route('**/api/print/zebra', async (route) => {
    if (route.request().method() === 'POST' || ++polls > 1) return route.continue();
    const response = await route.fetch();
    await isRead.promise;
    await route.fulfill({ response }).catch(() => undefined);
  });
  await expect.poll(() => polls, { timeout: 8000 }).toBe(1);
  const read = page.waitForResponse((response) => response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Read printer' }).click();
  await read;
  setTimeout(isRead.resolve, 300);
  await page.getByRole('dialog', { name: 'Review setup' }).waitFor({ timeout: 2500 });
});
