import { expect, test } from 'vitest';
import { browserTests } from './browser.js';

const start = browserTests();

test('typing a slash in a postcard stays in the message', async () => {
  const home = await start({ width: 1280, height: 800 });
  const { page } = home;
  await home.elsewhere('note', { key: 'kind', value: 'Postcard' });
  await home.visit('Library');
  await home.open('note');
  await page.locator('.facts > div').filter({ hasText: /^Message/ }).getByRole('button', { name: 'Add' }).click();
  const message = page.getByRole('textbox', { name: 'Message' });
  await message.pressSequentially('Arrived 10/15');
  expect(await page.getByRole('searchbox').inputValue()).toBe('');
  expect(await message.inputValue()).toBe('Arrived 10/15');
});

test('a handwritten card can be filed without a date or address and transcribed over several lines', async () => {
  const home = await start();
  const { page, button } = home;
  await home.elsewhere('note', { key: 'kind', value: 'Postcard' });
  await home.visit('Library');
  await home.open('note');
  const row = page.locator('.facts > div').filter({ hasText: /^Message/ });
  await row.getByRole('button', { name: 'Add' }).click();
  const message = page.getByRole('textbox', { name: 'Message' });
  await message.fill('The lighthouse\nat dawn');
  await button('Save').click();
  await button('Dismiss').click();
  await expect.poll(() => row.locator('.value').innerText()).toBe('The lighthouse\nat dawn');
  await expect.poll(async () => (await home.paper('note')).message).toBe('The lighthouse\nat dawn');
  await row.locator('.value').click();
  await button('Other').click();
  expect(await message.inputValue()).toBe('The lighthouse\nat dawn');
});
