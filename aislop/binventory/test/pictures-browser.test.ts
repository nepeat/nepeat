import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { Order, OrderInput } from '../src/shared/orders.js';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { HEIC, JPEG } from './photos.js';

const PHONE = { width: 382, height: 580 };
const OPEN_PHONE = { width: 669, height: 867 };
const OPEN_PHONE_ON_ITS_SIDE = { width: 951, height: 585 };
const DESKTOP = { width: 1440, height: 900 };

const ORDER: OrderInput = {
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
  lines: [{ description: 'Drill', quantity: 1, unitMinor: null, lineMinor: null, productId: null }],
};

const site = inject('site');
let browser: Browser;
let label: Uint8Array<ArrayBuffer>;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let context: BrowserContext;
let page: Page;
let drill: Thing;
let order: Order;
let problems: string[];

vi.setConfig({ testTimeout: 40_000, hookTimeout: 60_000 });

beforeAll(async () => {
  browser = await openChromium();
  const drawing = await browser.newPage({ viewport: { width: 1600, height: 1200 } });
  await drawing.setContent('<body style="background: teal"><p style="background: white; font: 14px sans-serif">Invented label EX-1</p></body>');
  label = new Uint8Array(await drawing.screenshot({ type: 'jpeg' }));
  await drawing.close();
});
beforeEach(async () => {
  app = await serveBrowserApp(site);
  problems = [];
  const { add, send, request } = app.running;
  drill = await add({ type: 'asset', name: 'Drill' });
  const answer = await send('POST', '/api/orders', ORDER);
  order = (await answer.json()) as Order;
  const files = [['front.jpg', 'image/jpeg', label], ['invoice.pdf', 'application/pdf', '%PDF-1.4'], ['back.jpg', 'image/jpeg', label]] as const;
  for (const path of [`/api/things/${drill.code}/files?kind=photo&`, `/api/orders/${order.id}/files?`]) {
    for (const [name, type, body] of files) {
      const headers = { 'content-type': type, 'content-length': String(body.length) };
      const saved = await request(`${path}name=${name}`, { method: 'POST', headers, body });
      expect(saved.status).toBe(201);
    }
  }
});
afterEach(async () => {
  await context?.close();
  await app?.close();
  expect(problems).toEqual([]);
});

const thumbnail = (name: string) => page.locator('.files a').filter({ has: page.getByRole('img', { name }) });
const viewer = (name = 'front.jpg') => page.getByRole('dialog', { name });
const picture = () => page.locator('.viewer img');
const button = (name: string) => page.locator('.viewer').getByRole('button', { name });
const isClosed = () => page.locator('.viewer').waitFor({ state: 'detached' });
const box = async () => (await picture().boundingBox())!;
const middle = async (): Promise<[number, number]> => {
  const { x, y, width, height } = await box();
  return [x + width / 2, y + height / 2];
};

async function open(path: string, viewport = PHONE, hasTouch = viewport !== DESKTOP) {
  context = await browser.newContext({ baseURL: app.address, viewport, hasTouch });
  page = await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto('/scan');
  await page.goto(path);
  await thumbnail('front.jpg').waitFor();
}
async function openPicture(name = 'front.jpg') {
  await thumbnail(name).click();
  await viewer(name).waitFor();
  await expect.poll(async () => (await box()).width).toBeGreaterThan(100);
}
const thingPage = () => `/${drill.code}`;
const orderPage = () => `/orders/${order.id}`;

