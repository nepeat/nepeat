import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { tagOf } from './helpers.js';
import { typeLikeScanner } from './scanner.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 } });
});

afterEach(async () => {
  await page?.close();
  await app?.close();
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const tab = (name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true });

it('shows the whole name field above Add without scrolling on a closed phone', async () => {
  await page.goto('/new');
  const name = (await page.getByLabel('Name', { exact: true }).boundingBox())!;
  expect(name.y).toBeGreaterThanOrEqual(0);
  expect(name.y + name.height).toBeLessThan((await button('Add').boundingBox())!.y);
});

it('keeps Add disabled until the asset has a name, type, number or place', async () => {
  await page.goto('/new');
  const add = button('Add');
  expect(await add.isDisabled()).toBe(true);
  for (const label of [/^Name$/, /^Model$/, /^Serial number$/, /^Other numbers of this unit/, /^Asset tag/]) {
    const field = page.getByLabel(label);
    await field.fill('LAB-42');
    expect(await add.isEnabled()).toBe(true);
    await field.fill('   ');
    expect(await add.isDisabled()).toBe(true);
  }
  await page.getByText('Bin', { exact: true }).click();
  expect(await add.isEnabled()).toBe(true);
  await page.getByText('Asset', { exact: true }).click();
  expect(await add.isDisabled()).toBe(true);
});

it('puts a piece label on the asset and Amazon links on its type, then opens the same piece', async () => {
  const az = 'AZ:TESTUNIT0123456789ABCDEFGH';
  await page.goto('/scan');
  const search = page.getByLabel('Code, name or serial');
  await search.fill(az);
  await search.press('Enter');
  await button('Add it as an item').click();
  const serial = page.getByLabel('Serial number', { exact: true });
  await serial.waitFor();
  expect(page.url()).not.toContain('TESTUNIT');
  expect(await serial.inputValue()).toBe('');
  expect(await page.getByLabel(/^Other numbers of this unit/).inputValue()).toBe(az);
  await page.getByLabel('Name', { exact: true }).fill('Work lamp');
  await page.getByLabel(/^Part numbers/).fill('https://amazon.com/dp/b0test1234?tag=extra\nB0TEST1235\n087654321095');
  await button('Add').click();
  await page.waitForURL(/\/itm-/);
  await page.getByText('ASIN', { exact: true }).waitFor();
  const lamp = await app.running.newest();
  expect(lamp).toMatchObject({ product: { partNumbers: ['087654321095', 'B0TEST1234', 'B0TEST1235'] }, serialNumber: '', identifiers: [az] });
  await page.goto('/scan');
  await search.waitFor();
  await typeLikeScanner(page, `${az}\n`);
  await page.waitForURL(`/${lamp.code}`);
});

it('leaves a typed serial number where it is, also one with a check digit, and sorts only what a scanner reads', async () => {
  const serial = page.getByLabel('Serial number', { exact: true });
  const parts = page.getByLabel(/^Part numbers/);
  const name = page.getByLabel('Name', { exact: true });
  await page.goto('/new?as=asset');
  await name.fill('Meter');
  await serial.fill('12345670');
  await parts.pressSequentially('012-345-60457');
  await parts.press('Enter');
  await parts.pressSequentially('https://www.amazon.com/dp/B0TEST1234?ref=label');
  await name.click();
  expect(await serial.inputValue()).toBe('12345670');
  expect(await parts.inputValue()).toBe('012-345-60457\nB0TEST1234');
  await button('Add').click();
  await page.waitForURL(/\/itm-/);
  const meter = await app.running.newest();
  expect(meter).toMatchObject({ serialNumber: '12345670', product: { partNumbers: ['012-345-60457', 'B0TEST1234'] } });

  await page.goto(`/${meter.code}/edit`);
  await serial.click();
  await page.getByLabel(/^Asset tag/).fill('HOME-01');
  await button('Save').click();
  await page.waitForURL(`/${meter.code}`);
  expect(await app.running.thing(meter.code)).toMatchObject({ serialNumber: '12345670', assetTag: 'HOME-01', product: meter.product });

  await page.goto('/new?as=asset');
  await serial.click();
  await typeLikeScanner(page, '087654321095\n');
  await expect.poll(() => parts.inputValue()).toBe('087654321095');
  expect(await serial.inputValue()).toBe('');
});

it('explains an invalid asset price and lets the person correct it', async () => {
  await page.goto('/new?as=asset');
  await page.getByLabel('Name', { exact: true }).fill('Pocket lantern');
  const price = page.getByLabel('Price', { exact: true });
  await price.fill('12..50');
  await button('Add').click();
  expect(await page.getByRole('alert').allTextContents()).toContain('Enter a valid price, such as 12.50.');
  await price.click();
  await price.fill('13..51');
  await price.press('Enter');
  const checkAlert = async () => {
    const alert = (await page.getByRole('alert').boundingBox())!;
    expect(alert.y).toBeGreaterThanOrEqual(0);
    expect(alert.y + alert.height).toBeLessThan((await button('Add').boundingBox())!.y);
  };
  await checkAlert();
  await page.evaluate(`new Promise(resolve => {
    const input = document.activeElement;
    input.blur();
    input.focus();
    input.form.requestSubmit();
    requestAnimationFrame(resolve);
  })`);
  await checkAlert();
  expect(await app.running.search('lantern')).toEqual([]);
  await price.fill('12.50');
  await button('Add').click();
  await page.waitForURL(/\/itm-/);
  expect(await app.running.newest()).toMatchObject({ name: 'Pocket lantern', priceCents: 1250 });
});

async function choosePlace() {
  await button('Change').click();
  await page.getByRole('list', { name: 'Places' }).getByText('Toolbox').click();
}

async function resumeUnnamedAdd() {
  const bin = await app.running.add({ type: 'bin', name: 'Toolbox' });
  await page.goto('/new');
  await choosePlace();
  await page.route('**/api/things', async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await button('Add').click();
  await page.getByText(/^No connection/).waitFor();
  const saved = await app.running.newest();
  expect(saved).toMatchObject({ name: 'Asset', parent: bin.id });
  await tab('Find').click();
  await tab('Add').click();
  return saved;
}

it('retries the same unnamed asset after leaving Add without an answer', async () => {
  const saved = await resumeUnnamedAdd();
  await button('Add').click();
  await page.waitForURL(/\/itm-/);
  expect(await app.running.search('Asset')).toHaveLength(1);
  expect(new URL(page.url()).pathname).toBe(`/${saved.code}`);

  await tab('Add').click();
  await choosePlace();
  await button('Add').click();
  await page.waitForURL(/\/itm-/);
  expect(await app.running.search('Asset')).toHaveLength(2);
});

it('starts a new unnamed asset instead when asked to start over', async () => {
  await resumeUnnamedAdd();
  await page.getByText('Try Add again to check whether the last save went through.').waitFor();
  await button('Start over').click();
  await choosePlace();
  await button('Add').click();
  await page.waitForURL(/\/itm-/);
  expect(await app.running.search('Asset')).toHaveLength(2);
});

it('keeps the name and serial number when choosing a bin in the New item dialog', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Toolbox' });
  await page.goto('/stow');
  await button('New item').click();
  const dialog = page.getByRole('dialog', { name: 'New item' });
  const name = dialog.getByLabel('Name', { exact: true });
  const serial = dialog.getByLabel('Serial number', { exact: true });
  await name.fill('Cable tester');
  await serial.fill('TEST-047');
  await button('Change').click();
  await dialog.getByRole('list', { name: 'Places' }).getByText(tagOf(bin)).click();
  expect([await name.inputValue(), await serial.inputValue()]).toEqual(['Cable tester', 'TEST-047']);
  await button('Add').click();
  await dialog.waitFor({ state: 'detached' });
  expect(await app.running.newest()).toMatchObject({ name: 'Cable tester', serialNumber: 'TEST-047', parent: bin.id });
});

it('changes only the kind if it no longer fits in the chosen place', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Toolbox' });
  await page.goto('/new?as=location');
  const name = page.getByLabel('Name', { exact: true });
  await name.fill('Dock');
  await button('Change').click();
  await page.getByRole('list', { name: 'Places' }).getByText(tagOf(bin)).click();
  expect(await page.getByRole('radio', { name: 'Asset' }).isChecked()).toBe(true);
  expect(await name.inputValue()).toBe('Dock');
});

