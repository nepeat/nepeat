import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { Order, OrderInput } from '../src/shared/orders.js';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { shown, tagOf } from './helpers.js';

const SIZES = [
  ['a closed phone', { width: 382, height: 580 }],
  ['an open phone on its side', { width: 951, height: 585 }],
  ['a desktop', { width: 1440, height: 900 }],
] as const;
const [, PHONE] = SIZES[0];

const site = inject('site');
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let shelf: Thing;
let bin: Thing;
let items: Thing[];

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeAll(async () => {
  browser = await openChromium();
});
beforeEach(async () => {
  app = await serveBrowserApp(site);
  shelf = await app.running.add({ type: 'location', name: 'Shelf' });
  bin = await app.running.add({ type: 'bin', name: 'Tote', parent: shelf.id });
  items = [];
  for (const name of ['Flour', 'Rice', 'Sugar']) items.push(await app.running.add({ type: 'asset', name, parent: bin.id }));
});
afterEach(async () => {
  await context?.close();
  await app?.close();
});

async function open(path: string, viewport: { width: number; height: number } = PHONE) {
  context = await browser.newContext({ baseURL: app.address, viewport });
  // The server cannot tell these pages about a change. test/live-browser.test.ts is about that.
  await context.routeWebSocket(/api\/changes/, (socket) => void socket.close());
  page = await context.newPage();
  await page.goto(path);
  await page.waitForLoadState('networkidle');
}

/** Counts the bin and leaves out its last thing. */
async function count(on: Page) {
  for (const { name } of items.slice(0, 2)) await on.getByRole('checkbox', { name }).check();
  await on.getByRole('button', { name: 'Compare (2 ticked)' }).click();
  await on.getByRole('button', { name: 'Save count' }).click();
  await on.getByText('2 confirmed, 0 moved here, 1 not seen.').waitFor();
}
const countElsewhere = () => app.running.count(bin.code, items.slice(0, 2).map(({ id }) => id));

/** What happens when the person looks at another app and comes back. */
const comeBack = () =>
  page.evaluate(`for (const state of ['hidden', 'visible']) {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }`);
const showsCount = async () => {
  const text = await page.locator('body').innerText();
  return [text.includes('Counted: 2 confirmed, 0 found, 1 missing'), /never counted/i.test(await page.locator('main').innerText()), text.includes('Unverified')];
};
const COUNTED = [true, false, true];
/** Long enough for the page to load again, if it does. */
const settled = () => page.waitForTimeout(400);

it('resumes the same add after losing the response, even after leaving the draft', async () => {
  await open('/new');
  const add = page.locator('main').getByRole('button', { name: 'Add', exact: true });
  await page.getByLabel('Name', { exact: true }).fill('Mixing bowl');
  await page.route('**/api/things', async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await add.click();
  await page.getByText(/^No connection/).waitFor();
  const [saved] = await app.running.search('Mixing bowl');
  expect(saved).toBeDefined();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Find' }).click();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Add' }).click();
  await add.click();
  await page.waitForURL(`**/${saved!.code}`);
  expect(await app.running.search('Mixing bowl')).toHaveLength(1);
});

describe.each(SIZES)('the open page of a bin, on %s', (_, size) => {
  it('shows a count that was made in another tab, without a touch', async () => {
    await open(`/${bin.code}`, size);
    expect(await showsCount()).not.toEqual(COUNTED);
    const other = await context.newPage();
    await other.goto(`/count/${bin.code}`);
    await count(other);
    await expect.poll(showsCount).toEqual(COUNTED);
  });

  it('shows a count that was made on another device, as soon as the person comes back', async () => {
    await open(`/${bin.code}`, size);
    await countElsewhere();
    await comeBack();
    await expect.poll(showsCount).toEqual(COUNTED);
  });

  it('shows the count after the button at the end of it, and after going back', async () => {
    await open(`/${bin.code}`, size);
    await page.locator('main').getByRole('link', { name: 'Count', exact: true }).click();
    await count(page);
    await page.getByRole('link', { name: 'Open Tote' }).click();
    await expect.poll(showsCount).toEqual(COUNTED);
    await page.goBack();
    await page.goBack();
    await expect.poll(showsCount).toEqual(COUNTED);
  });
});

