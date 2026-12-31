import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { shown } from './helpers.js';
import { typeLikeScanner } from './scanner.js';

const site = inject('site');
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;

beforeEach(async () => {
  app = await serveBrowserApp(site);
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
});
afterEach(async () => {
  await page?.context().close();
  await app?.close();
});

const entry = () => page.locator('main .entry input');
async function type(text: string) {
  await entry().fill(text);
  await entry().press('Enter');
}

it.each(['Move', 'Stow'])('names the old place and puts an item back from %s', async (action) => {
  const old = await app.running.add({ type: 'bin', name: 'Meter case' });
  const bin = await app.running.add({ type: 'bin', name: 'Cable tote' });
  const meter = await app.running.add({ name: 'Multimeter', parent: old.id });
  const moving = action === 'Move';
  await page.goto(moving ? `/move?from=${meter.code}` : `/stow/${bin.code}`);
  await page.getByLabel(moving ? 'Code or name of the new place' : 'What are you putting in?').waitFor();
  await entry().pressSequentially(moving ? bin.name : meter.name, { delay: 95 });
  await page.getByRole('button', { name: moving ? /Cable tote/ : /Multimeter/ }).first().tap();
  await page.getByText(moving ? 'is now here:' : 'Stowed just now (1)').waitFor();
  expect((await app.running.thing(meter.id)).parent).toBe(bin.id);
  const undo = page.getByRole('button', { name: /^Undo/ });
  expect(await undo.count()).toBe(1);
  expect(await page.locator(moving ? '.notice-good' : 'main .rows').innerText()).toContain(old.name);
  if (!moving) expect(await undo.evaluate((el) => el.closest('li')!.getBoundingClientRect().right - el.getBoundingClientRect().right)).toBeGreaterThanOrEqual(8);
  await undo.tap();
  await expect.poll(() => app.running.thing(meter.id)).toEqual(meter);
  if (!moving) await page.getByText('Stowed just now (1)').waitFor({ state: 'hidden' });
});

it.each([['Sold', 'Sell?', 'sold'], ['Gave it away', 'Give away?', 'given_away']])(
  'confirms %s before removing the item and offers its old place on Undo', async (label, question, state) => {
    const bin = await app.running.add({ type: 'bin', name: 'Field kit' });
    const lamp = await app.running.add({ name: 'Lamp', parent: bin.id });
    await page.goto(`/${lamp.code}`);
    await page.getByText('Sell or get rid of it', { exact: true }).tap();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button(label).tap();
    await expect.poll(() => button(question).count(), { timeout: 1500 }).toBe(1);
    expect((await button(question).boundingBox())!.width).toBeGreaterThanOrEqual(44);
    expect(await app.running.thing(lamp.id)).toEqual(lamp);
    await button(question).tap();
    await button('Undo').waitFor();
    expect(await app.running.thing(lamp.id)).toMatchObject({ parent: null, state });
    expect(await page.locator('.notice-warn').innerText()).toContain(bin.name);
    await button('Undo').tap();
    await expect.poll(() => app.running.thing(lamp.id)).toEqual(lamp);
  },
);

it.each(['give away', 'delete'])('retries %s with the same key when only the reply was lost', async (action) => {
  const lamp = await app.running.add({ name: 'Lamp' });
  const deleting = action === 'delete';
  await page.goto(`/${lamp.code}${deleting ? '/edit' : ''}`);
  const path = `**/api/things/${lamp.id}${deleting ? '?version=*' : '/liquidate'}`;
  const keys: (string | undefined)[] = [];
  await page.route(path, async (route) => {
    keys.push(route.request().headers()['idempotency-key']);
    if (keys.length > 1) return route.continue();
    await route.fetch();
    await route.abort();
  });
  if (!deleting) await page.getByText('Sell or get rid of it', { exact: true }).tap();
  const save = async () => {
    await page.locator('main').getByRole('button', { name: deleting ? 'Delete' : 'Gave it away', exact: true }).tap();
    const where = deleting ? page.getByRole('dialog') : page.locator('main');
    await where.getByRole('button', { name: deleting ? 'Delete' : 'Give away?', exact: true }).tap();
  };
  await save();
  await page.getByText(/No connection/).waitFor();
  await save();
  if (deleting) await page.waitForURL(app.address + '/');
  else await page.getByRole('button', { name: 'Undo', exact: true }).waitFor();
  expect(keys[0]).toBeTruthy();
  expect(keys).toEqual([keys[0], keys[0]]);
});

