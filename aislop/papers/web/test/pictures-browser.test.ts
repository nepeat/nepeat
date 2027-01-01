import { expect, test } from 'vitest';
import { browserTests, failure } from './browser.js';

const open = browserTests();

test('the last scan disappears while the next is pending, under the site image policy', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page } = home;
  await page.route('**/unsure', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), 'Content-Security-Policy': "img-src 'self' blob: data:; connect-src 'self'" } });
  });
  let release!: () => void;
  const second = new Promise<void>(resolve => { release = resolve; });
  home.between = async (_, path) => {
    if (!path.endsWith('size=full')) return;
    const first = path.startsWith('/papers/vet/');
    if (!first) await second;
    return new Response(`<svg xmlns="http://www.w3.org/2000/svg" width="85" height="110"><rect width="85" height="110" fill="${first ? 'red' : 'blue'}"/></svg>`,
      { headers: { 'Content-Type': 'image/svg+xml' } });
  };
  await page.goto(new URL('/unsure', page.url()).href);
  const scan = page.locator('.check-page img');
  const pixel = () => scan.evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    const context = document.createElement('canvas').getContext('2d')!;
    context.drawImage(img, 0, 0);
    return [...context.getImageData(1, 1, 1, 1).data];
  });
  expect(await pixel()).toEqual([255, 0, 0, 255]);
  const rows = page.locator('.review-list button');
  async function next() {
    const loading = page.waitForRequest(request => request.url().endsWith('size=full'));
    await rows.nth(1).click();
    await loading;
    expect(await scan.count()).toBe(0);
  }
  await next();
  await rows.first().click();
  expect(await pixel()).toEqual([255, 0, 0, 255]);
  await next();
  release();
  expect(await pixel()).toEqual([0, 0, 255, 255]);
});

test.each([false, true])('Unsure starts with the question, and drops it when another is picked (redaction: %s)', async covered => {
  const home = await open({ width: 1280, height: 800 });
  const { page, log } = home;
  if (covered) await home.redact();
  const first = `/papers/vet/pages/1${covered ? '/layout' : ''}?size=full`;
  home.between = (_, path) => path === first ? 'none' : undefined;
  await page.goto(new URL('/unsure', page.url()).href, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.review-list img')].filter(img => img.naturalWidth).length >= 3);
  const pictures = log.slice(log.lastIndexOf('GET /catalog')).filter(line => line.includes('/pages/'));
  expect(pictures[0]).toBe(`GET ${first}`);
  if (covered) expect(pictures.every(line => line.includes('/layout?'))).toBe(true);
  const cancelled = page.waitForEvent('requestfailed', r => r.url().endsWith(first));
  await page.locator('.review-list button').nth(1).click();
  await page.waitForFunction(() => document.querySelector<HTMLImageElement>('.check-page img')?.naturalWidth);
  await cancelled;
});

test('Library limits outstanding thumbnails, cancels them on scroll and fills the new rows', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page, log } = home;
  home.between = (_, path) => path.endsWith('size=thumb') ? 'none' : undefined;
  await page.goto(new URL('/library#view=list', page.url()).href, { waitUntil: 'domcontentloaded' });
  await page.locator('.library .slip').first().waitFor();
  const thumbs = () => log.slice(log.lastIndexOf('GET /catalog')).filter(line => line.endsWith('size=thumb'));
  await expect.poll(() => thumbs().length).toBeGreaterThan(1);
  const started = thumbs();
  expect(started.length).toBeLessThanOrEqual(4);
  const cancelled = page.waitForEvent('requestfailed', r => r.url().endsWith(started[0]!.slice(4)));
  home.between = undefined;
  await page.locator('.time').evaluate(node => { node.scrollTop = node.scrollHeight; });
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.library img')].some(img => img.naturalWidth && img.getBoundingClientRect().top > 0));
  await cancelled;
});

test.each([false, true])('one stalled Library thumbnail leaves room for the rest and is dropped on switching to Unsure (redaction: %s)', async covered => {
  const home = await open({ width: 1280, height: 800 });
  const { page } = home;
  if (covered) await home.redact();
  const held = `/papers/rent/pages/1${covered ? '/layout' : ''}?size=thumb`;
  home.between = (_, path) => path === held ? 'none' : undefined;
  await page.goto(new URL('/library', page.url()).href, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.library img')].filter(img => img.naturalWidth).length >= 5);
  const cancelled = page.waitForEvent('requestfailed', r => r.url().endsWith(held));
  await home.visit('Unsure');
  await page.waitForFunction(() => document.querySelector<HTMLImageElement>('.check-page img')?.naturalWidth);
  await cancelled;
});

test('failed covered thumbnails free their slots without putting retry buttons inside rows', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page } = home;
  await home.redact();
  home.between = (_, path) => path.endsWith('/layout?size=thumb') ? failure(503) : undefined;
  await home.visit('Unsure');
  const list = page.locator('.review-list');
  await list.getByText('Page unavailable').nth(4).waitFor();
  expect(await list.locator('button button').count()).toBe(0);
  await list.locator('button').nth(1).click();
  await page.locator('.asking h2').filter({ hasText: 'Glasses' }).waitFor();
});

test('a paper opens on the chosen thumbnail without fetching the whole strip', async () => {
  const home = await open();
  const { page, log } = home;
  await page.goto(new URL('/papers/w-manual?page=43', page.url()).href);
  await page.waitForFunction(() => document.querySelector<HTMLImageElement>('.leaves [aria-label="Page 44"] img')?.naturalWidth);
  const shown = await page.locator('.leaves').evaluate(strip => {
    const { left, right } = strip.getBoundingClientRect();
    return [...strip.children].flatMap((page, index) => {
      const box = page.getBoundingClientRect();
      return box.right > left && box.left < right ? [index + 1] : [];
    });
  });
  const requests = log.flatMap(line => Number(/\/w-manual\/pages\/(\d+)\?size=thumb/.exec(line)?.[1]) || []);
  expect(requests[0]).toBe(43);
  expect(requests.sort((a, b) => a - b)).toEqual(shown);
});

test.each([false, true])('a held scan does not block its neighbour, and a jump drops it (redaction: %s)', async covered => {
  const home = await open();
  const { page, button } = home;
  if (covered) await home.redact();
  const first = `/papers/w-manual/pages/1${covered ? '/layout' : ''}?size=full`;
  home.between = (_, path) => path === first ? 'none' : undefined;
  await page.goto(new URL('/papers/w-manual', page.url()).href);
  await button('Page 1').click();
  await page.locator('.leaf[data-page="2"] .page-text').waitFor();
  expect(home.log).toContain(`GET ${first}`);
  const cancelled = page.waitForEvent('requestfailed', r => r.url().endsWith(first));
  await page.getByRole('slider', { name: 'Go to page' }).press('End');
  await page.locator('.leaf[data-page="212"] .page-text').waitFor();
  await cancelled;
});
