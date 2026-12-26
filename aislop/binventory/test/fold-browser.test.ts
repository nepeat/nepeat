import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Locator, Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareZXingModule } from 'zxing-wasm/writer';
import { CLEAR, render } from '../bench/scene.js';
import type { Order, OrderInput } from '../src/shared/orders.js';
import type { Thing } from '../src/shared/types.js';
import { launchChromium } from './browser-app.js';
import { toBmp } from './camera-feed.js';
import { fakeCamera, openScanner, serveScanApp } from './scan-browser-fixture.js';

/** The page sizes of a folding phone in Safari, with its bars showing. */
const CLOSED = { width: 382, height: 580 };
const CLOSED_ON_ITS_SIDE = { width: 594, height: 368 };
const OPEN = { width: 669, height: 867 };
const OPEN_ON_ITS_SIDE = { width: 951, height: 585 };
const EVERY_POSE = [OPEN_ON_ITS_SIDE, CLOSED, OPEN, CLOSED_ON_ITS_SIDE, OPEN_ON_ITS_SIDE, CLOSED_ON_ITS_SIDE, CLOSED];

const directory = mkdtempSync(join(tmpdir(), 'binventory-fold-'));
let browser: Browser;
let app: Awaited<ReturnType<typeof serveScanApp>>;
let page: Page;
let items: Thing[];
let problems: string[];

vi.setConfig({ testTimeout: 40_000, hookTimeout: 60_000 });

beforeAll(async () => {
  const wasm = readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/writer/zxing_writer.wasm'));
  prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(wasm).buffer } });
  await build({ logLevel: 'error', build: { outDir: directory } });
  browser = await launchChromium([fakeCamera, '--use-fake-ui-for-media-stream']);
});
afterAll(async () => {
  await browser?.close();
  rmSync(directory, { recursive: true });
});
beforeEach(async () => {
  app = await serveScanApp(directory);
  problems = [];
  items = [];
  for (let number = 1; number <= 24; number++) {
    items.push(await app.running.add({ type: 'consumable', name: `Jar ${number}`, level: 'low', parent: app.bin.code }));
  }
});
afterEach(async () => {
  await page?.close();
  await app?.close();
  expect(problems).toEqual([]);
});

async function open(path: string, size = CLOSED) {
  page = await browser.newPage({ baseURL: app.address, viewport: size });
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto(path);
}
const box = async (part: Locator) => (await part.boundingBox())!;
const field = (label: string) => page.getByLabel(label, { exact: true });
const button = (name: string | RegExp) => page.getByRole('button', { name });

/** Until the new layout is drawn and the scroll position is corrected. */
const settled = () => page.evaluate('new Promise((done) => setTimeout(done, 100))');

/** Goes through every pose, and checks in each that the page is still the one from before. */
async function fold(check: () => Promise<void>) {
  await page.locator('main').evaluate((main) => Object.assign(main, { isTheSame: true }));
  for (const size of EVERY_POSE) {
    await page.setViewportSize(size);
    await settled();
    expect(await page.locator('main').evaluate((main) => 'isTheSame' in main)).toBe(true);
    expect(await page.locator('html').evaluate((html) => html.scrollWidth - html.clientWidth)).toBe(0);
    await check();
  }
}