it('retires a lost sale key when the page sees the sale and it is undone', async () => {
  const lamp = await app.running.add({ name: 'Desk lamp' });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const sell = async () => {
    await page.getByText('Sell or get rid of it', { exact: true }).tap();
    await button('Sold').tap();
    await button('Sell?').tap();
  };
  await page.goto(`/${lamp.code}`);
  await page.route('**/liquidate', async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await sell();
  await page.getByText(/No connection/).waitFor();
  await page.evaluate('dispatchEvent(new Event("binventory:returned"))');
  await button('Undo').tap();
  await sell();
  await button('Undo').waitFor();
  expect((await app.running.thing(lamp.id)).state).toBe('sold');
});

it('keeps the serial and asset tag in view for the selected unit and the ones just stowed', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Transit box' });
  const unit = await app.running.add({ name: 'Network switch', serialNumber: 'SW-204', assetTag: 'LAB-14' });
  const other = await app.running.add({ name: unit.name, serialNumber: 'SW-205' });
  await page.goto('/move');
  await type(unit.code);
  await page.locator('.moving').waitFor();
  expect(await page.locator('.moving .number b').allTextContents()).toEqual(['SW-204', 'LAB-14']);
  await page.goto(`/stow/${bin.code}`);
  await type(unit.code);
  await page.getByText('Stowed just now (1)').waitFor();
  await type(other.code);
  await page.getByText('Stowed just now (2)').waitFor();
  expect(await page.locator('main .rows .number b').allTextContents()).toEqual(['SW-205', 'SW-204', 'LAB-14']);
});

it('acknowledges the current place by address or scanner without submitting a move', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Field kit' });
  const item = await app.running.add({ name: 'Radio', parent: bin.id });
  const before = await app.running.detail(item.id);
  const moves: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/move')) moves.push(request.url());
  });
  await page.goto(`/move?from=${item.code}`);
  const reset = page.getByRole('button', { name: 'Move something else' });
  await reset.waitFor();
  for (const scan of [false, true]) {
    if (scan) await typeLikeScanner(page, `${bin.code}\n`);
    else await type(`${app.address}/${bin.code}`);
    const notice = page.locator('.notice-good');
    await notice.waitFor();
    expect(await notice.locator('p').textContent()).toBe(`${shown(item)} is already in ${shown(bin)}. No move needed.`);
    expect(await entry().inputValue()).toBe('');
    expect(await page.locator('.matches .row, .notice-bad, .notice-warn').count()).toBe(0);
    if (!scan) {
      await page.getByRole('button', { name: 'Choose another place' }).click();
      await notice.waitFor({ state: 'hidden' });
      expect(await entry().evaluate((input) => input === input.ownerDocument.activeElement)).toBe(true);
    }
  }
  await reset.click();
  await page.getByLabel('Code or name to move').waitFor();
  expect(moves).toEqual([]);
  const after = await app.running.detail(item.id);
  expect(after.version).toBe(before.version);
  expect(after.history).toEqual(before.history);
});

it('does not say that something is still there after another device moved it', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Field kit' });
  const other = await app.running.add({ type: 'bin', name: 'Attic box' });
  const item = await app.running.add({ name: 'Radio', parent: bin.id });
  await page.goto(`/move?from=${item.code}`);
  await page.getByRole('button', { name: 'Move something else' }).waitFor();
  await app.running.move(item.code, other.id);
  await type(bin.code);
  await page.getByText('has moved since then').waitFor();
  expect(await page.getByText('No move needed').count()).toBe(0);
  await page.locator('.moving').getByText('Attic box').waitFor();
  await type(bin.code);
  await page.getByText('is now here:').waitFor();
  expect((await app.running.thing(item.code)).parent).toBe(bin.id);

  const pouch = await app.running.add({ type: 'bin', name: 'Pouch', parent: bin.id });
  await page.goto(`/${pouch.code}/edit`);
  await page.getByRole('button', { name: 'Move it', exact: true }).click();
  await app.running.move(pouch.code, other.id);
  await type(bin.code);
  await page.getByText('has moved since then').waitFor();
  expect(await page.getByText('No move needed').count()).toBe(0);
});

