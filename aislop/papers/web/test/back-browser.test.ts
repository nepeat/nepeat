import { expect, test } from 'vitest';
import { browserTests, question } from './browser.js';

const open = browserTests();

test('Back closes a paper and goes to the page before, and does not leave the app', async () => {
  const home = await open();
  const { page } = home;
  const address = page.url();
  await home.open('vet');
  await page.goBack();
  await page.locator('.paper').waitFor({ state: 'detached' });
  await home.visit('Library');
  await page.locator('.library').waitFor();
  await home.visit('Unsure');
  await question(page).waitFor();
  await page.goBack();
  await page.locator('.check').waitFor({ state: 'detached' });
  expect(await page.locator('.library').isVisible()).toBe(true);
  await page.goBack();
  await page.locator('.today').waitFor();
  await page.goForward();
  await page.locator('.library').waitFor();
  expect(page.url()).toBe(address);
});

test('a paper found in the search closes to the search, and stays open when the page is loaded again', async () => {
  const home = await open();
  const { page } = home;
  await page.locator('input[type=search]').fill('washing machine');
  await page.locator('.results [data-id="warranty"] .over').evaluate((node: HTMLElement) => node.click());
  await page.locator('.paper h1').filter({ hasText: 'warranty' }).waitFor();
  await page.goBack();
  await page.locator('.paper').waitFor({ state: 'detached' });
  expect(await page.locator('.results').first().isVisible()).toBe(true);
  await page.goForward();
  await page.reload();
  await page.locator('.paper h1').filter({ hasText: 'warranty' }).waitFor();
});

test('Back after a deletion does not ask for the deleted paper again', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('vet');
  await button('Paper actions').click();
  await button('Delete').click();
  await page.locator('[data-id="vet"]').waitFor({ state: 'detached' });
  await page.getByText('Paper deleted').waitFor();
  home.log.length = 0;
  await page.goBack();
  await page.waitForFunction(() => !history.state?.papers?.selected);
  expect(await page.locator('.paper').count()).toBe(0);
  expect(home.log).not.toContain('GET /papers/vet');
  await button('Undo').click();
  await page.locator('.paper h1').filter({ hasText: 'Dental cleaning' }).waitFor();
});
