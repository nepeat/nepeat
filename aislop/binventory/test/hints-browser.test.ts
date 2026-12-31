import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import type { Thing } from '../src/shared/types.js';
import { openChromium } from './browser-app.js';
import { JPEG } from './photos.js';
import { fakeCamera, openScanner, serveScanApp } from './scan-browser-fixture.js';

const site = inject('site');
const closed = { width: 382, height: 580 };
const sizes = [closed, { width: 669, height: 867 }, { width: 951, height: 585 }, { width: 1104, height: 820 }];
const note = 'VGA cables, red trackball, beige mouse';
let app: Awaited<ReturnType<typeof serveScanApp>>;
let page: Page;
beforeEach(async () => {
  app = await serveScanApp(site);
  const context = await (await openChromium()).newContext({ baseURL: app.address, viewport: closed, hasTouch: true });
  page = await context.newPage();
});
afterEach(async () => {
  await page?.context().close();
  await app?.close();
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const newHint = () => page.getByRole('link', { name: 'Photo of contents', exact: true });
const field = () => page.getByLabel('What’s in here?');
const photo = async () => {
  await page.locator('.hint-capture input').setInputFiles({ name: 'contents.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(JPEG) });
  await page.locator('.hint-capture img').waitFor();
};
const enter = async (lent = false) => {
  await page.goto(`/${app.bin.code}`);
  if (!lent) await button('More').tap();
  await newHint().tap();
  await field().waitFor();
};
const hint = async () => (await app.running.detail(app.bin.id)).hint;
const saved = () => page.locator('.place-hint .hint-by').waitFor();

it('keeps the first hint with the place actions above the tabs on a closed phone', async () => {
  const { running, bin } = app;
  const shelf = await running.send('POST', '/api/shelves', { name: 'Tool rack', tiers: 3 });
  const [rack, level] = await shelf.json() as [Thing, Thing];
  const { splitVersion } = await running.detail(bin.id);
  await running.send('POST', `/api/things/${bin.id}/split`, { split: { axis: 'across', cuts: [3] }, version: splitVersion });
  const [slot] = (await running.detail(bin.id)).contents;
  const item = await running.add({ name: 'Drill', parent: slot!.id });
  const check = async (place: Thing, lent = false) => {
    await page.goto(`/${place.code}`);
    if (place === bin && !lent) await button('More').tap();
    const action = page.locator('.buttons').getByRole('link', { name: 'Photo of contents' });
    await action.waitFor();
    await page.evaluate('document.fonts.ready');
    const { y, height } = (await action.boundingBox())!;
    const tabs = (await page.getByRole('navigation', { name: 'Main' }).boundingBox())!;
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y + height).toBeLessThanOrEqual(tabs.y);
    expect(await action.getAttribute('href')).toBe(`/hint/${place.code}`);
    expect(await page.locator('.place-hint').count()).toBe(0);
  };
  for (const place of [bin, slot!, app.shelf, rack, level]) await check(place);
  const { lendVersion } = await running.detail(bin.id);
  expect((await running.send('POST', `/api/loans/${bin.id}`, { borrower: 'Ali', version: lendVersion })).ok).toBe(true);
  await check(bin, true);
  await page.goto(`/${item.code}`);
  await page.getByRole('heading', { name: item.name }).waitFor();
  expect(await newHint().count()).toBe(0);
});

it('opens the camera only on request, and saves and scans again in one tap', async () => {
  await page.context().close();
  const browser = await openChromium([fakeCamera, '--use-fake-ui-for-media-stream']);
  ({ page } = await openScanner(browser, app.address, '/scan'));
  const cameras = () => page.evaluate('window.camera.asked');
  expect(await cameras()).toBe(0);
  expect(await button('Scan to leave a photo or note').count()).toBe(0);
  await button('Open camera').click();
  await expect.poll(cameras).toBe(1);
  await page.getByRole('textbox', { name: 'Code, name or serial' }).fill(app.bin.code);
  await page.keyboard.press('Enter');
  await page.waitForURL(`**/${app.bin.code}`);
  await button('More').click();
  await newHint().click();
  await field().fill(note);
  await expect.poll(() => page.evaluate('window.camera.live()')).toBe(0);
  expect(await cameras()).toBe(1);
  await button('Save & scan next').click();
  await expect.poll(cameras).toBe(2);
  await expect.poll(hint).toMatchObject({ note, photo: null });
  const next = await app.running.add({ type: 'bin', name: 'Spare tools' });
  await page.getByRole('textbox', { name: 'Code or name of the place' }).fill(next.code);
  await page.keyboard.press('Enter');
  await page.waitForURL(`**/hint/${next.code}`);
  expect(await field().inputValue()).toBe('');
  await expect.poll(() => page.evaluate('window.camera.live()')).toBe(0);
  await button('Saw it empty').click();
  await button('Save & scan next').click();
  await expect.poll(cameras).toBe(3);
  await page.reload();
  await button('Open camera').waitFor();
  expect(await cameras()).toBe(0);
});

it('keeps a photo and words through a closed tab, and sends only saved hints after reconnecting', async () => {
  await enter();
  const context = page.context();
  await context.setOffline(true);
  await photo();
  await field().fill(note);
  await button('Discard draft').waitFor();
  await page.getByRole('link', { name: app.bin.name }).tap();
  await page.getByRole('link', { name: 'Unfinished hint' }).tap();
  await page.getByText(note, { exact: false }).waitFor();
  await page.close();
  await context.setOffline(false);
  page = await context.newPage();
  await page.goto('/');
  await page.getByRole('link', { name: 'Unfinished hint' }).tap();
  await page.getByRole('link', { name: 'Resume' }).tap();
  await page.locator('.hint-capture img').waitFor();
  expect(await field().inputValue()).toBe(note);
  expect(await hint()).toBeNull();
  await context.setOffline(true);
  await button('Save').tap();
  await button('Try again').waitFor();
  expect(await hint()).toBeNull();
  await page.close();
  await context.setOffline(false);
  page = await context.newPage();
  await page.goto(`/${app.bin.code}`);
  await saved();
  expect(await hint()).toMatchObject({ note, actor: 'demo', photo: { actor: 'demo' } });
  await expect.poll(() => page.evaluate('document.querySelector(".place-hint img")?.naturalWidth')).toBeGreaterThan(0);
});

it('keeps a newer household hint when a draft conflicts, and makes the draft editable', async () => {
  await enter();
  await field().fill('Clips');
  await button('Discard draft').waitFor();
  const other = await (await openChromium()).newPage({ baseURL: app.address });
  try {
    await other.goto(`/hint/${app.bin.code}`);
    await other.getByLabel('What’s in here?').fill('Wire');
    await other.getByRole('button', { name: 'Save', exact: true }).click();
    await other.locator('.place-hint .hint-by').waitFor();
  } finally {
    await other.close();
  }
  await button('Save').tap();
  await page.getByRole('link', { name: 'Resume hint' }).tap();
  await page.getByText('See the current hint').waitFor();
  expect(await field().inputValue()).toBe('Clips');
  expect(await hint()).toMatchObject({ note: 'Wire' });
  await field().fill('Wire and clips');
  await button('Save').tap();
  await expect.poll(hint).toMatchObject({ note: 'Wire and clips' });
});

it('shows a dated hint below real things without changing their list or suggesting an item', async () => {
  await app.running.add({ name: 'Wireless trackball' });
  await enter();
  await photo();
  await field().fill(note);
  const clear = await button('Clear photo').boundingBox();
  const retake = await button('Replace photo').boundingBox();
  expect(clear!.y + clear!.height).toBeLessThan(retake!.y);
  await button('Save').tap();
  await saved();
  const room = await app.running.add({ type: 'location', name: 'Studio' });
  await app.running.move(app.bin.id, room.id);
  for (const viewport of sizes) {
    await page.setViewportSize(viewport);
    await page.goto('/?q=trackball');
    const hints = page.locator('.hint-results');
    await hints.getByText(note).waitFor();
    const real = page.locator('.rows-search > li').filter({ hasText: 'Wireless trackball' });
    expect((await real.boundingBox())!.y).toBeLessThan((await hints.boundingBox())!.y);
    expect(await page.locator('.rows-search > li:not(.rows-head)').count()).toBe(1);
    expect(await hints.innerText()).toContain('Studio');
    expect(await hints.innerText()).toMatch(/Seen in a photo on .*20\d\d by demo/);
    expect(await hints.innerText()).not.toContain('changed since');
    expect(await hints.getByRole('button').count()).toBe(0);
    expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(viewport.width);
  }
  await page.locator('.hint-path').click();
  await saved();
  await page.locator('.place-hint img').click();
  await page.locator('.viewer img').waitFor();
  expect(await page.locator('.viewer').count()).toBe(1);
  await page.keyboard.press('Escape');
  await page.locator('.viewer').waitFor({ state: 'detached' });
  await button('Add an item here').click();
  expect(await page.locator('dialog input[name=name]').inputValue()).toBe(note);
  expect(await app.running.search('trackball')).toHaveLength(1);
});

it('distinguishes a failed hint lookup from an inventory search failure', async () => {
  await page.route('**/api/hints?*', (route) => route.abort());
  await page.goto('/?q=Tote');
  await page.getByText('Could not check photos and notes for “Tote”.').waitFor();
  await page.locator('.rows-search .row').filter({ hasText: 'Tote' }).waitFor();
  expect(await page.getByRole('alert').count()).toBe(0);
  await page.getByRole('searchbox').fill('Loose clips');
  await page.getByText('Could not check photos and notes for “Loose clips”.').waitFor();
  expect(await page.locator('.rows-search .row').count()).toBe(0);
  expect(await page.getByText('Nothing matches', { exact: false }).count()).toBe(0);
});

it('separates never looked, empty and photo only, and replaces and removes without prompts', async () => {
  await enter();
  await button('Saw it empty').tap();
  await button('Save').tap();
  await page.getByText('Looked inside · It was empty').waitFor();
  expect(await newHint().count()).toBe(0);
  await page.getByRole('link', { name: 'Edit hint' }).tap();
  await photo();
  await button('Save').tap();
  await page.locator('.place-hint img').waitFor();
  const first = (await hint())!;
  expect(first.empty).toBe(false);
  expect(first.note).toBe('');
  await page.getByRole('link', { name: 'Edit hint' }).tap();
  await photo();
  await field().fill(note);
  await button('Save').tap();
  await page.locator('.place-hint').getByText(note).waitFor();
  expect((await hint())?.photo?.id).not.toBe(first.photo?.id);
  await button('Remove photo').tap();
  await expect.poll(hint).toMatchObject({ note, photo: null });
  await page.goto('/?q=beige');
  await page.locator('.hint-results').getByText(note).waitFor();
  expect(await page.getByText('Add an item', { exact: true }).count()).toBe(0);
  await page.locator('.hint-path').tap();
  await button('Remove hint').tap();
  await button('More').tap();
  await newHint().waitFor();
  expect(await page.locator('.place-hint').count()).toBe(0);
  expect(await hint()).toBeNull();
});

it('does not offer to add something to a place that is lent out', async () => {
  await app.running.send('POST', `/api/loans/${app.bin.id}`, { borrower: 'Ali', version: (await app.running.detail(app.bin.id)).lendVersion });
  await enter(true);
  await field().fill('Spare straps');
  await button('Save').tap();
  await saved();
  await page.getByText('Spare straps').waitFor();
  await button('Remove hint').waitFor();
  expect(await button('Add an item here').count()).toBe(0);
});
