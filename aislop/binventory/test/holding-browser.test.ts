import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Order } from '../src/shared/orders.js';
import type { Thing } from '../src/shared/types.js';
import { launchChromium, serveBrowserApp } from './browser-app.js';
import { shown } from './helpers.js';

const directory = mkdtempSync(join(tmpdir(), 'binventory-holding-'));
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let shelf: Thing;
let server: Thing;
let card: Thing;

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeAll(async () => {
  await build({ logLevel: 'error', build: { outDir: directory } });
  browser = await launchChromium();
});
afterAll(async () => {
  await browser?.close();
  rmSync(directory, { recursive: true });
});
beforeEach(async () => {
  app = await serveBrowserApp(directory);
  shelf = await app.running.add({ type: 'bin', name: 'Shelf' });
  server = await app.running.add({ name: 'Rack server', parent: shelf.id });
  card = await app.running.add({ name: 'Network card', parent: shelf.id });
});
afterEach(async () => {
  await context?.close();
  await app?.close();
});

const refusal = () => `Nothing goes into ${shown(server)} unless you allow it.`;
const main = () => page.locator('main').first();
const button = (name: string) => main().getByRole('button', { name, exact: true });
const box = () => main().getByRole('checkbox', { name: /^Other things can go inside/ });
const enter = async (label: string, text: string) => {
  await main().getByLabel(label, { exact: true }).fill(text);
  await page.keyboard.press('Enter');
};
const placeOf = async (code: string) => (await app.running.thing(code)).parent;
const isAllowed = async () => (await app.running.thing(server.code)).holdsThings;

describe.each([
  ['a phone', { width: 390, height: 844 }],
  ['a desktop', { width: 1440, height: 900 }],
])('an asset that nothing goes into, on %s', (_, viewport) => {
  const open = async (path: string) => {
    context = await browser.newContext({ baseURL: app.address, viewport });
    page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(path);
  };

  it('has the box off when it is added, and offers to put something in once the box is on', async () => {
    await open(`/new?in=${shelf.code}&as=asset`);
    expect(await box().isChecked()).toBe(false);
    await main().getByLabel('Name', { exact: true }).fill('Toolbox');
    await button('Add').click();
    await main().getByRole('heading', { name: 'Toolbox' }).waitFor();
    const put = main().getByRole('link', { name: 'Put something in it' });
    expect(await put.count()).toBe(0);
    expect(await main().getByRole('heading', { name: 'Inside' }).count()).toBe(0);

    await main().getByRole('link', { name: 'Edit' }).click();
    await box().check();
    await button('Save').click();
    await put.waitFor();
  });

  it('cannot be closed while something is inside, and the form says why', async () => {
    await app.running.send('PATCH', `/api/things/${server.code}`, { holdsThings: true });
    await app.running.move(card.code, server.id);
    await open(`/${server.code}/edit`);
    expect(await box().isChecked()).toBe(true);
    expect(await box().isDisabled()).toBe(true);
    await main().getByText('Something is inside, so this stays on. Move everything out to turn it off.').waitFor();
  });

  it('stays allowed when a form is saved that was opened before that', async () => {
    await open(`/${server.code}/edit`);
    await main().getByLabel('Name', { exact: true }).fill('Old server');
    await app.running.send('PATCH', `/api/things/${server.code}`, { holdsThings: true });
    await app.running.move(card.code, server.id);
    await button('Save').click();
    await main().getByRole('heading', { name: 'Old server' }).waitFor();
    expect(await app.running.thing(server.code)).toMatchObject({ name: 'Old server', holdsThings: true, contentCount: 1 });
  });

  it('is allowed on the spot while moving, and the move goes on', async () => {
    await open(`/move?from=${card.code}`);
    await enter('Code or name of the new place', server.code);
    await main().getByText(refusal()).waitFor();
    expect(await placeOf(card.code)).toBe(shelf.id);
    await button('Allow it for Rack server').click();
    await main().getByText('is now here:').waitFor();
    expect(await placeOf(card.code)).toBe(server.id);
  });

  it('is allowed on the spot while choosing where to stow', async () => {
    await open('/stow');
    await enter('Code or name of the bin', server.code);
    await button('Allow it for Rack server').click();
    await enter('What are you putting in?', card.code);
    await main().getByText('Stowed just now (1)').waitFor();
    expect(await placeOf(card.code)).toBe(server.id);
  });

  it('is allowed on its page for stowing and its page for counting', async () => {
    for (const [path, label] of [
      [`/stow/${server.code}`, 'What are you putting in?'],
      [`/count/${server.code}`, 'Code or name of what is here'],
    ] as const) {
      await app.running.send('PATCH', `/api/things/${server.code}`, { holdsThings: false });
      await open(path);
      await main().getByText(refusal()).waitFor();
      const field = main().getByLabel(label, { exact: true });
      expect(await field.count()).toBe(0);
      await button('Allow it').click();
      await field.waitFor();
      expect(await main().getByText(refusal()).count()).toBe(0);
      await context.close();
    }
  });

  it('is allowed while adding, and keeps what is typed', async () => {
    await open(`/new?in=${server.code}`);
    await main().getByLabel('Name', { exact: true }).fill('Fan');
    await button('Add').click();
    await expect.poll(() => main().getByText(refusal()).count()).toBe(2);
    await button('Allow it').click();
    await expect.poll(isAllowed).toBe(true);
    expect(await main().getByLabel('Name', { exact: true }).inputValue()).toBe('Fan');
    await button('Add').click();
    await main().getByRole('heading', { name: 'Fan' }).waitFor();
    expect(await app.running.detail(server.code)).toMatchObject({ contents: [{ name: 'Fan' }] });
  });

  it('is allowed while receiving, and keeps the serial number', async () => {
    const response = await app.running.send('POST', '/api/orders', {
      seller: 'example-surplus',
      orderNumber: null,
      purchaseDate: null,
      paymentDate: null,
      billingAddress: null,
      shippingAddress: null,
      currency: null,
      taxMinor: null,
      shippingMinor: null,
      totalMinor: null,
      fees: [],
      lines: [{ description: 'Example card', quantity: 2, unitMinor: null, lineMinor: null, productId: null }],
    });
    const { id, lines } = (await response.json()) as Order;
    await open(`/orders/${id}/receive/${lines[0]!.id}?in=${server.code}`);
    await main().getByLabel('Serial number', { exact: true }).fill('NC2-0001');
    await button('Allow it').click();
    await expect.poll(() => main().getByText(refusal()).count()).toBe(0);
    expect(await main().getByLabel('Serial number', { exact: true }).inputValue()).toBe('NC2-0001');
    await button('Receive').click();
    await main().getByText('Received just now (1)').waitFor();
    expect(await app.running.detail(server.code)).toMatchObject({ contents: [{ serialNumber: 'NC2-0001' }] });
  });
});
