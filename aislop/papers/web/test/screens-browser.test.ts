import { expect, test } from 'vitest';
import type { Card } from '../src/shared/types.js';
import { browserTests, failure, question } from './browser.js';

const open = browserTests();
const sizes = [[382, 580], [594, 368], [669, 867], [951, 585], [1280, 800]] as const;
const long = 'Rindfleischetikettierungsüberwachungsaufgabenübertragungsgesetz, Festsetzung der Vorauszahlungen';
const card = (over: Partial<Card>): Card =>
  ({ id: 'a', title: long, sender: long, kind: 'Letter', date: '2026-12-20', unsure: [], pages: 1, ready: 1, plain: false, ...over });
const withCards = (...papers: Card[]) => async (_: string, path: string, next: () => Promise<Response>) =>
  path === '/catalog' ? Response.json({ ...await (await next()).json(), papers, queue: [] }) : undefined;

test('near matches alone are headed Closest, not No such paper', async () => {
  const { page } = await open();
  const search = page.getByRole('searchbox');
  await search.fill('vet 2010');
  await page.locator('.results [data-id="vet"]').waitFor();
  expect(await page.locator('.results > h2').allTextContents()).toEqual(['Closest']);
  expect(await page.getByText('No such paper').count()).toBe(0);
  await search.fill('nonexistent');
  await page.getByText('No such paper').waitFor();
  expect(await page.getByText('Closest').count()).toBe(0);
});

test.each(sizes)('the upload notice does not cover Yes or Skip in Unsure (%i × %i)', async (width, height) => {
  const home = await open({ width, height });
  const { page, button } = home;
  home.between = (method, path) => method === 'POST' && path === '/uploads' ? 'none' : undefined;
  await button('Add').click();
  await page.locator('input[multiple]').last().setInputFiles({ name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7') });
  await page.locator('.upload .main').click();
  await page.locator('.corner progress').waitFor();
  await home.visit('Unsure');
  await question(page).waitFor();
  const notice = (await page.locator('.corner > div').boundingBox())!;
  for (const target of [button('Skip'), page.locator('.decide .main'), button('Other'), page.locator('.asking h2'), page.locator('.value-asked')]) {
    const box = (await target.boundingBox())!;
    const apart = box.x >= notice.x + notice.width || notice.x >= box.x + box.width || box.y >= notice.y + notice.height || notice.y >= box.y + box.height;
    expect(apart, await target.innerText()).toBe(true);
  }
});

test.each(sizes)('Save stays on one line beside a long value, and nothing in Unsure lies over the title (%i × %i)', async (width, height) => {
  const home = await open({ width, height, between: async (_, path, next) => {
    if (path !== '/papers/vet') return;
    const paper = await (await next()).json();
    Object.assign(paper.fields.sender, { value: long, choices: [{ value: long + ' 2', place: null }, { value: 'Office', place: null }, { value: 'Office', place: null }] });
    return Response.json(paper);
  } });
  const { page, button } = home;
  await home.visit('Unsure');
  await question(page).waitFor();
  expect(await button('Office').count()).toBe(1);
  const title = (await question(page).boundingBox())!;
  const picture = (await page.locator('.check-page').boundingBox())!;
  expect(title.y >= picture.y + picture.height || title.x >= picture.x + picture.width).toBe(true);
  await button('Other').click();
  await page.evaluate(() => document.fonts.ready);
  expect(await button('Save').evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getClientRects().length;
  })).toBe(1);
});

test('pages that are not read yet say so, and come when they are', async () => {
  let ready = 1;
  const home = await open({ between: async (_, path, next) => {
    if (path === '/papers/w-manual') return Response.json({ ...await (await next()).json(), ready });
    if (path.startsWith('/papers/w-manual/pages/2?') && ready < 2) return failure(404);
  } });
  const { page } = home;
  await home.visit('Library');
  await home.open('w-manual');
  const second = page.locator('.leaves > button').nth(1);
  await second.getByText('Not read yet').waitFor();
  ready = 212;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await second.locator('img').waitFor();
});

