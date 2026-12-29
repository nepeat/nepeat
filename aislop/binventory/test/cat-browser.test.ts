import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it, vi } from 'vitest';
import { startHousehold } from '../src/server/households.js';
import { pointsAt } from '../src/shared/cat.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { SERVER, SETTINGS } from './helpers.js';
import { setInsets } from '@aislop/frontend/shots/contact';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
const papersUrl = 'https://papers.example.com';
beforeEach(async () => {
  app = await serveBrowserApp(inject('site'), { signIn: { ...SETTINGS, papersUrl } });
  page = await (await openChromium()).newPage({
    baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true, reducedMotion: 'reduce',
  });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await page?.close();
  await app?.close();
});

it('celebrates the new look without covering navigation, and its page links to the highest one earned', async () => {
  await app.running.db.run('UPDATE users SET cat_points = ? WHERE id = 1', pointsAt(5) - 2);
  await page.goto('/');
  await page.getByRole('link', { name: /Emma, .+, level 4/ }).waitFor();
  await app.running.add({ name: 'Spare cable' });
  const news = page.locator('.cat-news');
  await news.waitFor();
  expect(await news.innerText()).toContain('Level 5!');
  expect(await news.innerText()).toContain('Paws');
  expect(await news.evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(0);
  await page.getByRole('link', { name: 'Scan', exact: true }).click();
  await expect.poll(() => page.url()).toContain('/scan');
  await app.running.db.run('UPDATE users SET cat_points = ? WHERE id = 1', pointsAt(17));
  await page.goto('/cat');
  const earned = page.getByRole('link', { name: /Unlock in papers/ });
  await earned.waitFor();
  expect(await earned.getAttribute('href')).toBe(`${papersUrl}/unlock/15`);
  expect(await page.getByText(/· Locked/).count()).toBe(2);
});

const sizes = { closed: [382, 580], open: [669, 867], side: [951, 585], installed: [466, 678], 'installed-side': [951, 669], desktop: [1280, 800] } as const;
it.each(Object.entries(sizes))('moves nothing and takes no tap for a new level or a finished mission: %s', async (size, [width, height]) => {
  if (SERVER) await startHousehold(app.running.db, 'Workshop', 1);
  const bin = await app.running.add({ type: 'bin', name: 'Blue' });
  const { code } = await app.running.add({ name: 'Cup', parent: bin.id });
  await page.setViewportSize({ width, height });
  if (size.startsWith('installed')) {
    await page.addInitScript('Object.defineProperty(navigator, "standalone", { value: true })');
    await setInsets(page, { right: 84, bottom: 34 });
  }
  const cat = { name: 'Emma', seat: 'bin', mood: 'full', level: 4, points: 239, day: '2026-06-02', task: 'Add 3 things', goal: 3, done: 2 };
  let now = cat;
  await page.route('**/api/cat**', (route) => route.fulfill({ json: { cat: now, up: false, snack: false } }));
  const places = () => page.evaluate<string[]>(`[...document.querySelectorAll('a, button, input, h1')].filter((each) => !each.closest('.cat-news')).map((each) => {
    const { x, y, width, height } = each.getBoundingClientRect();
    return [each.textContent.replace(/Level \\d/, 'Level').slice(0, 30), x, y, width, height].join(' ');
  })`);
  const change = async (next: Partial<typeof cat>) => {
    now = { ...now, ...next };
    await page.evaluate('dispatchEvent(new Event("binventory:returned"))');
  };
  for (const path of ['/', '/scan', '/stow', `/${code}`, '/cat']) {
    now = cat;
    await page.goto(path);
    await page.locator('h1').first().waitFor();
    if (path !== '/cat') await page.locator('.side .cat-link, .tabs').first().waitFor();
    await page.waitForLoadState('networkidle');
    const before = await places();
    await change({ done: 3, points: 239 });
    await page.locator('.emma.munch').first().waitFor({ state: 'attached' });
    expect(await places(), `${path} mission`).toEqual(before);
    await change({ level: 5, points: 240 });
    const news = page.locator('.cat-news');
    await news.waitFor();
    expect(await places(), `${path} level`).toEqual(before);
    const seen = await page.evaluate<{ taken: boolean; left: number; right: number; top: number }>(`(() => {
      const news = document.querySelector('.cat-news');
      const { left, right, top, bottom } = news.firstElementChild.getBoundingClientRect();
      const taken = [left + 2, (left + right) / 2, right - 2].some((x) => news.contains(document.elementFromPoint(x, (top + bottom) / 2)));
      return { taken, left, right, top };
    })()`);
    expect(seen.taken).toBe(false);
    expect(seen.left).toBeGreaterThanOrEqual(0);
    expect(seen.right).toBeLessThanOrEqual(width - (size.startsWith('installed') ? 84 : 0));
    const bar = page.locator('#app > .current-home');
    if (await bar.count()) {
      const { y, height } = (await bar.boundingBox())!;
      expect(seen.top).toBeGreaterThanOrEqual(y + height);
    }
  }
});

it('lists the looks without a link while papers has no address', async () => {
  await app.running.db.run('UPDATE users SET cat_points = ? WHERE id = 1', pointsAt(8));
  app.update(inject('site'), { signIn: SETTINGS });
  await page.goto('/cat');
  await page.getByText('Level 5 · Earned').waitFor();
  expect(await page.locator('.cat-looks li').count()).toBe(5);
  expect(await page.getByRole('link', { name: /papers/ }).count()).toBe(0);
});

it.skipIf(!SERVER)('announces a level below the name of the household', async () => {
  await startHousehold(app.running.db, 'Workshop', 1);
  await app.running.db.run('UPDATE users SET cat_points = ? WHERE id = 1', pointsAt(5) - 1);
  await page.goto('/');
  const news = page.locator('.cat-news');
  await news.waitFor();
  const bar = (await page.locator('.current-home').boundingBox())!;
  expect((await news.boundingBox())!.y).toBeGreaterThanOrEqual(bar.y + bar.height - 1);
});

it('does not call an unanswered visit a save that a reload would lose', async () => {
  await page.route('**/api/cat/visit', () => undefined);
  const visit = page.waitForRequest('**/api/cat/visit');
  await page.goto('/');
  await visit;
  vi.stubEnv('COMMIT', 'another-build');
  app.update(inject('site'));
  await page.evaluate('dispatchEvent(new Event("online"))');
  await page.locator('.update-mark').click();
  await page.getByRole('button', { name: 'Update binventory' }).waitFor();
  expect(await page.getByText('may not arrive').count()).toBe(0);
});

it('renames from home, remembers sound only here, and hides the cat across reloads', async () => {
  const sounds: string[] = [];
  page.on('request', (request) => { if (request.url().includes('cat-sounds')) sounds.push(request.url()); });
  await page.addInitScript(`Object.defineProperty(navigator, 'audioSession', {value: {type: 'auto'}})`);
  await page.goto('/');
  await page.locator('.cat-link').click();
  await page.getByRole('button', { name: 'Rename' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Miso');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('heading', { name: 'Miso' }).waitFor();
  const sound = page.getByRole('switch', { name: 'Sound on this device' });
  expect(await sound.isChecked()).toBe(false);
  expect(sounds).toEqual([]);
  await sound.check();
  await expect.poll(() => sounds.length).toBe(1);
  expect(await page.evaluate('navigator.audioSession.type')).toBe('ambient');
  await page.reload();
  expect(await sound.isChecked()).toBe(true);
  await page.goto('/account');
  await page.getByRole('checkbox', { name: 'Gamification' }).uncheck();
  await expect.poll(() => app.running.get('/api/cat')).toEqual({ cat: null });
  const visit = page.waitForResponse((response) => response.url().endsWith('/api/cat/visit'));
  await page.goto('/');
  expect(await (await visit).json()).toMatchObject({ cat: null });
  await page.getByRole('searchbox').waitFor();
  expect(await page.locator('.emma').count()).toBe(0);
});