describe('choosing a photo', () => {
  const press = (name: string) => page.getByRole('button', { name, exact: true }).click();
  const choose = async (name: string) => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), press(name)]);
    const input = chooser.element();
    return { chooser, accept: await input.getAttribute('accept'), capture: await input.getAttribute('capture'), multiple: chooser.isMultiple() };
  };
  const added = async () => (await app.running.detail(drill.code)).files.slice(3);

  it('separates a single camera shot from a batch of uploads, even for receipts', async () => {
    await open(thingPage());
    await press('Add a receipt');
    const camera = await choose('Camera');
    expect(camera).toMatchObject({ accept: 'image/*', capture: 'environment', multiple: false });
    const photo = { name: 'top.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(label) };
    await camera.chooser.setFiles(photo);
    await expect.poll(added).toMatchObject([{ kind: 'receipt', name: 'top.jpg' }]);
    await press('Add a receipt');
    const upload = await choose('Upload photo');
    expect(upload).toMatchObject({ accept: 'image/*,application/pdf', capture: null, multiple: true });
    await upload.chooser.setFiles([photo, { name: 'receipt.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') }]);
    await expect.poll(added).toHaveLength(3);
  });

  it('returns to the same form on dismissal and keeps single-file receipt reading', async () => {
    await open(thingPage());
    await page.goto('/orders/new');
    await press('Add a PDF or photo');
    const picker = page.getByRole('dialog', { name: 'Add a photo or PDF' });
    await picker.waitFor();
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'detached' });
    await press('Add a PDF or photo');
    await picker.waitFor();
    await expect.poll(async () => {
      await page.touchscreen.tap(4, 4);
      return picker.count();
    }).toBe(0);
    await press('Add a PDF or photo');
    const upload = await choose('Upload photo');
    expect(upload).toMatchObject({ accept: 'image/*,application/pdf', capture: null, multiple: false });
    await picker.waitFor({ state: 'detached' });
  });

  it('opens files directly on a desktop without a camera', async () => {
    await open(thingPage(), DESKTOP);
    await page.addInitScript({ content: 'navigator.mediaDevices.enumerateDevices = async () => [];' });
    await page.reload();
    const upload = await choose('Add a photo');
    expect(upload).toMatchObject({ accept: 'image/*', capture: null, multiple: true });
    expect(await page.getByRole('dialog').count()).toBe(0);
  });

  it('takes a still on a desktop with a webcam and stops the camera', async () => {
    const desktop = await openChromium(['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']);
    context = await desktop.newContext({ baseURL: app.address, viewport: DESKTOP });
    page = await context.newPage();
    await page.goto(thingPage());
    await page.locator('button[aria-haspopup=dialog]').filter({ hasText: 'Add a photo' }).click();
    await press('Camera');
    const video = page.locator('.photo-picker video');
    await expect.poll(() => video.evaluate((node: { videoWidth: number }) => node.videoWidth)).toBeGreaterThan(0);
    const track = await video.evaluateHandle((node: { srcObject: { getVideoTracks(): { readyState: string }[] } }) => node.srcObject.getVideoTracks()[0]!);
    await press('Take a photo');
    await expect.poll(added).toMatchObject([{ kind: 'photo', contentType: 'image/jpeg' }]);
    expect(await track.evaluate((camera) => camera.readyState)).toBe('ended');
  });
});

/** Fingers as the browser sees them, so it could also scroll or zoom the page. */
async function fingers() {
  const session = await context.newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: { x: number; y: number }[]) =>
    session.send('Input.dispatchTouchEvent', { type, touchPoints });
  return async (from: [number, number][], to: [number, number][]) => {
    await send('touchStart', from.map(([x, y]) => ({ x, y })));
    for (let step = 1; step <= 8; step++) {
      const at = from.map(([x, y], finger) => ({ x: x + ((to[finger]![0] - x) * step) / 8, y: y + ((to[finger]![1] - y) * step) / 8 }));
      await send('touchMove', at);
    }
    await send('touchEnd', []);
  };
}