test('photo comparison starts on the scan and shows search marks only on that image', async () => {
  const place = { page: 1, box: [.2, .05, .6, .04] };
  const home = await open({ between: (_, path) => {
    if (path === '/search') return Response.json({
      understood: 'market', words: ['market'], almost: [],
      found: [{ id: 'groceries', passages: [{ page: 1, text: 'Market', places: [place] }], lines: [] }],
    });
  } });
  const { page, button } = home;
  await page.getByRole('searchbox').fill('market');
  await page.locator('.results [data-id="groceries"] .over').click();
  await button('Page 1').click();
  const viewer = page.getByRole('dialog');
  const scan = viewer.getByRole('button', { name: 'Scan' });
  const original = viewer.getByRole('button', { name: 'Original' });
  const path = '/api/v1/papers/groceries/pages/1?size=full';
  expect(await scan.getAttribute('aria-pressed')).toBe('true');
  expect(await viewer.locator('[aria-current=page] img').getAttribute('src')).toBe(path);
  expect(await viewer.locator('.spot').count()).toBe(1);
  expect(home.log.some(request => request.includes('original=true'))).toBe(false);
  await original.press('Space');
  expect(await original.getAttribute('aria-pressed')).toBe('true');
  expect(await viewer.locator('[aria-current=page] img').getAttribute('src')).toBe(`${path}&original=true`);
  expect(await viewer.locator('.spot').count()).toBe(0);
  await scan.tap();
  expect(await viewer.locator('.spot').count()).toBe(1);
  await original.tap();
  await button('Next').click();
  expect(await scan.getAttribute('aria-pressed')).toBe('true');
  const link = viewer.getByRole('link', { name: 'Download original photo' });
  expect(await link.getAttribute('href')).toBe('/api/v1/papers/groceries/pages/2/original');
  expect(await link.evaluate((node: HTMLAnchorElement) => node.hasAttribute('download'))).toBe(true);
  const disposition = await link.evaluate(async (node: HTMLAnchorElement) => (await fetch(node.href)).headers.get('Content-Disposition'));
  expect(disposition).toContain('groceries-2.svg');
  await button('Close').click();
  expect(await page.getByRole('link', { name: 'Download original' }).getAttribute('href')).toBe('/api/v1/papers/groceries/original');
});

test('opening the phone in the middle of a correction keeps it', async () => {
  const home = await open();
  const { page, button } = home;
  await home.visit('Unsure');
  await question(page).waitFor();
  await button('Other').click();
  await page.locator('.writing input').last().fill('Half a wo');
  for (const [width, height] of [[951, 585], [669, 867], [594, 368], [382, 580]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(100);
    expect(await page.locator('.writing input').last().inputValue()).toBe('Half a wo');
  }
});

test('a wrapped uncertain sender leaves room for the kind below', async () => {
  const { page } = await open({ between: withCards(card({ unsure: ['sender'] })) });
  const sender = page.locator('.meta .guess > span');
  const kind = page.locator('.meta > span').last();
  const text = (await sender.boundingBox())!;
  expect(text.height).toBeGreaterThan(36);
  expect(text.y + text.height).toBeLessThanOrEqual((await kind.boundingBox())!.y);
});

test('a guess passes under the name of the month', async () => {
  const { page } = await open({ between: withCards(card({ unsure: ['date'] }), ...Array.from({ length: 20 }, (_, i) => card({ id: `b${i}` }))) });
  const guess = page.locator('.guess').first();
  await guess.evaluate((node: HTMLElement) => {
    const heading = node.closest('.month')!.querySelector('h2')!;
    const { top, height } = node.getBoundingClientRect();
    document.scrollingElement!.scrollTop += top + height / 2 - heading.getBoundingClientRect().height - document.querySelector('.head')!.getBoundingClientRect().height + 2;
  });
  const top = await guess.evaluate((node: HTMLElement) => {
    const { left, top, height } = node.getBoundingClientRect();
    return document.elementFromPoint(left + 5, top + height / 2)?.closest('h2, .guess')?.tagName;
  });
  expect(top).toBe('H2');
});

test('a paper dated later than today stands above today, and one from 1962 leaves the strip readable', async () => {
  for (const [width, height] of [sizes[0], sizes[4]]) {
    const { page } = await open({ width, height, between: withCards(card({ id: 'late', date: '2027-02-10' }), card({}), card({ id: 'old', date: '1962-04-03' })) });
    const y = async (selector: string) => (await page.locator(selector).first().boundingBox())!.y;
    expect(await y('[data-month="2027-02"]')).toBeLessThan(await y('.today'));
    expect(await y('[data-month="2026-12"]')).toBeGreaterThan(await y('.today'));
    const names = await page.locator('.years span:not(.unnamed)').evaluateAll(nodes => nodes.map(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const { left, right, top, bottom } = range.getBoundingClientRect();
      return { left, right, top, bottom };
    }));
    expect(names.length).toBeGreaterThan(4);
    for (const [i, name] of names.slice(1).entries()) {
      const before = names[i]!;
      expect(name.left >= before.right || name.top >= before.bottom - 1).toBe(true);
    }
  }
});