describe('coming back to a page', () => {
  it('shows what was moved, in the lists too', async () => {
    const garage = await app.running.add({ type: 'location', name: 'Garage' });
    await open(`/${items[0]!.code}`, SIZES[2][1]);
    await app.running.move(items[0]!.code, garage.id);
    await comeBack();
    await page.locator('main .path').getByText('Garage').waitFor();

    await page.goto('/places');
    await page.waitForLoadState('networkidle');
    await app.running.add({ type: 'bin', name: 'New crate', parent: garage.id });
    await comeBack();
    await page.locator('.pane-list').getByText('New crate').waitFor();
  });

  it('notices on a screen that was on all the time, once someone uses it again', async () => {
    await open(`/${bin.code}`, SIZES[2][1]);
    await countElsewhere();
    await page.mouse.move(300, 300);
    await settled();
    expect(await showsCount()).not.toEqual(COUNTED);
    await page.clock.setFixedTime(Date.now() + 60_000);
    await page.mouse.move(400, 300);
    await expect.poll(showsCount).toEqual(COUNTED);
  });

  it('keeps what is on the screen when there is no connection', async () => {
    await open(`/${bin.code}`);
    await context.setOffline(true);
    await comeBack();
    await settled();
    expect(await page.getByRole('heading', { name: 'Tote' }).isVisible()).toBe(true);
    expect(await page.getByRole('alert').count()).toBe(0);
  });

  it('leaves a half-filled form and a running count alone', async () => {
    await open(`/${items[0]!.code}/edit`);
    await page.getByLabel('Name', { exact: true }).fill('Half finished');
    await app.running.act(items[0]!.code, 'pick', { inUse: true });
    await comeBack();
    await settled();
    expect(await page.getByLabel('Name', { exact: true }).inputValue()).toBe('Half finished');

    await page.goto(`/count/${bin.code}`);
    await page.getByRole('checkbox', { name: 'Rice' }).check();
    await page.getByLabel('Code or name of what is here').fill('Su');
    await app.running.move(items[1]!.code, shelf.id);
    await comeBack();
    await settled();
    expect(await page.getByRole('checkbox', { name: 'Rice' }).isChecked()).toBe(true);
    expect(await page.getByLabel('Code or name of what is here').inputValue()).toBe('Su');
  });

  it('counts on with a unit that another device received, and keeps the number that is being typed', async () => {
    const order = (await app.running
      .send('POST', '/api/orders', {
        seller: 'example-surplus',
        orderNumber: null,
        purchaseDate: null,
        paymentDate: null,
        billingAddress: null,
        shippingAddress: null,
        currency: 'EUR',
        taxMinor: null,
        shippingMinor: null,
        totalMinor: null,
        fees: [],
        lines: [{ description: 'Example card', quantity: 3, unitMinor: 100, lineMinor: null, productId: null }],
      } satisfies OrderInput)
      .then((response) => response.json())) as Order;
    const line = `/api/orders/${order.id}/lines/${order.lines[0]!.id}/receive`;
    await open(`/orders/${order.id}/receive/${order.lines[0]!.id}?in=${bin.code}`);
    await page.getByLabel('Serial number', { exact: true }).fill('SN-2 half');
    await page.getByLabel(/^Part numbers/).fill('Old draft');
    const product = { vendor: 'Example', name: 'Network card', partNumbers: ['NC-2'] };
    const received = await app.running.send('POST', line, { as: 'asset', name: 'Example card', parent: bin.id, serialNumber: 'SN-1', identifiers: [], product });
    expect(received.ok).toBe(true);
    const first = await app.running.newest();
    await comeBack();
    await page.getByText('Number 2 of 3').waitFor();
    expect(await page.getByLabel('Serial number', { exact: true }).inputValue()).toBe('SN-2 half');
    expect(await page.getByLabel(/^Part numbers/).count()).toBe(0);
    const saving = page.waitForRequest(`**${line}`);
    await page.getByRole('button', { name: 'Receive', exact: true }).click();
    expect((await saving).postDataJSON()).toMatchObject({ product: { id: first.product!.id } });
    await page.getByText('Number 3 of 3').waitFor();
    expect(await app.running.newest()).toMatchObject({
      serialNumber: 'SN-2 half',
      name: 'Example Network card',
      product: { ...product, id: first.product!.id },
    });
  });

  it('keeps the older history that is open, and the line at the top', async () => {
    for (let index = 0; index < 60; index++) await app.running.move(items[2]!.code, index % 2 ? bin.id : shelf.id);
    await open('/history');
    await page.getByRole('button', { name: 'Show older' }).click();
    const rows = page.locator('.history li');
    await expect.poll(() => rows.count()).toBeGreaterThan(55);
    const before = await rows.count();
    const row = await rows.nth(52).elementHandle();
    await page.evaluate(`scrollBy(0, document.querySelectorAll('.history li')[52].getBoundingClientRect().top - 20)`);
    const { y } = (await row!.boundingBox())!;
    await app.running.move(items[0]!.code, shelf.id);
    await comeBack();
    await expect.poll(() => rows.count()).toBe(before + 1);
    await settled();
    expect(Math.abs((await row!.boundingBox())!.y - y)).toBeLessThan(2);
  });
});

