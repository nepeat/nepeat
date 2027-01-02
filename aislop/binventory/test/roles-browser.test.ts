import type { Page } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';
import { addMember, setWriter } from '../src/server/households.js';
import type { Household, HouseholdInvite, Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { fill, newLogin, type Home } from './crossing-data.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let home: Home;
let member: { userId: number; loginId: number };
let refused: string[];

beforeAll(async () => {
  app = await serveBrowserApp(inject('site'));
  const { running } = app;
  home = await fill(running, running.open(), 'KINGFISHER', 1, 1, running.loginId);
  member = await newLogin(running, 'mia');
  await addMember(running.db, 1, member.userId, { writer: false });
});
afterAll(() => app.close());
beforeEach(async ({ onTestFinished }) => {
  await setWriter(app.running.db, 1, member.userId, false);
  await app.signInAs(member.loginId);
  const context = await (await openChromium()).newContext({ baseURL: app.address, viewport: { width: 382, height: 740 } });
  page = await context.newPage();
  refused = [];
  watch(page);
  onTestFinished(() => context.close());
});

const watch = (tab: Page) => tab.on('response', (response) => {
  if (response.status() === 403) refused.push(`${response.request().method()} ${response.url()}`);
});
const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
const link = (name: string) => page.getByRole('link', { name, exact: true });
const shown = (path: string) => page.goto(path, { waitUntil: 'networkidle' });
const FOR_WRITERS = /^(Edit|Add|Add an item|Add a type|Add an order|Add a location|Add note|New item|Discard|Delete|Delete the order|Split|Dividers|Rename|Unlink|Add a photo|Add a receipt|Photo of contents|Edit hint|Manage printers|Create invite|Receive|For sale|Dispose)$/;

it('offers a member nothing on any page that the server refuses', async () => {
  const { running } = app;
  const all = await running.db.all<{ id: string }>('SELECT id FROM things WHERE removed_at IS NULL');
  const codes = await Promise.all(all.map(async ({ id }) => (await running.thing(id)).code));
  const paths = [
    '/', '/places', '/types', '/orders', `/orders/${home.order}`, '/picks', '/loans', '/labels', '/history', '/count', '/scan', '/move',
    '/stow', '/list/dates', '/list/low', '/return-checks', '/cat', '/pace', '/account', '/account/household', ...codes.map((code) => `/${code}`),
  ];
  const visits = [{ width: 382, height: 740 }, { width: 1280, height: 800 }].flatMap((size) => paths.map((path) => ({ size, path })));
  await Promise.all(Array.from({ length: 8 }, async () => {
    const tab = await page.context().newPage();
    watch(tab);
    for (let next = visits.shift(); next; next = visits.shift()) {
      await tab.setViewportSize(next.size);
      await tab.goto(next.path, { waitUntil: 'networkidle' });
      const names = await tab.locator('button:visible, a:visible').evaluateAll((all) => all.map((each) => each.getAttribute('aria-label') ?? each.textContent!.trim()));
      expect.soft(names.filter((name) => FOR_WRITERS.test(name)), `${next.path} at ${next.size.width}`).toEqual([]);
    }
  }));
  expect(refused).toEqual([]);
}, 60_000);

it('tells a member who opens an address for writers, and shows a writer the page as soon as an owner allows it', async () => {
  const lamp = await app.running.add({ name: 'Lamp' });
  for (const path of ['/new', `/${lamp.code}/edit`, '/types/new', '/orders/new', '/scripts', '/printer', '/suggestions', '/attributes']) {
    await shown(path);
    expect.soft(await page.locator('main').innerText(), path).toContain('Only writers can do this.');
  }
  await shown(`/${lamp.code}`);
  await page.getByRole('main').getByRole('link', { name: 'Move', exact: true }).waitFor();
  expect(await link('Edit').count()).toBe(0);
  expect((await app.running.send('POST', '/api/household', { action: 'role', person: member.userId, role: 'writer' })).status).toBe(204);
  await link('Edit').waitFor();
  expect(refused).toEqual([]);
});

it('lets a member move, count and take stock', async () => {
  const [from, to] = [await app.running.add({ type: 'bin', name: 'Lilac tote' }), await app.running.add({ type: 'bin', name: 'Olive tote' })];
  const lamp = await app.running.add({ name: 'Reading lamp', parent: from.id });
  const nails = await app.running.add({ type: 'consumable', name: 'Brass nails', quantity: 5, parent: from.id });
  await shown(`/${nails.code}`);
  await button('Take 1').click();
  await expect.poll(async () => (await app.running.thing(nails.id)).quantity).toBe(4);
  await shown(`/move?from=${lamp.code}`);
  const field = page.getByRole('textbox').first();
  await field.fill(to.code);
  await field.press('Enter');
  await expect.poll(async () => (await app.running.thing(lamp.id)).parent).toBe(to.id);
  expect(refused).toEqual([]);
});

it('lets a member type what they counted, check it after somebody was quicker, and undo it', async () => {
  const screws = await app.running.add({ type: 'consumable', name: 'Wood screws', quantity: 40 });
  const quantity = async () => (await app.running.thing(screws.id)).quantity;
  const field = page.getByLabel('New count', { exact: true });
  const main = page.getByRole('main');
  await shown(`/${screws.code}`);
  await main.getByRole('button', { name: 'Count', exact: true }).click();
  expect(await field.inputValue()).toBe('40');
  await app.running.act(screws.id, 'pick', { take: 2 });
  await field.fill('37');
  await button('Save count').click();
  await page.getByText('There are 38 now, because somebody changed it. Check your count.').waitFor();
  await button('Review latest').click();
  await page.getByRole('dialog').getByText('38 left').waitFor();
  expect(await field.inputValue()).toBe('37');
  await button('Save count').click();
  await page.getByText('Corrected count from 38 to 37').waitFor();
  expect(await quantity()).toBe(37);
  await button('Undo count correction').click();
  await page.getByText('Undid count correction from 37 to 38').waitFor();
  expect(await quantity()).toBe(38);
  expect(await button('Undo count correction').count()).toBe(0);
  expect(refused).toEqual([]);
});

it('lends to a member or to a typed name in one field, and shows what one has first', async () => {
  const [drill, saw] = [await app.running.add({ name: 'Cordless drill' }), await app.running.add({ name: 'Hand saw' })];
  const field = page.getByLabel('Lend to', { exact: true });
  const lend = page.getByRole('dialog').getByRole('button', { name: 'Lend', exact: true });
  const loan = async (thing: Thing) => (await app.running.thing(thing.id)).loan;
  await shown(`/${drill.code}`);
  await button('Lend to a friend').click();
  await button('mia (you)').click();
  await page.getByText('In this space').waitFor();
  await lend.click();
  await expect.poll(() => loan(drill)).toMatchObject({ borrower: 'mia', member: member.userId });
  await shown(`/${saw.code}`);
  await button('Lend to a friend').click();
  await button('mia (you)').click();
  await field.fill('mia');
  await button('mia (you)').waitFor();
  await field.fill('Alder');
  await lend.click();
  await expect.poll(() => loan(saw)).toMatchObject({ borrower: 'Alder' });
  expect(await loan(saw)).not.toHaveProperty('member');
  await shown('/loans');
  expect((await page.locator('.loan-list h2').allInnerTexts())[0]).toBe('mia (you)');
  expect(refused).toEqual([]);
});

it('invites a member unless the owner chooses a writer, and changes what somebody is', async () => {
  await app.signInAs(app.running.loginId);
  const invites = async () => (await app.running.get<{ rows: HouseholdInvite[] }>('/api/household/invites')).rows.map(({ role }) => role);
  const before = (await invites()).length;
  await shown('/account/household');
  expect(await page.getByLabel('Member', { exact: true }).isChecked()).toBe(true);
  await button('Create invite').click();
  await expect.poll(async () => (await invites())[0]).toBe('member');
  await page.getByText('Writer', { exact: true }).last().click();
  await button('Create invite').click();
  await expect.poll(invites).toHaveLength(before + 2);
  expect((await invites())[0]).toBe('writer');
  const restricted = async () => (await app.running.get<Household>('/api/household')).people.find(({ name }) => name === 'mia')!.restricted;
  for (const [role, expected] of [['writer', undefined], ['member', true]] as const) {
    await button('Manage mia').click();
    await button(`Make ${role}`).click();
    await page.getByRole('dialog').filter({ hasText: `Make mia a ${role}?` }).getByRole('button', { name: `Make ${role}`, exact: true }).click();
    await expect.poll(restricted).toBe(expected);
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
  }
});