describe('a picture', () => {
  it.each([
    ['a thing on a closed phone', thingPage, PHONE],
    ['a thing on an open phone', thingPage, OPEN_PHONE],
    ['a thing on an open phone on its side', thingPage, OPEN_PHONE_ON_ITS_SIDE],
    ['a thing on a desktop', thingPage, DESKTOP],
    ['an order on a closed phone', orderPage, PHONE],
    ['an order on a desktop', orderPage, DESKTOP],
  ])('of %s opens over the page, and every way to close it leads back to the same place', async (_, path, size) => {
    await open(path(), size);
    await thumbnail('front.jpg').scrollIntoViewIfNeeded();
    const place = () => page.evaluate('[location.href, scrollY, document.querySelector("main").scrollTop]');
    const before = await place();
    const ways: [string, () => Promise<unknown>][] = [
      ['the button', () => button('Close').click()],
      ['Escape', () => page.keyboard.press('Escape')],
      ['a tap outside', () => page.mouse.click(size.width / 2, size.height - 4)],
      ['Back', () => page.goBack()],
    ];
    for (const [way, close] of ways) {
      await openPicture();
      const { x, y, width, height } = await box();
      expect([x >= 0, y >= 0, x + width <= size.width, y + height <= size.height]).toEqual([true, true, true, true]);
      expect(Math.max(width / size.width, height / (size.height - 60))).toBeGreaterThan(0.95);
      if (way === 'a tap outside' && y + height > size.height - 8) await page.mouse.click(4, size.height / 2);
      else await close();
      await isClosed();
      expect([way, await place(), context.pages().length]).toEqual([way, before, 1]);
    }
    await page.goBack();
    await page.waitForURL('**/scan');
  });

  it('is shown again after a reload, and closes as before', async () => {
    await open(thingPage());
    await openPicture();
    await page.reload();
    await viewer().waitFor();
    await button('Close').click();
    await isClosed();
    await page.goBack();
    await page.waitForURL('**/scan');
  });

  it('leads to the others, without the PDF, by button, key and swipe', async () => {
    await open(thingPage());
    await openPicture();
    await page.getByText('1 of 2').waitFor();
    expect(await button('Previous picture').count()).toBe(0);
    await button('Next picture').click();
    await viewer('back.jpg').waitFor();
    expect(await button('Next picture').count()).toBe(0);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    await viewer().waitFor();
    const drag = await fingers();
    const [x, y] = await middle();
    await drag([[x + 60, y]], [[x - 60, y + 10]]);
    await viewer('back.jpg').waitFor();
    await drag([[x - 60, y]], [[x + 60, y - 10]]);
    await viewer().waitFor();
    await button('Next picture').click();
    await page.goBack();
    await isClosed();
    expect(new URL(page.url()).pathname).toBe(thingPage());
  });

  it('says so when the browser cannot show it, and offers the file', async () => {
    await app.running.upload(drill.code, 'image/heic', HEIC);
    await open(thingPage());
    await thumbnail('photo').click();
    await page.locator('.viewer').getByText('This browser cannot show this picture.').waitFor();
    expect(await page.locator('.viewer').getByRole('link', { name: 'Open the file' }).getAttribute('target')).toBe('_blank');
  });

  it.each([
    ['Add a file', orderPage, 'receipt.pdf', 'application/pdf'],
    ['Add a photo', thingPage, 'side.png', 'image/png'],
  ])('shows the file type message after %s on a phone', async (action, path, name, mimeType) => {
    await open(path());
    await page.getByText(action, { exact: true }).scrollIntoViewIfNeeded();
    await page.getByLabel(action, { exact: true }).setInputFiles({ name, mimeType, buffer: Buffer.from('Neither a photo nor a PDF') });
    const message = page.getByRole('alert').filter({ hasText: 'file type' });
    await message.waitFor({ timeout: 3000 });
    const box = (await message.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThan(PHONE.height);
  });

  it.each([
    ['Add a photo', 'side.png', 'image/png', JPEG, 'image/jpeg'],
    ['Add a receipt', 'invoice.jpg', 'image/jpeg', '\n\n%PDF-1.4 sample', 'application/pdf'],
    ['Add a file', 'slip.pdf', 'application/pdf', JPEG, 'image/jpeg'],
    ['Add a file', 'slip.pdf', 'application/pdf', '\ufeff\r\n%PDF-1.4 sample', 'application/pdf'],
  ] as const)('%s takes %s for what is in it', async (action, name, mimeType, bytes, type) => {
    const isOrder = action === 'Add a file';
    await open(isOrder ? orderPage() : thingPage());
    await page.getByLabel(action, { exact: true }).setInputFiles({ name, mimeType, buffer: Buffer.from(bytes) });
    const { get, detail } = app.running;
    const added = async () => (isOrder ? await get<Order>(`/api/orders/${order.id}`) : await detail(drill.code)).files.slice(3);
    await expect.poll(added).toMatchObject([{ contentType: type }]);
  });
});

describe('zooming', () => {
  it('follows two fingers, and one finger then moves the picture up to its edge', async () => {
    await open(thingPage());
    await openPicture();
    const drag = await fingers();
    const whole = await box();
    const [x, y] = await middle();
    await drag([[x - 40, y], [x + 40, y]], [[x - 160, y], [x + 160, y]]);
    const closer = await box();
    expect(closer.width / whole.width).toBeCloseTo(4, 1);
    expect((await middle())[0]).toBeCloseTo(x, 0);

    await drag([[x, y]], [[x + 60, y + 20]]);
    expect((await box()).x - closer.x).toBeCloseTo(60, 0);
    for (let times = 0; times < 5; times++) await drag([[x - 150, y]], [[x + 150, y]]);
    expect((await box()).x).toBeCloseTo(0, 0);
    await viewer().waitFor();
    expect(await page.evaluate('[visualViewport.scale, scrollX]')).toEqual([1, 0]);

    await drag([[x - 160, y], [x + 160, y]], [[x - 10, y], [x + 10, y]]);
    expect(await box()).toEqual(whole);
  });

  it('goes to the spot of a tap and back, and takes a double tap as one', async () => {
    await open(thingPage());
    await openPicture();
    const whole = await box();
    const spot = [whole.x + whole.width * 0.7, whole.y + whole.height * 0.4] as const;
    const spotInPicture = async () => {
      const { x, y, width, height } = await box();
      return [(spot[0] - x) / width, (spot[1] - y) / height];
    };
    await page.touchscreen.tap(...spot);
    await page.touchscreen.tap(...spot);
    expect((await box()).width).toBeGreaterThan(whole.width * 2.4);
    expect((await spotInPicture())[0]).toBeCloseTo(0.7, 1);
    await page.waitForTimeout(400);
    await page.touchscreen.tap(...spot);
    expect(await box()).toEqual(whole);
  });

  it('works with the mouse and the keyboard', async () => {
    await open(thingPage(), DESKTOP);
    await openPicture();
    const whole = await box();
    const [x, y] = await middle();
    await page.mouse.move(x + 200, y);
    for (let turns = 0; turns < 6; turns++) await page.mouse.wheel(0, -120);
    await expect.poll(async () => (await box()).width).toBeGreaterThan(whole.width * 4);
    const before = await box();
    await page.mouse.down();
    await page.mouse.move(x + 100, y + 50, { steps: 4 });
    await page.mouse.up();
    expect((await box()).x - before.x).toBeCloseTo(-100, 0);
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => Math.round((await box()).x - before.x)).toBe(-180);
    await viewer().waitFor();
    await button('Zoom').click();
    await expect.poll(box).toEqual(whole);
    await page.mouse.click(x, y);
    await expect.poll(async () => (await box()).width).toBeGreaterThan(whole.width * 2.4);
    expect(await page.evaluate('visualViewport.scale')).toBe(1);
  });

  it('stays on the screen when the phone is opened or turned', async () => {
    await open(thingPage(), OPEN_PHONE_ON_ITS_SIDE);
    await openPicture();
    const drag = await fingers();
    const [x, y] = await middle();
    await page.touchscreen.tap(x, y);
    for (let times = 0; times < 3; times++) await drag([[x + 200, y + 200]], [[x - 200, y - 200]]);
    for (const size of [PHONE, OPEN_PHONE, OPEN_PHONE_ON_ITS_SIDE]) {
      await page.setViewportSize(size);
      await expect.poll(async () => {
        const { x, width } = await box();
        return x <= 0 && x + width >= size.width - 1;
      }).toBe(true);
    }
  });
});

it('opens a PDF, and a picture that is clicked with Control, in a new tab', async () => {
  await open(thingPage(), DESKTOP);
  for (const click of [
    () => page.locator('.files a').filter({ hasText: 'PDF' }).click(),
    () => thumbnail('front.jpg').click({ modifiers: ['Control'] }),
  ]) {
    const opened = context.waitForEvent('page');
    await click();
    await (await opened).close();
    expect(await page.locator('.viewer').count()).toBe(0);
  }
});
