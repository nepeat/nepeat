import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { rackScene } from '../dev/rack-scene.js';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
const site = inject('site');
beforeEach(async () => {
  app = await serveBrowserApp(site);
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
});
afterEach(async () => {
  await page?.close();
  await app?.close();
});

it('reads a photo, reviews a move, finds the lit bin from search and undoes everything', async () => {
  const { running } = app;
  const [rack, top, bottom] = await (await running.send('POST', '/api/shelves', { name: 'Workshop', tiers: 2 })).json() as [Thing, Thing, Thing];
  const bins = [];
  for (const [index, name] of ['Wire spools', 'Pulleys', 'Crimpers', 'Heat shrink', 'Bench leads', 'Fasteners'].entries()) {
    bins.push(await running.add({ type: 'bin', name, parent: index < 2 ? top.id : bottom.id }));
  }
  const scene = rackScene(bins.slice(0, 5), [top, bottom]);
  await page.goto(`/${rack.code}`);
  await page.getByRole('button', { name: 'Take rack photo' }).tap();
  await page.getByRole('button', { name: 'Camera', exact: true }).waitFor();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Upload photo' }).tap()]);
  await chooser.setFiles({ name: 'rack.jpg', mimeType: 'image/jpeg', buffer: scene.buffer });
  const dialog = page.locator('.rack-photo-dialog');
  await expect.poll(() => dialog.innerText(), { timeout: 5000 }).toContain('5 found · 1 to move · 1 not seen');
  expect(await dialog.innerText()).toContain('Fasteners');
  expect((await running.thing(bins[2]!.id)).parent).toBe(bottom.id);
  await dialog.getByRole('button', { name: 'Save & move 1' }).tap();
  await expect.poll(() => page.locator('.rack-full .rack-placed .box').count()).toBe(5);
  expect((await running.thing(bins[2]!.id)).parent).toBe(top.id);
  await page.goto('/?q=crimpers');
  await page.locator('.shelf-marker .shelf-spot').first().waitFor();
  await page.getByRole('link', { name: /Crimpers/ }).first().tap();
  await page.getByRole('button', { name: /Show on rack/ }).tap();
  const selected = dialog.locator('polygon.lit');
  await selected.waitFor();
  expect(await selected.getAttribute('aria-label')).toContain('Crimpers');
  await dialog.getByRole('button', { name: /Wire spools/ }).tap();
  await dialog.getByRole('link', { name: /Open Wire spools/ }).tap();
  await page.getByRole('heading', { name: 'Wire spools' }).waitFor();
  await page.goto(`/${rack.code}`);
  await page.getByRole('button', { name: 'Undo last photo' }).tap();
  await page.getByRole('button', { name: 'Undo', exact: true }).tap();
  await expect.poll(() => page.locator('.rack-roll').count()).toBe(0);
  expect((await running.thing(bins[2]!.id)).parent).toBe(bottom.id);
});

it('asks for the level without a place label and moves a whole bin only on confirmation', async () => {
  const { running } = app;
  const make = async (name: string) => (await (await running.send('POST', '/api/shelves', { name, tiers: 1 })).json()) as [Thing, Thing];
  const [, old] = await make('Outbuilding');
  const [rack, level] = await make('Studio');
  const box = await running.add({ type: 'bin', name: 'Lens box', parent: old.id });
  const lens = await running.add({ type: 'asset', name: 'Macro', parent: box.id });
  const scene = rackScene([box], [level], false);
  await page.goto(`/${rack.code}`);
  await page.locator('.rack-tools input[type=file]').first().setInputFiles({ name: 'one.jpg', mimeType: 'image/jpeg', buffer: scene.buffer });
  const dialog = page.locator('.rack-photo-dialog');
  const choice = dialog.getByLabel('Which level is this?');
  expect(await choice.inputValue()).toBe('');
  expect(await choice.locator('option').nth(1).innerText()).toContain('Studio');
  await choice.selectOption(level.id);
  await dialog.getByText(/→ Studio, Level 1/).waitFor();
  expect(await dialog.innerText()).toContain('Outbuilding');
  expect((await running.thing(box.id)).parent).toBe(old.id);
  await dialog.getByRole('button', { name: 'Save & move 1' }).tap();
  await page.locator('.rack-roll').waitFor();
  expect((await running.thing(lens.id)).path.map(({ id }) => id)).toEqual([rack.id, level.id, box.id]);
});

it('sends the same request again after losing the connection, and another one after a correction', async () => {
  const { running } = app;
  const [rack, level] = await (await running.send('POST', '/api/shelves', { name: 'Bench', tiers: 1 })).json() as [Thing, Thing];
  const bin = await running.add({ type: 'bin', name: 'Sleeves' });
  const scene = rackScene([bin], [level]);
  await page.goto(`/${rack.code}`);
  await page.locator('.rack-tools input[type=file]').first().setInputFiles({ name: 'rack.jpg', mimeType: 'image/jpeg', buffer: scene.buffer });
  const dialog = page.locator('.rack-photo-dialog');
  const save = dialog.getByRole('button', { name: /^Save/ });
  await save.waitFor();
  const keys: (string | undefined)[] = [];
  await page.route('**/rack-photo', async (route) => {
    keys.push(route.request().headers()['idempotency-key']);
    await (keys.length < 4 ? route.abort() : route.continue());
  });
  for (let sent = 1; sent <= 2; sent++) {
    await save.tap();
    await expect.poll(() => keys.length).toBe(sent);
    await dialog.getByText(/^No connection/).waitFor();
  }
  await dialog.getByRole('checkbox', { name: 'Review later' }).check();
  await save.tap();
  await expect.poll(() => keys.length).toBe(3);
  await dialog.getByText(/^No connection/).waitFor();
  await save.tap();
  await page.locator('.rack-roll').waitFor();
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
  expect(keys[3]).toBe(keys[2]);
  expect((await running.thing(bin.id)).parent).toBeNull();
});