describe('each pose', () => {
  it('puts the tabs at the side when there is little height or much width', async () => {
    await open('/');
    const tabs = page.getByRole('navigation', { name: 'Main' });
    const shape = async () => {
      const { x, y, width, height } = await box(tabs);
      return { x, bottom: y + height, isUpright: height > width, width };
    };
    expect(await shape()).toMatchObject({ x: 0, bottom: CLOSED.height, isUpright: false });
    await page.setViewportSize(OPEN);
    expect(await shape()).toMatchObject({ x: 0, bottom: OPEN.height, isUpright: false });
    for (const size of [CLOSED_ON_ITS_SIDE, OPEN_ON_ITS_SIDE]) {
      await page.setViewportSize(size);
      expect(await shape()).toMatchObject({ x: 0, bottom: size.height, isUpright: true });
      expect((await shape()).width).toBeLessThan(80);
      for (const tab of await tabs.getByRole('link').all()) expect((await box(tab)).height).toBeGreaterThanOrEqual(44);
    }
  });

  it('shows recent activity and what to count next on the home page when it is open', async () => {
    await open('/');
    await page.getByText('Count Shelf next').waitFor();
    expect(await page.getByRole('heading', { name: 'Recent activity' }).count()).toBe(0);
    for (const size of [OPEN, OPEN_ON_ITS_SIDE]) {
      await page.setViewportSize(size);
      await page.getByRole('heading', { name: 'Recent activity' }).waitFor();
      await page.getByRole('heading', { name: 'Count next' }).waitFor();
      await page.locator('.home .history').getByText('Jar 24').waitFor();
    }
  });

  it('covers nothing on the home page of an installed app, where the controls of the phone are on one side', async () => {
    await open('/', { width: 678, height: 466 });
    for (const side of ['left', 'right']) {
      await page.evaluate(`document.documentElement.style = '--inset-${side}: 84px'`);
      await page.getByRole('link', { name: 'Add', exact: true }).click({ trial: true });
      const [add, tabs] = [await box(page.locator('.action').last()), await box(page.getByRole('navigation', { name: 'Main' }))];
      const [from, to] = side === 'left' ? [84 + 72, 678] : [72, 678 - 84];
      expect([tabs.width, add.x > from, add.x + add.width <= to]).toEqual([from, true, true]);
      expect(await page.locator('.home-parts > div').evaluate((part) => part.scrollWidth > part.clientWidth)).toBe(false);
    }
  });

  it('shows the list next to what was opened from it, also when it was opened on the closed phone', async () => {
    const jar = items[3]!;
    await open('/list/low');
    await page.getByRole('link', { name: jar.name, exact: false }).filter({ hasText: jar.code }).click();
    await page.getByRole('heading', { name: jar.name }).waitFor();
    expect(await page.locator('.pane').count()).toBe(0);

    await page.setViewportSize(OPEN_ON_ITS_SIDE);
    const list = page.getByRole('region', { name: 'Running low or out' });
    await list.getByText(jar.code).waitFor();
    const [left, right] = [await box(list), await box(page.locator('main'))];
    expect([Math.round(left.x + left.width), Math.round(right.x)]).toEqual([476, 476]);
    expect(await list.locator('[aria-current]').innerText()).toContain(jar.code);

    await list.getByText(items[4]!.code).click();
    await page.getByRole('heading', { name: items[4]!.name }).waitFor();
    await button('Close').click();
    await page.waitForURL('**/list/low');
  });

  it('shows the tree next to a place, and its contents next to a thing in it', async () => {
    await open(`/${app.bin.code}`, OPEN_ON_ITS_SIDE);
    const tree = page.getByRole('navigation', { name: 'Places' });
    await tree.locator('[aria-current]').filter({ hasText: 'Tote' }).waitFor();
    await page.locator('main').getByText(items[0]!.code).click();
    await page.getByRole('heading', { name: items[0]!.name, exact: true }).waitFor();
    await page.getByRole('region', { name: 'Tote' }).getByText(items[1]!.code).waitFor();
    expect(await tree.count()).toBe(0);
  });
});

it.each([
  ['closed', CLOSED],
  ['closed on its side', CLOSED_ON_ITS_SIDE],
  ['open', OPEN],
  ['open on its side', OPEN_ON_ITS_SIDE],
  ['closed, without the bars of the browser', { width: 466, height: 678 }],
])('shows the camera and the code field as soon as the camera is opened, when the phone is %s', async (_, size) => {
  await open(`/count/${app.bin.code}`, size);
  await button('Open camera').click();
  await page.locator('video').waitFor();
  const below = [page.getByRole('navigation', { name: 'Main' }), button(/^Compare/)];
  await expect
    .poll(async () => {
      const panel = await box(page.locator('.scan-panel'));
      const ends = [size.height];
      for (const part of below) {
        const { x, y, width } = await box(part);
        const isBeside = x >= panel.x + panel.width || x + width <= panel.x;
        if (!isBeside) ends.push(y);
      }
      return panel.y >= 0 && panel.y + panel.height <= Math.min(...ends);
    })
    .toBe(true);
});

