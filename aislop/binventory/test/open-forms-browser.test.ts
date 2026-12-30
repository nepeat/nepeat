import type { Page } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { Order, OrderInput } from '../src/shared/orders.js';
import type { CountedProduct } from '../src/shared/types.js';
import { DEFAULT_GRID } from '../src/shared/cases.js';
import { openChromium, serveBrowserApp } from './browser-app.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 1440, height: 900 } });
});
afterEach(async () => {
  await page.close();
  await app.close();
});

const button = (name: string | RegExp) => page.locator('main, dialog').getByRole('button', { name, exact: true }).last();
const field = (name: string | RegExp) => page.locator('main, dialog').getByLabel(name, { exact: true }).last();
let changes = 0;
/** Something is changed on another device, and this page has loaded all it shows again. */
async function elsewhere(change: () => Promise<unknown>) {
  await change();
  const name = `Low ${++changes}`;
  const count = page.locator('.side nav a[href="/list/low"] b');
  const before = Number(await count.count() && await count.innerText());
  await app.running.add({ type: 'consumable', name, level: 'low' });
  await expect.poll(async () => Number(await count.count() && await count.innerText())).toBe(before + 1);
  await page.waitForLoadState('networkidle');
}

it('keeps a note and an amount that are being filled in, and shows what changes behind them', async () => {
  const tape = await app.running.add({ type: 'consumable', name: 'Tape', quantity: 9 });
  await page.goto(`/${tape.code}`);
  await field('amount').fill('4');
  await button('Add note').click();
  await field('Note').fill('Half a');
  await elsewhere(() => app.running.act(tape.code, 'pick', { take: 2 }));
  await page.locator('main').getByText(/\b7\b/).first().waitFor();
  expect(await field('Note').inputValue()).toBe('Half a');
  await button('Cancel').click();
  await page.keyboard.press('Escape');
  expect(await page.locator('main').getByLabel('amount', { exact: true }).inputValue()).toBe('4');
});

it('keeps the name of a borrower that is being typed, also when others are lent something', async () => {
  const drill = await app.running.add({ name: 'Drill' });
  const saw = await app.running.add({ name: 'Saw' });
  await page.goto(`/${drill.code}`);
  await button('Lend to a friend').click();
  await field('Lend to').fill('Sa');
  await elsewhere(async () => {
    const { lendVersion: version } = await app.running.detail(saw.code);
    expect((await app.running.send('POST', `/api/loans/${saw.id}`, { borrower: 'Sam', version })).status).toBeLessThan(300);
  });
  expect(await field('Lend to').inputValue()).toBe('Sa');
  expect(await button('Sam').count()).toBe(0);
});

it('keeps the form for lending when the same thing is lent elsewhere, and says so on sending', async () => {
  const drill = await app.running.add({ name: 'Drill' });
  await page.goto(`/${drill.code}`);
  await button('Lend to a friend').click();
  await field('Lend to').fill('Sam');
  await elsewhere(async () => {
    const { lendVersion: version } = await app.running.detail(drill.code);
    expect((await app.running.send('POST', `/api/loans/${drill.id}`, { borrower: 'Kim', version })).status).toBeLessThan(300);
  });
  expect(await field('Lend to').inputValue()).toBe('Sam');
  await button('Lend').click();
  await page.locator('dialog').getByRole('alert').waitFor();
  expect((await app.running.thing(drill.code)).loan).toMatchObject({ borrower: 'Kim' });
});

it('keeps every field of a type that is being edited', async () => {
  const lamp = { vendor: 'Example', name: 'Lamp', model: 'L-10', partNumbers: ['B-1'] };
  const { id } = await (await app.running.send('POST', '/api/products', lamp)).json() as CountedProduct;
  await page.goto(`/types/${id}/edit`);
  await field(/^Model/).fill('L-11');
  await elsewhere(() => app.running.send('PUT', `/api/products/${id}`, { ...lamp, vendor: 'Sample', model: 'L-12' }));
  expect(await field(/^Model/).inputValue()).toBe('L-11');
  expect(await field(/^Vendor/).inputValue()).toBe('Example');
});

it('keeps what is being put into a compartment', async () => {
  const box = await app.running.add({ type: 'bin', name: 'Case', grid: DEFAULT_GRID });
  await page.goto(`/${box.code}`);
  await page.locator('.drawer-panel .cell').first().click();
  await field('Name').fill('Scr');
  await field('Quantity').fill('12');
  await elsewhere(() => app.running.add({ type: 'consumable', name: 'Nuts', parent: box.id, compartment: 'B1', quantity: 3 }));
  expect(await field('Name').inputValue()).toBe('Scr');
  expect(await field('Quantity').inputValue()).toBe('12');
});