it('can leave a move for Suggestions while saving the picture', async () => {
  const { running } = app;
  const [rack, level] = await (await running.send('POST', '/api/shelves', { name: 'Bench', tiers: 1 })).json() as [Thing, Thing];
  const bin = await running.add({ type: 'bin', name: 'Sleeves' });
  const scene = rackScene([bin], [level]);
  await page.goto(`/${rack.code}`);
  await page.locator('.rack-tools input[type=file]').first().setInputFiles({ name: 'rack.jpg', mimeType: 'image/jpeg', buffer: scene.buffer });
  const dialog = page.locator('.rack-photo-dialog');
  await dialog.getByRole('checkbox', { name: 'Review later' }).check();
  await dialog.getByRole('button', { name: 'Save rack photo' }).tap();
  await page.locator('.rack-roll').waitFor();
  expect((await running.thing(bin.id)).parent).toBeNull();
  expect((await running.detail(bin.id)).suggestions).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'place', value: level.id })]));
});

it('drags a corner, assigns an unread bin and removes an outline on the saved picture', async () => {
  const { running } = app;
  const [rack, level] = await (await running.send('POST', '/api/shelves', { name: 'Workshop', tiers: 1 })).json() as [Thing, Thing];
  const first = await running.add({ type: 'bin', name: 'First', parent: level.id });
  const extra = await running.add({ type: 'bin', name: 'Extra', parent: level.id });
  const scene = rackScene([first], [level]);
  await page.goto(`/${rack.code}`);
  await page.locator('.rack-tools input[type=file]').first().setInputFiles({ name: 'rack.jpg', mimeType: 'image/jpeg', buffer: scene.buffer });
  const modal = page.locator('.rack-photo-dialog');
  await modal.getByRole('button', { name: 'Adjust outlines' }).tap();
  const corner = modal.getByRole('button', { name: 'Top left' });
  const hit = (await corner.boundingBox())!;
  const before = await modal.locator('polygon.lit').getAttribute('points');
  await page.mouse.move(hit.x + hit.width / 2, hit.y + hit.height / 2);
  await page.mouse.down();
  await page.mouse.move(hit.x + hit.width / 2 + 14, hit.y + hit.height / 2 + 7, { steps: 4 });
  await page.mouse.up();
  const moved = await modal.locator('polygon.lit').getAttribute('points');
  expect(moved).not.toBe(before);
  await modal.getByLabel('Add outline').selectOption(extra.id);
  await modal.getByRole('button', { name: 'Save rack photo' }).tap();
  await page.locator('.rack-roll button').first().tap();
  const outline = modal.getByRole('button', { name: /First/ });
  expect(await outline.getAttribute('points')).toBe(moved);
  await outline.tap();
  await modal.getByRole('button', { name: 'Adjust outlines' }).tap();
  await modal.getByRole('button', { name: 'Remove outline' }).tap();
  await modal.getByRole('button', { name: 'Save outlines' }).tap();
  await expect.poll(() => page.locator('.rack-full .rack-placed .box').count()).toBe(1);
  expect(await page.locator('.rack-full .rack-placed').innerText()).toContain('Extra');
  expect(await running.thing(first.id)).toEqual(first);
});

it('keeps the four corner targets above the middle handle of a small stacked bin', async () => {
  const { running } = app;
  const [rack, level] = await (await running.send('POST', '/api/shelves', { name: 'Small parts', tiers: 1 })).json() as [Thing, Thing];
  const bin = await running.add({ type: 'bin', name: 'Washers', parent: level.id });
  const { buffer, input } = rackScene([bin], [level]);
  input.bins[0]!.box = [[.45, .43], [.55, .43], [.55, .57], [.45, .57]];
  const form = new FormData();
  form.set('input', JSON.stringify(input));
  form.set('photo', new Blob([new Uint8Array(buffer)], { type: 'image/jpeg' }));
  const result = await running.request(`/api/things/${rack.id}/rack-photo`, {
    method: 'POST', body: form, headers: { 'Idempotency-Key': crypto.randomUUID() },
  });
  expect(result.status).toBe(200);
  await page.goto(`/${rack.code}`);
  await page.locator('.rack-roll button').first().tap();
  await page.getByRole('button', { name: 'Adjust outlines' }).tap();
  for (const name of ['Top left', 'Top right', 'Bottom right', 'Bottom left']) {
    await page.getByRole('button', { name, exact: true }).tap({ trial: true });
  }
});