describe('opening, closing and turning the phone', () => {
  it('keeps a half-filled form and its photo', async () => {
    await open('/new');
    const name = field('Name');
    await name.fill('Half finished');
    await field('Serial number').fill('SN-1');
    const picture = await render({ width: 600, height: 400, seed: 3, placed: [], conditions: CLEAR });
    const photo = { name: 'box.bmp', mimeType: 'image/bmp', buffer: toBmp(picture) };
    await page.locator('.label-photos input[type=file]').setInputFiles(photo);
    await field('Keep this photo').waitFor();
    await name.focus();
    await fold(async () => {
      expect(await name.inputValue()).toBe('Half finished');
      expect(await field('Serial number').inputValue()).toBe('SN-1');
      expect(await field('Keep this photo').isChecked()).toBe(true);
      expect(await page.evaluate('document.activeElement.value')).toBe('Half finished');
    });
  });

  it('keeps the choice to print a label, and shows all of the label', async () => {
    await open('/new?as=portable+bin');
    await field('Name').fill('Half finished');
    await field('Print its label').check();
    const label = page.getByRole('img', { name: /^Label for/ });
    await label.waitFor();
    await fold(async () => {
      expect(await field('Print its label').isChecked()).toBe(true);
      await label.evaluate((picture) => picture.scrollIntoView({ block: 'center' }));
      const [picture, add] = [await box(label), await box(button('Add'))];
      expect(picture.y).toBeGreaterThanOrEqual(0);
      expect(picture.y + picture.height).toBeLessThanOrEqual(add.y);
      expect(picture.width / picture.height).toBeCloseTo(2, 1);
    });
  });

  it('keeps the dialog for printing a label, and shows all of it without scrolling', async () => {
    await open(`/${items[0]!.code}`);
    await button('Print').click();
    const dialog = page.getByRole('dialog', { name: 'Print the label' });
    await dialog.getByRole('img').waitFor();
    await dialog.getByText('No computer is ready to print.').waitFor();
    await field('75 mm, for small bins').check();
    await fold(async () => {
      expect(await field('75 mm, for small bins').isChecked()).toBe(true);
      expect(await dialog.evaluate((node) => node.scrollHeight - node.clientHeight)).toBe(0);
      const { y, height } = await box(dialog);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y + height).toBeLessThanOrEqual(page.viewportSize()!.height);
    });
  });

  it('keeps what is being added on the page for stowing', async () => {
    await open(`/stow/${app.bin.code}`);
    await button('New item').click();
    const dialog = page.getByRole('dialog', { name: 'New item' });
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Half finished');
    await fold(async () => {
      expect(await dialog.getByRole('textbox', { name: 'Name', exact: true }).inputValue()).toBe('Half finished');
      const [frame, add] = [await box(dialog), await box(dialog.getByRole('button', { name: 'Add', exact: true }))];
      const { width, height } = page.viewportSize()!;
      expect([frame.x >= 0, frame.x + frame.width <= width, frame.y >= 0]).toEqual([true, true, true]);
      expect(add.y + add.height).toBeLessThanOrEqual(height);
    });
  });

  it('keeps a count, what is typed in it, and the step it is at', async () => {
    await open(`/count/${app.bin.code}`);
    await page.getByRole('checkbox').nth(0).check();
    await page.getByRole('checkbox').nth(5).check();
    await field('Code or name of what is here').fill('Jar 2');
    await fold(async () => {
      expect(await page.getByRole('checkbox', { checked: true }).count()).toBe(2);
      expect(await field('Code or name of what is here').inputValue()).toBe('Jar 2');
      expect(await button('Compare (2 ticked)').isVisible()).toBe(true);
    });
    await button('Compare (2 ticked)').click();
    await fold(async () => {
      expect(await page.getByRole('heading', { name: 'Check the difference' }).isVisible()).toBe(true);
    });
    await button('Save count').click();
    await page.getByText('2 confirmed').waitFor();
  });

  it('keeps the queue of counts and the search in it', async () => {
    await open('/count');
    await field('Code or name of another bin').fill('To');
    await fold(async () => {
      expect(await field('Code or name of another bin').inputValue()).toBe('To');
    });
  });

  it('keeps what was received so far, and the number that is being typed', async () => {
    const order = await app.running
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
      .then((response) => response.json() as Promise<Order>);
    await open(`/orders/${order.id}/receive/${order.lines[0]!.id}?in=${app.bin.code}`);
    await field('Serial number').fill('SN-1');
    await button('Receive').click();
    await page.getByText('Received just now (1)').waitFor();
    await field('Serial number').fill('SN-2 half');
    await field('Vendor').fill('Example');
    await fold(async () => {
      expect(await page.getByText('Received just now (1)').isVisible()).toBe(true);
      expect(await page.getByText('Number 2 of 3').isVisible()).toBe(true);
      expect(await field('Serial number').inputValue()).toBe('SN-2 half');
      expect(await field('Vendor').inputValue()).toBe('Example');
    });
  });

  it('keeps the camera running and on the screen', async () => {
    page = (await openScanner(browser, app.address, '/move')).page;
    await page.setViewportSize(CLOSED);
    await button('Open camera').click();
    const video = page.locator('video');
    await expect.poll(() => video.evaluate((each: { videoWidth: number }) => each.videoWidth)).toBeGreaterThan(0);
    await video.evaluate((each) => Object.assign(each, { isTheSame: true }));
    await fold(async () => {
      expect(await video.evaluate((each) => 'isTheSame' in each)).toBe(true);
      expect(await video.evaluate((each: { paused: boolean }) => each.paused)).toBe(false);
      const { width, height: screen } = page.viewportSize()!;
      const tabs = await box(page.getByRole('navigation', { name: 'Main' }));
      const { y, height } = await box(page.locator('.scan-panel'));
      expect([width, y >= 0, y + height <= (tabs.y > 0 ? tabs.y : screen)]).toEqual([width, true, true]);
      expect((await box(video)).height).toBeGreaterThan(200);
    });
    expect(await page.evaluate('camera.asked')).toBe(1);
    expect(await page.evaluate('camera.live()')).toBe(1);
  });

  it('keeps the same row at the top of a list', async () => {
    await open('/list/low');
    const row = page.locator('.row', { hasText: items[17]!.code });
    await row.waitFor();
    const { y: start } = await box(row);
    await page.evaluate(`scrollBy(0, ${start - 20})`);
    await settled();
    await fold(async () => {
      const { y } = await box(row);
      expect(y).toBeGreaterThan(10);
      expect(y).toBeLessThan(30);
    });
  });
});