describe('adding on the page of a place', () => {
  const dialog = () => page.getByRole('dialog', { name: 'New item' });
  const add = () => page.getByRole('button', { name: 'New item' });
  const nameOf = () => dialog().getByRole('textbox', { name: 'Name', exact: true });
  const save = () => dialog().getByRole('button', { name: 'Add', exact: true }).click();
  const kinds = () => dialog().getByRole('group', { name: 'What is it?' }).getByRole('radio');

  it.each(SIZES)('adds one thing after another and lists them, on %s', async (_, size) => {
    await open(`/${shelf.code}`, size);
    await add().click();
    await expect.poll(() => kinds().count()).toBe(8);
    expect(await dialog().getByRole('radio', { name: 'Organizer' }).isChecked()).toBe(false);
    expect(await dialog().getByRole('radio', { name: 'Food' }).isChecked()).toBe(false);
    expect(await dialog().getByRole('radio', { name: 'One-off' }).isChecked()).toBe(false);
    expect(await dialog().getByRole('radio', { name: 'Asset' }).isChecked()).toBe(true);
    await dialog().getByText('Bin', { exact: true }).click();
    await dialog().getByText('Stationary', { exact: true }).click();
    await nameOf().fill('Top board');
    await save();
    await dialog().waitFor({ state: 'detached' });
    await page.getByRole('status').getByText('Top board').waitFor();
    await page.locator('.row', { hasText: tagOf(await app.running.newest()) }).first().waitFor();

    expect(await page.evaluate('document.activeElement.textContent')).toBe('New item');
    await page.keyboard.press('Enter');
    await dialog().waitFor();
    for (const chosen of ['Bin', 'Stationary']) expect(await dialog().getByRole('radio', { name: chosen, exact: true }).isChecked()).toBe(true);
    await nameOf().fill('Bottom board');
    await save();
    await page.getByRole('status').getByText('Bottom board').waitFor();
    await page.locator('.row', { hasText: tagOf(await app.running.newest()) }).first().waitFor();
    expect(new URL(page.url()).pathname).toBe(`/${shelf.code}`);
    const { contents } = await app.running.detail(shelf.code);
    expect(contents.map(({ name, portable }) => [name, portable])).toEqual([['Bottom board', false], ['Top board', false], ['Tote', true]]);

    await page.goto(`/${items[0]!.code}`);
    await page.getByRole('button', { name: 'Print', exact: true }).waitFor();
    expect(await add().count()).toBe(0);
  });

  it('offers to try a label again there', async () => {
    await open(`/${bin.code}`);
    await page.route('**/api/print/jobs', (route) => route.abort());
    await add().click();
    await nameOf().fill('Salt');
    await dialog().getByRole('checkbox', { name: 'Print its label' }).check();
    await save();
    await page.getByText(/is saved, but its label could not be sent\.$/).last().waitFor();
    const salt = shown(await app.running.newest());
    await page.getByText(`${salt} is saved, but its label could not be sent.`).waitFor();
    expect(await page.locator('.corner').getByText(salt).count()).toBe(0);
    await page.unroute('**/api/print/jobs');
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.getByText(`The label of ${salt} waits until a computer`).waitFor();
    expect(new URL(page.url()).pathname).toBe(`/${bin.code}`);
  });
});