it('keeps a human critical note on successive units until it is cleared', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Returns' });
  await page.goto(`/new?in=${bin.code}`);
  const serial = page.getByLabel('Serial number', { exact: true });
  const text = 'Retire after inspection';
  await page.getByLabel('Product', { exact: false }).first().fill('Test disk');
  await button('Write note').click();
  await page.getByLabel('Note', { exact: true }).fill(text);
  await page.getByLabel('Critical').check();
  expect(await page.locator('.note-form').getByLabel('Model').count()).toBe(0);
  for (const number of ['DISK-01', 'DISK-02']) {
    await serial.fill(number);
    await button('Add & next').click();
    await page.getByRole('status').filter({ hasText: number }).waitFor();
    await page.locator('.carried-note.critical-note').getByText(text).waitFor();
    expect((await app.running.newest()).notes).toEqual([{ text, critical: true, ai: false, id: expect.any(Number) }]);
  }
  await button('Clear note').click();
  await serial.fill('DISK-03');
  await button('Add').click();
  await page.waitForURL(/\/itm-/);
  expect((await app.running.newest()).notes).toBeUndefined();
});

it('carries the note through new scans in Stow, without a model', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Returns' });
  await page.goto(`/stow/${bin.code}`);
  const text = 'Keep separate';
  for (const number of ['LAB-01', 'LAB-02']) {
    await page.getByLabel('What are you putting in?').fill(number);
    await page.getByRole('button', { name: /^Add something with the serial number/ }).click();
    await page.getByLabel('What is it?', { exact: true }).fill('Spare drive');
    if (number === 'LAB-01') {
      await button('Write note').click();
      await page.getByLabel('Note', { exact: true }).fill(text);
      await page.getByLabel('Critical').check();
    } else await page.locator('.carried-note').getByText(text).waitFor();
    await button('Add it here').click();
    await button('Add it here').waitFor({ state: 'detached' });
    expect(await app.running.newest()).toMatchObject({ serialNumber: number, notes: [{ text, critical: true, ai: false }] });
  }
  await button('Clear note').click();
});

