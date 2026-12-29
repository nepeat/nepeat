import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { pointsAt } from '../src/shared/cat.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { SETTINGS } from './helpers.js';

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
