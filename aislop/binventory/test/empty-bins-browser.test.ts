import { expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';

it('retains ticks when a drawer empties mid-count and shows the reserved opening afterwards', async () => {
  const app = await serveBrowserApp(inject('site'));
  const browser = await openChromium();
  const page = await browser.newPage({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
  try {
    const frame = await app.running.add({ type: 'bin', name: 'Parts', organizer: [{ columns: 2, height: 1 }] });
    const drawer = await app.running.add({ type: 'bin', name: 'Washers', drawer: 'A1', parent: frame.id, hideWhenEmpty: true });
    const supply = await app.running.add({ type: 'consumable', name: 'Flat washers', quantity: 1, parent: drawer.id });
    await page.goto(`/count/${frame.code}`);
    await page.getByRole('checkbox', { name: /Washers/ }).check();
    await app.running.act(supply.id, 'pick', { take: 1 });
    await page.reload();
    await page.getByRole('button', { name: 'Compare (1 ticked)' }).click();
    await page.getByRole('button', { name: 'Save count' }).click();
    await page.getByText('1 confirmed, 0 moved here, 0 not seen.').waitFor();
    await page.goto(`/${frame.code}`);
    expect(await page.getByRole('button', { name: 'A1: hidden bin' }).isDisabled()).toBe(true);
    expect(await page.getByRole('button', { name: 'A2: no drawer' }).isEnabled()).toBe(true);
  } finally {
    await page.context().close();
    await app.close();
  }
});

it('marks an empty bin, finds it without a label and stows into its old place', async () => {
  const app = await serveBrowserApp(inject('site'));
  const browser = await openChromium();
  const page = await browser.newPage({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
  try {
    const room = await app.running.add({ name: 'Garage', type: 'location' });
    await page.goto(`/new?as=bin&in=${room.code}`);
    const toggle = page.getByRole('checkbox', { name: 'Hide when empty' });
    expect(await toggle.isChecked()).toBe(false);
    await page.getByLabel('Name', { exact: true }).fill('Packing tote');
    await toggle.check();
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByText('Empty and hidden').waitFor();
    const bin = await app.running.newest();
    expect(bin.parent).toBe(room.id);
    await page.goto('/places');
    await page.getByText('Hidden bins (1)').click();
    await page.getByText('Packing tote', { exact: true }).click();
    await page.getByRole('link', { name: 'Stow here' }).click();
    await page.getByRole('button', { name: 'New item' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name', { exact: true }).fill('Lantern');
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await expect.poll(async () => (await app.running.detail(bin.id)).contents.map(item => item.name)).toEqual(['Lantern']);
    await dialog.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => !history.state?.isOnTop);
    await page.goto(`/${room.code}`);
    await page.getByText('Packing tote', { exact: true }).first().waitFor();
    await page.goto(`/${bin.code}/edit`);
    expect(await toggle.isChecked()).toBe(true);
    await toggle.uncheck();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(async () => (await app.running.thing(bin.id)).hideWhenEmpty).toBeFalsy();
    await page.locator('.history').getByText('Hide when empty: Yes → No').waitFor();
  } finally {
    await page.context().close();
    await app.close();
  }
});