it('adds the next unit of a new type in the same place, without copying unit details or a duplicate override', async () => {
  const box = await app.running.add({ type: 'bin', name: 'Cable kit' });
  await page.goto(`/new?in=${box.code}`);
  const serial = page.getByLabel('Serial number', { exact: true });
  const next = button('Add & next');
  const name = page.getByLabel('Name', { exact: true });
  await serial.fill('DEMO-01');
  expect(await next.count()).toBe(0);
  await name.fill('Library');
  await page.getByLabel('Product', { exact: false }).first().fill('Network card');
  await page.getByLabel(/^Asset tag/).fill('HOME-01');
  await page.getByLabel(/^Other things can go inside/).check();
  await next.click();
  await page.getByRole('status').filter({ hasText: 'DEMO-01' }).waitFor();
  expect(await serial.evaluate((input) => input.matches(':focus'))).toBe(true);
  expect(await serial.inputValue()).toBe('');
  expect(await name.inputValue()).toBe('');
  expect(await page.getByLabel(/^Asset tag/).inputValue()).toBe('');
  expect(await page.getByLabel(/^Other things can go inside/).isChecked()).toBe(false);
  const first = await app.running.newest();
  expect(await page.getByRole('combobox', { name: 'Type', exact: true }).inputValue()).toBe(String(first.product!.id));
  await serial.fill('DEMO-01');
  await next.click();
  await page.getByRole('dialog', { name: /same number/ }).getByRole('button', { name: 'Cancel' }).click();
  await serial.fill('DEMO-02');
  await tab('Find').click();
  await tab('Add').click();
  expect(await serial.inputValue()).toBe('DEMO-02');
  await serial.press('Enter');
  await page.waitForURL(/\/itm-/);
  expect(await app.running.newest()).toMatchObject({
    product: first.product, parent: box.id, serialNumber: 'DEMO-02', assetTag: '', name: 'Network card',
  });
  expect((await app.running.detail(box.id)).contents).toHaveLength(2);
});

it('stays on the next unit when a scanner presses Enter after its serial number', async () => {
  const box = await app.running.add({ type: 'bin', name: 'Cable kit' });
  const first = await app.running.add({ product: { name: 'Cable', model: 'M1', vendor: '', partNumbers: [] } });
  await page.goto(`/new?in=${box.code}`);
  await page.getByRole('combobox', { name: 'Type', exact: true }).selectOption(String(first.product!.id));
  const serial = page.getByLabel('Serial number', { exact: true });
  const tag = page.getByLabel(/^Asset tag/);
  const next = button('Add & next');
  await serial.fill('DEMO-01');
  await next.click();
  for (const number of ['02', '03']) {
    await page.getByRole('status').filter({ hasText: `DEMO-0${Number(number) - 1}` }).waitFor();
    await typeLikeScanner(page, `DEMO-${number}\n`);
    await tag.fill(`HOME-${number}`);
    expect(await serial.inputValue()).toBe(`DEMO-${number}`);
    await next.click();
  }
  await page.getByRole('status').filter({ hasText: 'DEMO-03' }).waitFor();
  await serial.fill('DEMO-04');
  await serial.press('Enter');
  await page.waitForURL(/\/itm-/);
  const { contents } = await app.running.detail(box.id);
  expect(contents.map(({ serialNumber, assetTag }) => [serialNumber, assetTag]).sort())
    .toEqual([['DEMO-01', ''], ['DEMO-02', 'HOME-02'], ['DEMO-03', 'HOME-03'], ['DEMO-04', '']]);
});

it('lets Done close an untouched next-unit form without discarding anything', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Lab kit' });
  const first = await app.running.add({ product: { name: 'Cable', model: 'M1', vendor: '', partNumbers: [] } });
  await page.goto(`/${bin.code}`);
  await button('New item').click();
  await page.getByRole('combobox', { name: 'Type', exact: true }).selectOption(String(first.product!.id));
  await button('Add & next').press('Enter');
  await button('Done').click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  expect((await app.running.detail(bin.id)).contents).toHaveLength(1);
});