it('distinguishes a destination that cannot be used from one that does not exist', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Field kit' });
  const inner = await app.running.add({ type: 'bin', name: 'Pouch', parent: bin.id });
  await page.goto(`/move?from=${bin.code}`);
  await page.getByRole('button', { name: 'Move something else' }).waitFor();
  for (const [place, reason] of [[bin, 'cannot be moved into itself'], [inner, 'is inside']] as const) {
    await type(place.code);
    await page.locator('.row-problem').filter({ hasText: reason }).waitFor();
    expect(await page.locator('.matches .asked').innerText()).toBe('1 match.');
  }
  await type('missing destination');
  await page.getByText('Nothing matches “missing destination”.').waitFor();
});

it('starts a batch at the exact move destination without starting the camera or moving another thing', async () => {
  const room = await app.running.add({ type: 'location', name: 'Workshop' });
  const bin = await app.running.add({ type: 'bin', name: 'Field kit', parent: room.id, split: { axis: 'across', cuts: [3] } });
  const slot = (await app.running.detail(bin.code)).contents[0]!;
  const item = await app.running.add({ name: 'Radio' });
  await page.goto('/move');
  await type(item.code);
  await page.getByLabel('Code or name of the new place').waitFor();
  await type(slot.code);
  const more = page.getByRole('link', { name: 'Stow more here' });
  await more.tap();
  await page.waitForURL(`**/stow/${slot.code}`);
  await page.getByRole('button', { name: 'Open camera' }).waitFor();
  expect((await app.running.detail(slot.code)).contents.map((thing) => thing.id)).toEqual([item.id]);
  await page.goto(`/move?from=${bin.code}`);
  await page.getByRole('button', { name: 'Let it stand on its own' }).click();
  await page.locator('.notice-good').getByText('On its own').waitFor();
  expect(await more.count()).toBe(0);
});

it('acknowledges a repeat stow and explains a repeated tick', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Field kit' });
  const item = await app.running.add({ name: 'Radio', parent: bin.id });
  await page.goto(`/stow/${bin.code}`);
  await type(item.code);
  await page.locator('.notice-good').filter({ hasText: 'No move needed' }).waitFor();
  expect(await entry().inputValue()).toBe('');
  await page.goto(`/count/${bin.code}`);
  await page.locator('.ticks input').check();
  await type(item.code);
  await page.getByText('Already ticked.').waitFor();
  expect(await page.locator('.matches .asked').innerText()).toBe('1 match.');
});

it('puts a moved bin back with one tap but never overwrites another move', async () => {
  const room = await app.running.add({ type: 'location', name: 'Basement' });
  const shelf = await app.running.add({ type: 'bin', name: 'Drawer', portable: false, parent: room.id });
  const bin = await app.running.add({ type: 'bin', name: 'Box', parent: room.id });
  const undo = page.getByRole('button', { name: 'Undo move' });
  for (const changed of [false, true]) {
    await page.goto(`/move?from=${bin.code}`);
    await page.getByLabel('Code or name of the new place').waitFor();
    await type(shelf.code);
    await undo.waitFor();
    if (changed) await app.running.move(bin.code, null);
    await undo.tap();
    await page.getByText(changed ? /was moved or counted again/ : /is back here:/).waitFor();
    expect((await app.running.thing(bin.code)).parent).toBe(changed ? null : room.id);
    expect(await undo.count()).toBe(0);
  }
});

it('keeps Undo after a lost connection, also when only the answer was lost', async () => {
  const room = await app.running.add({ type: 'location', name: 'Basement' });
  const drawer = await app.running.add({ type: 'bin', name: 'Drawer', parent: room.id });
  const bin = await app.running.add({ type: 'bin', name: 'Box', parent: room.id });
  const undo = page.getByRole('button', { name: 'Undo move' });
  for (const arrives of [false, true]) {
    await page.goto(`/move?from=${bin.code}`);
    await page.getByLabel('Code or name of the new place').waitFor();
    await type(drawer.code);
    await undo.waitFor();
    await page.route('**/move/undo', async (route) => {
      if (arrives) await route.fetch();
      await route.abort();
    }, { times: 1 });
    await undo.tap();
    await page.getByText('No connection.').waitFor();
    expect((await app.running.thing(bin.code)).parent).toBe(arrives ? room.id : drawer.id);
    await undo.tap();
    await page.getByText('is back here:').waitFor();
    expect(await page.getByRole('alert').count()).toBe(0);
    expect(await undo.count()).toBe(0);
    expect((await app.running.thing(bin.code)).parent).toBe(room.id);
  }
});
