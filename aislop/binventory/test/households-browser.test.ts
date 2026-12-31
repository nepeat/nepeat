import type { Page } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { startHousehold } from '../src/server/households.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import type { Thing, ThingDetail } from '../src/shared/types.js';
import { begin, callback, exchange, metadata } from './assistant-login.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { ask, newLogin } from './crossing-data.js';
import { SERVER, SETTINGS } from './helpers.js';
import { JPEG } from './photos.js';
import { typeLikeScanner } from './scanner.js';

const site = inject('site');
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
beforeEach(async () => {
  app = await serveBrowserApp(site);
  const context = await (await openChromium()).newContext({ baseURL: app.address, viewport: { width: 382, height: 580 } });
  page = await context.newPage();
});
afterEach(async () => {
  await page.context().close();
  await app.close();
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const heading = (name: string) => page.getByRole('heading', { name, exact: true });
const switchTo = async (name: string) => {
  await button('More').click();
  await page.getByRole('group', { name: 'Households' }).getByRole('link', { name }).click();
  await page.getByRole('link', { name: `Current household: ${name}` }).waitFor();
  await page.waitForLoadState();
};

it('starts with one suggestion, no switcher, and requires the exact name to close', async () => {
  await page.goto('/');
  await page.getByRole('link', { name: 'adding a room' }).waitFor();
  await button('More').click();
  expect(await page.getByRole('group', { name: 'Households' }).count()).toBe(0);
  await page.getByRole('link', { name: 'Account' }).click();
  await page.getByRole('link', { name: /People and settings/ }).click();
  await button('Edit').click();
  await page.getByLabel('Household name').fill('The Workshop');
  await button('Save').click();
  await heading('The Workshop').waitFor();
  await button('Close household').click();
  const close = page.getByRole('dialog').getByRole('button', { name: 'Close household' });
  await page.getByLabel('Type “The Workshop”').fill('Workshop');
  expect(await close.isDisabled()).toBe(true);
  await page.getByLabel('Type “The Workshop”').fill('The Workshop');
  await close.click();
  await button('Restore').click();
  await page.getByText('Active', { exact: true }).waitFor();
  await page.goto('/account/household');
  await heading('The Workshop').waitFor();
});

it('wraps the full household name in the close question above the keyboard', async () => {
  const name = 'M'.repeat(80);
  await app.running.send('POST', '/api/household', { action: 'rename', name, country: 'Canada' });
  await page.goto('/account/household');
  await button('Close household').click();
  const question = page.getByRole('dialog');
  await question.getByLabel(`Type “${name}”`).waitFor();
  await page.evaluate(`Object.defineProperty(visualViewport, 'height', { value: 336 });
    visualViewport.dispatchEvent(new Event('resize'))`);
  await expect.poll(async () => (await question.boundingBox())!.height).toBeLessThan(336);
  const gaps = await question.evaluate((panel) => {
    panel.scrollTop = panel.scrollHeight;
    const box = panel.getBoundingClientRect();
    const last = panel.querySelector('button:last-child')!.getBoundingClientRect();
    return [panel.scrollWidth - panel.clientWidth, box.right - last.right, box.bottom - last.bottom].map(Math.round);
  });
  expect(gaps).toEqual([0, 20, 20]);
});

it('keeps what was typed when the sign-in ends', async () => {
  await page.goto('/new');
  await page.getByLabel('Name', { exact: true }).fill('Red toolbox');
  await page.getByRole('link', { name: 'Find', exact: true }).click();
  await page.getByRole('searchbox').waitFor();
  await page.route('**/api/overview', async (route) => {
    await app.running.db.run('UPDATE sessions SET expires_at = 1');
    await route.continue();
  }, { times: 1 });
  await page.getByRole('link', { name: 'Places', exact: true }).click();
  await page.waitForURL('**/?ended=1');
  await app.running.db.run('UPDATE sessions SET expires_at = ?', Date.now() + 60_000);
  await page.goto('/new');
  await page.getByText(/You filled this in before/).waitFor();
  expect(await page.getByLabel('Name', { exact: true }).inputValue()).toBe('Red toolbox');
});

it.skipIf(!SERVER)('keeps typed changes across a reload after joining a second household', async () => {
  const lamp = await app.running.add({ name: 'Lamp' });
  await page.addInitScript('Object.defineProperty(navigator, "standalone", { value: true })');
  await page.goto(`/${lamp.code}/edit`);
  const description = page.getByLabel('Description', { exact: true });
  await description.fill('Reading light');
  await startHousehold(app.running.db, 'Elm Street', 1);
  await button('More').click();
  await Promise.all([page.waitForEvent('load'), button('Reload').click()]);
  await page.getByRole('link', { name: 'Current household: Home' }).waitFor();
  expect(await description.inputValue()).toBe('Reading light');
});

describe.skipIf(!SERVER)('Two households', () => {
  let second: number;
  let owner: string;
  beforeEach(async () => {
    const { running } = app;
    const friend = await newLogin(running, 'River');
    second = await startHousehold(running.db, 'Elm Street', friend.userId);
    owner = sessionCookie(await createSession(running.db, friend.loginId));
    await running.db.run("INSERT INTO members (household_id, user_id, role, joined_at) VALUES (?, 1, 'member', ?)", second, Date.now());
  });

  it('keeps an unfinished Add with its household across app reloads', async () => {
    await page.addInitScript('Object.defineProperty(navigator, "standalone", { value: true })');
    const name = page.getByLabel('Name', { exact: true });
    const reload = async () => {
      await button('More').click();
      await Promise.all([page.waitForEvent('load'), button('Reload').click()]);
    };
    await page.goto('/new?household=1');
    await name.fill('Red toolbox');
    await reload();
    expect(await name.inputValue()).toBe('Red toolbox');
    await switchTo('Elm Street');
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Add', exact: true }).click();
    expect(await name.inputValue()).toBe('');
    await name.fill('Green tote');
    await reload();
    expect(await name.inputValue()).toBe('Green tote');
    await page.goto('/new?household=1');
    expect(await name.inputValue()).toBe('Red toolbox');
  });

  it('keeps two tabs on their own household through edits, scans, a reload and removal', async () => {
    const { running } = app;
    const old = await running.addOld('BIN-001', 'Blue toolbox');
    const other = await page.context().newPage();
    await other.goto(`/${old.code}/edit`);
    const description = other.getByLabel('Description', { exact: true });
    await description.fill('Old steel toolbox');
    await page.goto('/');
    await switchTo('Elm Street');
    await page.getByRole('link', { name: 'adding a room' }).waitFor();
    await other.getByRole('button', { name: 'Save', exact: true }).click();
    await other.getByText('Old steel toolbox', { exact: true }).waitFor();
    await other.locator('.history').getByText('Description: — → Old steel toolbox').waitFor();
    await other.reload();
    await other.getByText('Old steel toolbox', { exact: true }).waitFor();
    await page.getByRole('link', { name: 'Scan', exact: true }).click();
    const code = page.getByLabel('Code, name or serial', { exact: true });
    await code.fill('BIN-001');
    await code.press('Enter');
    await page.getByText('Old steel toolbox', { exact: true }).waitFor();
    await switchTo('Elm Street');
    await page.goto(`/account/household?household=${second}`);
    await heading('Elm Street').waitFor();
    await button('Leave household').waitFor();
    expect(await button('Create invite').count()).toBe(0);
    expect((await ask(running.open(), owner, 'DELETE', '/api/household/people/1')).status).toBe(204);
    await heading('This household is no longer available').waitFor();
    await page.getByRole('link', { name: 'Open my inventory' }).click();
    await page.getByRole('searchbox').waitFor();
    expect(await other.getByText('Old steel toolbox', { exact: true }).isVisible()).toBe(true);
  });

  it('opens a new tab in the household of the tab it came from', async () => {
    const box = await (await ask(app.running.open(), owner, 'POST', '/api/things', { type: 'bin', name: 'Packing box' })).json() as Thing;
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/${box.code}`);
    const home = (tab: Page) => tab.getByRole('link', { name: 'Current household: Elm Street' });
    await home(page).waitFor();
    const add = page.getByRole('link', { name: 'Add', exact: true }).first();
    for (const open of [() => add.click({ button: 'middle' }), () => add.click({ modifiers: ['ControlOrMeta'] })]) {
      const [tab] = await Promise.all([page.context().waitForEvent('page'), open()]);
      await home(tab).waitFor();
      await tab.getByText('Packing box').waitFor();
      await tab.close();
    }
    await add.click();
    await page.getByLabel('Name', { exact: true }).fill('Bubble wrap');
    await button('Add').click();
    await page.getByRole('heading', { name: 'Bubble wrap' }).waitFor();
    expect(await app.running.search('Bubble wrap')).toEqual([]);
  });

  it('keeps an unfinished Add when a scan opens a label of this household, and searches for words that look like an ID', async () => {
    const lamp = await app.running.add({ name: 'Lamp' });
    await app.running.add({ name: 'Patch cable cat6ae' });
    await page.goto('/new?household=1');
    const name = page.getByLabel('Name', { exact: true });
    await name.fill('Red toolbox');
    await page.getByRole('link', { name: 'Scan', exact: true }).click();
    const code = page.getByLabel('Code, name or serial', { exact: true });
    await code.fill('cat6ae');
    await code.press('Enter');
    await page.getByText('Patch cable cat6ae').waitFor();
    await code.fill(lamp.code);
    await code.press('Enter');
    await heading('Lamp').waitFor();
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Add', exact: true }).click();
    expect(await name.inputValue()).toBe('Red toolbox');
  });

  it('asks before another household drops what cannot be kept, and keeps the rest', async () => {
    const lamp = await app.running.add({ name: 'Lamp' });
    await page.goto(`/${lamp.code}/edit?household=1`);
    const description = page.getByLabel('Description', { exact: true });
    await description.fill('Reading light');
    await button('Factory login').click();
    const host = page.getByLabel('Host name (DNS name)');
    await host.fill('light.example');
    const leave = async () => {
      await button('More').click();
      await page.getByRole('group', { name: 'Households' }).getByRole('link', { name: 'Elm Street' }).click();
      await page.getByRole('dialog').getByText('Your factory login changes would be lost.').waitFor();
    };
    await leave();
    await button('Keep working').click();
    expect(await host.inputValue()).toBe('light.example');
    await leave();
    await button('Open anyway').click();
    await page.getByRole('link', { name: 'Current household: Elm Street' }).waitFor();
    await page.goBack();
    await page.getByRole('link', { name: 'Current household: Home' }).waitFor();
    expect(await description.inputValue()).toBe('Reading light');
  });

  it('does not take a label of another household for a serial number in Stow', async () => {
    const theirs = await (await ask(app.running.open(), owner, 'POST', '/api/things', { type: 'bin', name: 'Packing box' })).json() as Thing;
    const bin = await app.running.add({ type: 'bin', name: 'Red box' });
    await page.goto(`/stow/${bin.code}?household=1`);
    await page.getByLabel('What are you putting in?').waitFor();
    await typeLikeScanner(page, `${theirs.code}\n`);
    await page.getByText(`Nothing matches “${theirs.code}”.`).waitFor();
    expect(await page.getByText('is new').count()).toBe(0);
  });

  it('keeps a queued offline photo and note at home through a switch and leaving the other household', async () => {
    const bin = await app.running.add({ type: 'bin', name: 'Red box' });
    const context = page.context();
    const requests: string[] = [];
    context.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/hint')) requests.push(request.headers()['x-binventory-household']!);
    });
    await page.goto(`/hint/${bin.code}`);
    const field = page.getByLabel('What’s in here?');
    await field.waitFor();
    await context.setOffline(true);
    await page.locator('.hint-capture input').setInputFiles({ name: 'parts.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(JPEG) });
    await page.locator('.hint-capture img').waitFor();
    await field.fill('Spare hinges');
    await button('Save').click();
    await button('Try again').waitFor();
    await page.close();
    await context.setOffline(false);
    page = await context.newPage();
    await page.goto(`/account/household?household=${second}`);
    await button('Leave household').click();
    const saved = page.waitForResponse('**/hint');
    await button('Leave').click();
    await page.getByRole('searchbox').waitFor();
    expect((await saved).ok()).toBe(true);
    expect((await app.running.get<ThingDetail>(`/api/things/${bin.code}`)).hint)
      .toMatchObject({ note: 'Spare hinges', photo: { actor: 'demo' } });
    expect(requests.length).toBeGreaterThan(0);
    expect(new Set(requests)).toEqual(new Set(['1']));
  });

  it('never retries an offline save in the remaining household after removal', async () => {
    const { running } = app;
    const site = running.open();
    const bin = await (await ask(site, owner, 'POST', '/api/things', { type: 'bin', name: 'Packing box' })).json() as Thing;
    const context = page.context();
    const destinations: string[] = [];
    context.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/hint')) destinations.push(request.headers()['x-binventory-household']!);
    });
    await page.goto(`/hint/${bin.code}`);
    const field = page.getByLabel('What’s in here?');
    await field.waitFor();
    await context.setOffline(true);
    await field.fill('Books for the attic');
    await button('Save').click();
    await button('Try again').waitFor();
    expect((await ask(site, owner, 'DELETE', '/api/household/people/1')).status).toBe(204);
    await context.setOffline(false);
    await heading('This household is no longer available').waitFor();
    await page.getByRole('link', { name: 'Open my inventory' }).click();
    await page.getByRole('searchbox').waitFor();
    expect(new Set(destinations)).toEqual(new Set([String(second)]));
    expect(await (await ask(site, owner, 'GET', `/api/things/${bin.code}`)).json()).toMatchObject({ hint: null });
  });

  it('binds the assistant to the household chosen on the question, not to the tab', async () => {
    const { url, form } = await begin(app.address, metadata, callback, SETTINGS.publicUrl + '/mcp');
    await page.route(callback + '**', (route) => route.fulfill({ body: 'Done' }));
    await page.goto(url);
    await page.getByRole('combobox', { name: 'Household' }).selectOption({ label: 'Elm Street' });
    await button('Allow').click();
    await page.waitForURL(callback + '**');
    expect((await exchange(app.address, { ...form, code: new URL(page.url()).searchParams.get('code')! })).status).toBe(200);
    expect(await app.running.get('/api/assistants')).toEqual([]);
    expect(await app.running.get(`/api/assistants?household=${second}`)).toMatchObject([{ name: metadata.client_name }]);
  });
});