it('keeps how many of a lot to throw out', async () => {
  const oats = await app.running.add({ type: 'consumable', name: 'Oats', food: true, lots: [{ number: 'Old', date: '2020-02-19', kind: 'best_by', quantity: 5 }] });
  await page.goto('/list/dates');
  await button('Some').click();
  await field('How many to throw out').fill('3');
  await elsewhere(() => app.running.add({ type: 'consumable', name: 'Rusks', food: true, lots: [{ number: 'Older', date: '2020-01-19', kind: 'best_by', quantity: 2 }] }));
  await page.locator('main').getByText('Rusks').first().waitFor();
  expect(await page.locator('main').getByLabel('How many to throw out', { exact: true }).inputValue()).toBe('3');
  expect((await app.running.thing(oats.code)).quantity).toBe(5);
});

it('keeps the factory login that is being edited', async () => {
  const server = await app.running.add({ name: 'Server', factoryLogin: { username: 'SampleUser', password: 'Test-Login!42', hostname: '' } });
  await page.goto(`/${server.code}/edit`);
  await button('Edit factory login').click();
  await field('User name').fill('Other');
  let asked = 0;
  page.on('request', (request) => void (request.url().endsWith('/factory-login') && asked++));
  await elsewhere(() => app.running.act(server.code, 'use', {}).catch(() => undefined));
  expect(await field('User name').inputValue()).toBe('Other');
  expect(await field('Password').inputValue()).toBe('Test-Login!42');
  expect(asked).toBe(0);
});

describe('an order', () => {
  const line = { quantity: 3, unitMinor: null, lineMinor: null, productId: null };
  const input: OrderInput = {
    seller: 'example-surplus', orderNumber: null, purchaseDate: null, paymentDate: null, billingAddress: null, shippingAddress: null,
    currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [],
    lines: [{ ...line, description: 'Example fan' }, { ...line, description: 'Spare cables' }],
  };
  let order: Order;
  beforeEach(async () => {
    const response = await app.running.send('POST', '/api/orders', input);
    expect(response.status).toBe(201);
    order = await response.json() as Order;
  });

  it('keeps every field while it is edited', async () => {
    await page.goto(`/orders/${order.id}/edit`);
    await field('Seller').fill('Another sh');
    await elsewhere(() => app.running.send('PUT', `/api/orders/${order.id}`, { ...input, orderNumber: 'A-1', lines: order.lines.map(({ id }, index) => ({ ...input.lines[index], id })) }));
    expect(await field('Seller').inputValue()).toBe('Another sh');
    expect(await field('Order number').inputValue()).toBe('');
  });

  it('keeps what is known of a unit that is received, also when another device receives one and when the place changes', async () => {
    const [first, second] = [await app.running.add({ type: 'bin', name: 'Tote' }), await app.running.add({ type: 'bin', name: 'Crate' })];
    const { id } = order.lines[0]!;
    await page.goto(`/orders/${order.id}/receive/${id}?in=${first.code}`);
    await page.getByLabel(/^Name/).last().fill('Quiet fan');
    await elsewhere(() => app.running.send('POST', `/api/orders/${order.id}/lines/${id}/receive`, { as: 'asset', name: 'Example fan', parent: first.id, serialNumber: 'F-1' }));
    await page.locator('main').getByText('1 of 3').first().waitFor();
    expect(await page.getByLabel(/^Name/).last().inputValue()).toBe('Quiet fan');
    await page.evaluate(`history.replaceState(history.state, '', '/orders/${order.id}/receive/${id}?in=${second.code}'); dispatchEvent(new PopStateEvent('popstate'))`);
    await page.locator('main').getByText('Crate').first().waitFor();
    expect(await page.getByLabel(/^Name/).last().inputValue()).toBe('Quiet fan');
  });

  describe('receiving', () => {
    const serial = () => page.getByLabel('Serial number', { exact: true });
    const next = (number: number) => page.getByRole('heading', { name: `Number ${number} of 3` });
    /** Answers requests for the order with what is right when they are asked, but the first only once it is released. */
    async function holdFirst() {
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let asked = 0;
      await page.route(`**/api/orders/${order.id}`, async (route) => {
        const isFirst = ++asked === 1;
        const response = await route.fetch();
        if (isFirst) await released;
        await route.fulfill({ response }).catch(() => undefined);
      });
      return { release, wasAsked: () => expect.poll(() => asked).toBeGreaterThan(0) };
    }
    beforeEach(async () => {
      const tote = await app.running.add({ type: 'bin', name: 'Tote' });
      await page.routeWebSocket(/api\/changes/, () => {});
      await page.goto(`/orders/${order.id}/receive/${order.lines[0]!.id}?in=${tote.code}`);
      await serial().waitFor();
      await page.waitForLoadState('networkidle');
      await serial().fill('ABC-123');
    });

    it('goes on with the next unit also when the order was being loaded on saving', async () => {
      const { release, wasAsked } = await holdFirst();
      await page.evaluate("dispatchEvent(new Event('binventory:returned'))");
      await wasAsked();
      await button('Receive').click();
      await next(2).waitFor();
      release();
      await page.waitForTimeout(300);
      expect(await next(2).count()).toBe(1);
      expect(await serial().inputValue()).toBe('');
    });

    it('goes on also when something else is saved while the order is loaded', async () => {
      const { release, wasAsked } = await holdFirst();
      await button('Receive').click();
      await wasAsked();
      await page.evaluate("dispatchEvent(new Event('binventory:saved'))");
      await next(2).waitFor();
      release();
    });

    it('does not start with what the visit before saw', async () => {
      const { release, wasAsked } = await holdFirst();
      await button('Receive').click();
      await wasAsked();
      await page.getByRole('link', { name: 'Back to the order' }).click();
      await page.getByRole('link', { name: 'Receive with details' }).first().waitFor();
      await page.route(`**/api/orders/${order.id}`, async (route) => {
        await page.waitForTimeout(500);
        await route.continue();
      });
      await page.goBack();
      await page.waitForURL('**/receive/*?*');
      await page.waitForTimeout(200);
      expect(await next(1).count()).toBe(0);
      await next(2).waitFor();
      release();
    });
  });
});