test.each([sizes[0], sizes[4]])('a lone old paper gets one tappable end and leaves most of the strip for recent months (%i × %i)', async (width, height) => {
  const { page } = await open({ width, height, between: withCards(card({}), card({ id: 'old', date: '1962-04-03' })) });
  const strip = page.locator('.strip');
  const box = (await strip.boundingBox())!;
  const year = strip.getByText('1962', { exact: true });
  const size = (await year.locator('..').boundingBox())!;
  const fraction = size.width / box.width;
  expect(fraction).toBeGreaterThan(.08);
  expect(fraction).toBeLessThan(.25);
  if (width >= 1104) await year.click();
  else await year.tap();
  await expect.poll(() => page.locator('[data-month="1962-04"]').evaluate(node => node.getBoundingClientRect().top)).toBeLessThan(height);
});

test('the bar and the pages keep clear of the edges of an iPhone', async () => {
  const { page, visit } = await open();
  await page.evaluate(() => {
    for (const [side, size] of Object.entries({ top: 40, right: 30, bottom: 34, left: 0 })) document.documentElement.style.setProperty(`--inset-${side}`, `${size}px`);
  });
  await expect.poll(() => page.locator('.tabs button').first().evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect().bottom;
  })).toBeLessThanOrEqual(580 - 34);
  const mark = (await page.locator('.desk > .wordmark').boundingBox())!;
  expect(mark.y).toBeGreaterThanOrEqual(40);
  expect((await page.getByRole('searchbox').boundingBox())!.y - mark.y - mark.height).toBeCloseTo(8, 0);
  await visit('Unsure');
  await question(page).waitFor();
  const yes = (await page.locator('.decide .main').boundingBox())!;
  expect(yes.x + yes.width).toBeLessThanOrEqual(382 - 30);
  expect(yes.y + yes.height).toBeLessThanOrEqual((await page.locator('.tabs').boundingBox())!.y);
});

test.each(sizes)('a wide page is shown whole, alone and in a strip (%i × %i)', async (width, height) => {
  let pages = 1;
  const home = await open({ width, height, between: async (_, path, next) => {
    if (path === '/papers/warranty') return Response.json({ ...await (await next()).json(), pages, ready: pages });
    if (path.startsWith('/papers/warranty/pages/')) return new Response(
      '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="400"><rect width="1200" height="400" fill="#b9793a"/></svg>',
      { headers: { 'Content-Type': 'image/svg+xml' } });
  } });
  const { page } = home;
  const ratio = () => page.locator('.leaves img').first().evaluate(img => img.clientWidth / img.clientHeight);
  const box = async (name: string) => (await page.locator(`.leaves ${name}`).first().boundingBox())!;
  await home.open('warranty');
  await expect.poll(ratio).toBeCloseTo(3, 1);
  const room = await page.locator('.leaves').evaluate(node => {
    const { paddingLeft, paddingRight } = getComputedStyle(node);
    return node.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
  });
  expect((await box('img')).width).toBeCloseTo(room, 0);
  expect((await box('img')).height).toBeLessThan(height * 0.7);
  pages = 3;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => page.locator('.leaves > button').count()).toBe(3);
  await expect.poll(ratio).toBeCloseTo(3, 1);
  const sheet = await box('.sheet'), picture = await box('img');
  expect(picture.x).toBeGreaterThanOrEqual(sheet.x - 0.5);
  expect(picture.x + picture.width).toBeLessThanOrEqual(sheet.x + sheet.width + 0.5);
});
