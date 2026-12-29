import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it, vi } from 'vitest';
import { startHousehold } from '../src/server/households.js';
import { pointsAt } from '../src/shared/cat.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { SERVER, SETTINGS } from './helpers.js';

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

it('celebrates the new look without covering navigation and links to the highest one earned', async () => {
  await app.running.db.run('UPDATE users SET cat_points = ? WHERE id = 1', pointsAt(5) - 2);
  await page.goto('/');
  await page.getByRole('link', { name: /Emma, .+, level 4/ }).waitFor();
  await app.running.add({ name: 'Spare cable' });
  const news = page.locator('.cat-news');
  await news.waitFor();
  expect(await news.innerText()).toContain('Level 5!');
  expect(await news.getByRole('link').getAttribute('href')).toBe(`${papersUrl}/unlock/5`);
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