it('keeps the choices for a pick list, and does not offer a list that came later', async () => {
  const drill = await app.running.add({ name: 'Drill' });
  await app.running.send('POST', '/api/picks', { name: 'Upstairs', items: [] });
  await page.goto(`/${drill.code}`);
  await button(/^Add to pick list/).click();
  const chosen = page.locator('dialog');
  await chosen.waitFor();
  await page.waitForLoadState('networkidle');
  const before = await chosen.innerText();
  await elsewhere(() => app.running.send('POST', '/api/picks', { name: 'Camping', items: [] }));
  expect(await chosen.innerText()).toBe(before);
});

it('keeps the name of the household that is being changed', async () => {
  await page.goto('/account/household');
  await button('Edit').click();
  await field('Household name').fill('Maple Lod');
  await elsewhere(() => app.running.send('POST', '/api/household', { action: 'rename', name: 'Elm Street', country: 'Canada' }));
  await page.locator('main').getByText('Elm Street').first().waitFor();
  expect(await field('Household name').inputValue()).toBe('Maple Lod');
});

it('keeps the attributes of a thing that is being edited, also when one is added or renamed elsewhere', async () => {
  const flavor = await (await app.running.send('POST', '/api/attributes', { name: 'Flavor', type: 'text' })).json() as { id: number };
  const tea = await app.running.add({ name: 'Tea', attributes: [{ id: flavor.id, value: 'Mint' }] });
  await page.goto(`/${tea.code}/edit`);
  await field('Flavor').fill('Mint and lem');
  await elsewhere(async () => {
    await app.running.send('POST', '/api/attributes', { name: 'Pack size', type: 'text' });
    await app.running.act(tea.code, 'use', {}).catch(() => undefined);
  });
  expect(await field('Flavor').inputValue()).toBe('Mint and lem');
});

it('keeps a barcode script that is being changed', async () => {
  const { id } = await (await app.running.send('POST', '/api/scripts', { name: 'Example label', source: 'return null;' })).json() as { id: number };
  await page.goto(`/scripts/${id}`);
  await field('Name').fill('Example lab');
  await elsewhere(() => app.running.send('PUT', `/api/scripts/${id}`, { name: 'Another label', source: 'return { serialNumber: "1" };' }));
  expect(await field('Name').inputValue()).toBe('Example lab');
  expect(await page.locator('.cm-content').innerText()).toContain('return null;');
});
