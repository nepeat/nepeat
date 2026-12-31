import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
const name = () => page.getByLabel('Name', { exact: true });
const tab = (label: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: label, exact: true });
const button = (label: string) => page.getByRole('button', { name: label, exact: true });

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  const browser = await openChromium();
  const context = await browser.newContext({ baseURL: app.address, viewport: { width: 382, height: 580 } });
  page = await context.newPage();
});
afterEach(async () => {
  await page.context().close();
  await app.close();
});

it('keeps Add and the New item dialog through a browser refresh', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Blue tote' });
  await page.goto('/new');
  await name().fill('Spare lamp');
  await page.reload();
  expect(await name().inputValue()).toBe('Spare lamp');
  await page.goto(`/${bin.code}`);
  await button('New item').click();
  await name().fill('LED bulb');
  await page.reload();
  await page.getByRole('dialog', { name: 'New item' }).waitFor();
  expect(await name().inputValue()).toBe('LED bulb');
});

it('asks before leaving a changed Edit for another tab', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Blue tote' });
  await page.goto(`/${bin.code}/edit`);
  await name().fill('Blue tote for lamps');
  await tab('Places').click();
  await button('Keep editing').click();
  expect(await name().inputValue()).toBe('Blue tote for lamps');
  await tab('Places').click();
  await button('Discard').click();
  await page.waitForURL('/places');
  await page.goBack();
  expect(await name().inputValue()).toBe('Blue tote');
});

it('keeps an installed Add across a fresh window, without a session', async () => {
  const context = page.context();
  await context.addInitScript('Object.defineProperty(navigator, "standalone", { value: true })');
  await page.goto('/new');
  await name().fill('Pocket light');
  await page.evaluate(`{
    sessionStorage.setItem('test', 'kept');
    Object.defineProperty(document, 'visibilityState', { value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  }`);
  const reopened = await context.newPage();
  await reopened.goto('/');
  expect(await reopened.evaluate(() => sessionStorage.getItem('test'))).toBeNull();
  await reopened.locator('.tabs').getByRole('link', { name: 'Add' }).click();
  expect(await reopened.getByLabel('Name', { exact: true }).inputValue()).toBe('Pocket light');
});

it('holds a changed Edit on browser Back until it is discarded', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Red tote' });
  await page.goto(`/${bin.code}`);
  await button('More').click();
  await page.getByRole('link', { name: 'Edit', exact: true }).click();
  await name().fill('Red box');
  await page.goBack();
  await button('Keep editing').click();
  expect(await name().inputValue()).toBe('Red box');
  await page.goBack();
  await button('Discard').click();
  await page.waitForURL(`/${bin.code}`);
  expect((await app.running.thing(bin.id)).name).toBe('Red tote');
});

it('clears installed recovery when explicitly signing out', async () => {
  await page.addInitScript('Object.defineProperty(navigator, "standalone", { value: true })');
  await page.goto('/new');
  await name().fill('Desk light');
  await page.goto('/account');
  await page.route('**/auth/sign-out', (route) => route.fulfill({ status: 204 }));
  await button('Sign out').click();
  await page.waitForURL('/');
  await tab('Add').click();
  expect(await name().inputValue()).toBe('');
});

it('restores a public edit without retaining or deleting the saved pairing code', async () => {
  const code = '3497-011-2332';
  const lamp = await app.running.add({ name: 'Desk light', attributes: [{ name: 'Matter code', type: 'text', value: code }] });
  await page.goto(`/${lamp.code}`);
  await page.getByRole('link', { name: 'Edit', exact: true }).click();
  await name().fill('Study light');
  await page.evaluate("dispatchEvent(new Event('pagehide'))");
  const snapshot = await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]));
  expect(snapshot).toContain('Study light');
  expect(snapshot).not.toContain(code);
  await page.reload();
  await button('Save').click();
  await page.waitForURL(`/${lamp.code}`);
  expect((await app.running.detail(lamp.id)).attributes).toMatchObject([{ value: code }]);
  await page.goBack();
  expect(new URL(page.url()).pathname).toBe(`/${lamp.code}`);
});

