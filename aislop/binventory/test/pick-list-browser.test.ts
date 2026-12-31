import type { BrowserContext, Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it, vi } from 'vitest';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { loginFor } from '../src/server/users.js';
import type { PickList } from '../src/shared/picks.js';
import type { NewInvite, Thing } from '../src/shared/types.js';
import { openChromium } from './browser-app.js';
import { identityOf, MAIN, proofOf, startApp, type TestApp } from './helpers.js';
import { startPod, type Pod } from './printing.js';

const viewport = { width: 382, height: 580 };
const opened: { context: BrowserContext; pod: Pod }[] = [];
let app: TestApp;
let cable: Thing;
let bin: Thing;
vi.setConfig({ testTimeout: 30_000 });

beforeEach(async () => {
  app = await startApp();
  bin = await app.add({ name: 'Blue tote', type: 'bin' });
  cable = await app.add({ name: 'Display cable', parent: bin.id });
});
afterEach(async () => {
  for (const { context, pod } of opened.splice(0)) {
    await context.close();
    await pod.stop();
  }
  await app.close();
});

async function phone(login = app.loginId) {
  const cookie = sessionCookie(await createSession(app.db, login));
  const pod = await startPod(app, { site: inject('site') }, cookie);
  const context = await (await openChromium()).newContext({ baseURL: pod.address, viewport, hasTouch: true });
  opened.push({ context, pod });
  return context.newPage();
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const list = () => app.get<PickList>('/api/picks/1');
async function makeList() {
  const added = await app.send('POST', '/api/picks', { target: { name: 'Bring upstairs' }, items: [{ id: cable.id, quantity: 1 }] });
  expect(added.status).toBe(200);
}

it('identifies identical units even on the skipped rows of a pick selection', async () => {
  const first = await app.add({ name: 'Network card', serialNumber: 'NC2-0001' });
  await app.add({ name: 'Network card', assetTag: 'LAB-42' });
  await app.send('POST', '/api/picks', { target: { name: 'Install' }, items: [{ id: first.id, quantity: 1 }] });
  const page = await phone();
  await page.goto('/?q=network');
  await button(page, 'Select items').click();
  await button(page, 'Select all 2').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Add to pick list' }).click();
  await dialog.getByText(/Already on this list/).waitFor();
  expect(await dialog.locator('li', { hasText: 'Not added' }).innerText()).toContain('NC2-0001');
  expect(await dialog.locator('li', { hasNotText: 'Not added' }).innerText()).toContain('LAB-42');
});

it('requires a fresh choice without losing quantities after another device finishes a list', async () => {
  await makeList();
  const clips = await app.add({ name: 'Clips', type: 'consumable', quantity: 8 });
  const page = await phone();
  await page.goto(`/${clips.code}`);
  await button(page, 'Add to pick list').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('spinbutton').fill('4');
  await app.send('POST', '/api/picks/1', { kind: 'mark', id: cable.id, quantity: 1, revision: 1 });
  const { version } = await app.get<{ version: string }>('/api/picks/1/preview?revision=2&kind=nothing');
  const finished = await app.send('POST', '/api/picks/1', { kind: 'finish', revision: 2, action: { kind: 'nothing' }, version });
  expect(finished.ok).toBe(true);
  await app.send('POST', '/api/picks', { target: { name: 'New job' }, items: [{ id: bin.id, quantity: 1 }] });
  const add = dialog.getByRole('button', { name: 'Add', exact: true });
  await add.click();
  await dialog.getByText(/This pick list is closed/).waitFor();
  expect(await add.isDisabled()).toBe(true);
  expect(await dialog.locator('option').allTextContents()).not.toContain('Bring upstairs');
  await dialog.getByRole('combobox').selectOption({ label: 'New job' });
  expect(await dialog.getByRole('spinbutton').inputValue()).toBe('4');
  await add.click();
  await dialog.getByRole('link', { name: 'Open list' }).waitFor();
  expect((await app.get<PickList>('/api/picks/2')).entries.find(({ id }) => id === clips.id)?.requested).toBe(4);
});

it('shares ticks, who and when, and undo between two household members without reloading', async () => {
  const invite = await (await app.send('POST', '/api/household/invites')).json() as NewInvite;
  const login = await loginFor(app.db, MAIN.key, identityOf('jo@example.com'), proofOf(invite));
  const one = await phone();
  const two = await phone(Number(login));
  await one.goto('/?q=Display');
  await button(one, 'Add to pick list').click();
  await one.getByLabel('New list name').fill('Bring upstairs');
  await button(one, 'Create and add').click();
  await one.getByRole('link', { name: 'Open list' }).click();
  await button(one, 'Gather Display cable').waitFor();
  await two.goto('/');
  await two.getByRole('link', { name: /Bring upstairs/ }).click();
  await button(two, 'Gather Display cable').tap();
  await one.getByText(/Gathered · jo ·/).waitFor();
  await button(one, 'Undo mark for Display cable').tap();
  await button(two, 'Gather Display cable').waitFor();
  expect((await list()).entries[0]!.markedAt).toBeNull();
});

it('keeps an unconfirmed tap across reload and retries with the same key after losing an answer', async () => {
  await makeList();
  const page = await phone();
  const keys = new Set<string>();
  let block = true;
  await page.route('**/api/picks/1', async (route) => {
    if (route.request().method() === 'GET') return route.continue();
    keys.add(route.request().headers()['idempotency-key']!);
    if (block) {
      await route.fetch();
      return route.abort();
    }
    return route.continue();
  });
  await page.goto('/picks/1');
  await button(page, 'Gather Display cable').tap();
  await page.getByText(/Not confirmed yet/).waitFor();
  await expect.poll(async () => (await list()).entries[0]!.gathered).toBe(1);
  block = false;
  await page.reload();
  await page.getByText(/Gathered · demo ·/).waitFor();
  await page.getByText(/Not confirmed yet/).waitFor({ state: 'hidden' });
  expect(keys.size).toBe(1);
  expect((await list()).revision).toBe(2);
  expect(await page.getByText(/already marked/).count()).toBe(0);
});

it('keeps two offline taps distinct and reports a conflict rather than claiming a second pick', async () => {
  await makeList();
  await app.send('POST', '/api/picks', { target: { id: 1 }, items: [{ id: bin.id, quantity: 1 }] });
  const page = await phone();
  await page.goto('/picks/1');
  await button(page, 'Gather Display cable').waitFor();
  await page.context().setOffline(true);
  await button(page, 'Gather Display cable').tap();
  await button(page, 'Gather Blue tote').tap();
  await page.getByText(/Waiting to sync 2 marks/).waitFor();
  expect((await list()).entries.every((entry) => !entry.gathered)).toBe(true);
  await app.send('POST', '/api/picks/1', { kind: 'mark', id: cable.id, quantity: 1, revision: 1 });
  await page.context().setOffline(false);
  await page.getByText(/already marked Display cable gathered/).waitFor();
  await page.getByText('2 of 2').waitFor();
  expect((await list()).revision).toBe(4);
});

it('no longer shows an entry that was removed although the answer got lost', async () => {
  await makeList();
  const page = await phone();
  await page.goto('/picks/1');
  await page.route('**/api/picks/1', async (route) => {
    if (route.request().method() === 'GET') return route.continue();
    await route.fetch();
    await route.abort();
  });
  await page.getByRole('button', { name: /^Display cable/ }).click();
  await button(page, 'Remove from list').click();
  await page.getByText('This list is empty.', { exact: false }).waitFor();
  expect((await list()).entries).toEqual([]);
});

it('adds a selection, remembers the list and asks before using a quantity across lists', async () => {
  const page = await phone();
  const clips = await app.add({ name: 'Display clips', type: 'consumable', quantity: 8, parent: bin.id });
  await page.goto('/?q=Display');
  await button(page, 'Select items').click();
  await button(page, 'Select all 2').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Add to pick list' }).click();
  await page.getByLabel('New list name').fill('For Jo');
  await page.getByRole('spinbutton').fill('4');
  await button(page, 'Create and add').click();
  await page.getByRole('link', { name: 'Open list' }).click();
  await button(page, 'Gather Display clips').click();
  await page.getByRole('spinbutton').fill('2');
  await button(page, 'Gather 2').click();
  await page.getByText('1 of 2').waitFor();
  const rows = (await list()).entries;
  expect(rows.find((row) => row.id === clips.id)).toMatchObject({ requested: 4, gathered: 2 });
  await page.goto(`/${clips.code}`);
  await button(page, 'Add to pick list').click();
  await page.getByText(/Already on this list/).waitFor();
  await button(page, 'New list').click();
  await page.getByText('Already on: For Jo').waitFor();
});

it('offers a choice for a partial code, offers to add another item, then previews a move and can undo it', async () => {
  await makeList();
  const page = await phone();
  const place = await app.add({ name: 'Office', type: 'location' });
  const scan = async (code: string) => {
    await button(page, 'Scan an item').click();
    await page.getByLabel('Enter a code').fill(code);
    await button(page, 'Find').click();
  };
  await page.goto('/picks/1');
  await scan(`#${cable.id.slice(0, 4)}`);
  await page.getByText('Choose the matching thing.').waitFor();
  expect((await list()).entries[0]!.gathered).toBe(0);
  await button(page, 'Cancel').click();
  await scan(bin.code);
  await button(page, 'Add to this list').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
  await button(page, 'Gather Blue tote').waitFor();
  await scan(cable.code);
  await button(page, 'Finish (1)').click();
  await button(page, 'Move to a place').click();
  await page.getByText('Office', { exact: true }).first().click();
  await button(page, 'Confirm finish').waitFor();
  expect((await app.thing(cable.id)).parent).toBe(bin.id);
  await button(page, 'Confirm finish').click();
  await button(page, 'Undo finish').waitFor();
  expect((await app.thing(cable.id)).parent).toBe(place.id);
  await button(page, 'Undo finish').click();
  await button(page, 'Finish (1)').waitFor();
  expect((await app.thing(cable.id)).parent).toBe(bin.id);
});