it('offers to update a stale edit and keeps the typed description', async () => {
  const lamp = await app.running.add({ name: 'Lamp' });
  await page.goto(`/${lamp.code}/edit`);
  const description = page.getByLabel('Description', { exact: true });
  await description.fill('Reading lamp');
  expect((await app.running.send('PATCH', `/api/things/${lamp.id}`, { name: 'Bedside lamp', addTags: ['Blue'] })).ok).toBe(true);
  await button('Save').click();
  await page.getByText(/This changed while you were editing/).waitFor();
  await button('Load latest').click();
  await expect.poll(() => name().inputValue()).toBe('Bedside lamp');
  expect(await description.inputValue()).toBe('Reading lamp');
  await button('Save').click();
  await page.waitForURL(`/${lamp.code}`);
  expect(await app.running.thing(lamp.id)).toMatchObject({ name: 'Bedside lamp', description: 'Reading lamp', tags: ['Blue'] });
});

it('names a conflicting field and checks for a further change before saving', async () => {
  const tape = await app.running.add({ type: 'consumable', name: 'Tape', quantity: 5 });
  await page.goto(`/${tape.code}/edit`);
  await name().fill('Blue tape');
  await app.running.send('PATCH', `/api/things/${tape.id}`, { name: 'Paper tape' });
  await page.reload();
  await button('Save').click();
  await button('Load latest').click();
  await page.getByText('Also changed elsewhere: Name.').waitFor();
  await button('Cancel').click();
  expect((await app.running.thing(tape.id)).name).toBe('Paper tape');
  await button('Load latest').click();
  await button('Keep mine').click();
  await app.running.act(tape.id, 'pick', { take: 1 });
  await button('Save').click();
  await button('Load latest').click();
  await button('Save').click();
  await page.waitForURL(`/${tape.code}`);
  expect(await app.running.thing(tape.id)).toMatchObject({ name: 'Blue tape', quantity: 4 });
});

it('keeps factory credentials and pairing fields out of recovery storage', async () => {
  await page.addInitScript('Object.defineProperty(navigator, "standalone", { value: true })');
  await page.goto('/new?as=asset');
  await name().fill('Lamp');
  await page.getByLabel('Add attribute').selectOption({ label: 'Matter code' });
  await page.getByLabel('Matter code', { exact: true }).fill('3497-011-2333');
  await button('Factory login').click();
  await page.getByLabel('Host name (DNS name)').fill('lamp.example');
  await page.evaluate("dispatchEvent(new Event('pagehide'))");
  const snapshots = await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]));
  expect(snapshots).toContain('Lamp');
  expect(snapshots).not.toContain('lamp.example');
  expect(snapshots).not.toContain('3497-011-2333');
});

it('does not resurrect a hidden draft after returning and saving', async () => {
  await page.goto('/new');
  await name().fill('Reading light');
  await page.evaluate(`{
    for (const value of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value });
      document.dispatchEvent(new Event('visibilitychange'));
    }
  }`);
  await button('Add').click();
  await page.waitForURL(/\/itm-/);
  await tab('Add').click();
  expect(await name().inputValue()).toBe('');
});

it('expires installed form backups after one day', async () => {
  await page.addInitScript('Object.defineProperty(navigator, "standalone", { value: true })');
  await page.goto('/new');
  await name().fill('Old lamp');
  await page.evaluate("dispatchEvent(new Event('pagehide'))");
  expect(await page.evaluate('JSON.stringify(localStorage)')).toContain('Old lamp');
  const next = await page.context().newPage();
  await next.addInitScript(`{
    Object.defineProperty(navigator, 'standalone', { value: true });
    const then = Date.now() + 25 * 60 * 60 * 1000;
    Date.now = () => then;
  }`);
  await next.goto('/new');
  expect(await next.getByLabel('Name', { exact: true }).inputValue()).toBe('');
  expect(await next.evaluate('JSON.stringify(localStorage)')).not.toContain('Old lamp');
});
