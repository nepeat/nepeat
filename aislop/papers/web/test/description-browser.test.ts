import { expect, test } from 'vitest';
import { browserTests, failure } from './browser.js';

const open = browserTests();

test.each([[382, 580], [1280, 800]])('edit, search, clear and undo a description at %i wide', async (width, height) => {
  const home = await open({ width, height });
  const { page, button } = home;
  const before = await home.paper('warranty');
  await home.open('warranty');
  await button('Add description').click();
  const field = page.getByRole('textbox', { name: 'Description' });
  await field.fill('**Sapphire**');
  await field.press('Enter');
  await page.keyboard.type('Box / shelf 3');
  const text = '**Sapphire**\nBox / shelf 3';
  expect(await field.inputValue()).toBe(text);
  if (width < 1104) {
    await page.evaluate(() => {
      Object.defineProperty(visualViewport, 'height', { value: 245, configurable: true });
      visualViewport!.dispatchEvent(new Event('resize'));
    });
    const rect = await page.locator('.description').boundingBox();
    expect(rect!.x).toBe(16);
    expect(rect!.width).toBe(width - 32);
    expect(rect!.y).toBeGreaterThanOrEqual(15);
    expect(rect!.y + rect!.height).toBeLessThanOrEqual(230);
  }
  await button('Save').click();
  await button('Edit description').waitFor();
  const note = page.locator('.markdown');
  expect(await note.innerText()).toBe('Sapphire\nBox / shelf 3');
  expect(await note.locator('strong').innerText()).toBe('Sapphire');
  expect(await home.paper('warranty')).toMatchObject({ description: text, summary: before.summary, fields: before.fields });
  expect((await home.catalog()).papers.find(p => p.id === 'warranty')).not.toHaveProperty('description');
  await button('Edit description').click();
  await field.fill('A second edit');
  await button('Save').click({ trial: true });
  await button('Cancel').click();
  await button('Dismiss').click();
  await button('Back').click();
  const search = page.getByRole('searchbox');
  await search.fill('sapphire');
  await search.press('Enter');
  await page.locator('.results [data-id="warranty"]').getByText('Description', { exact: true }).waitFor();
  await home.open('warranty');
  await button('Edit description').click();
  expect(await field.inputValue()).toBe(text);
  await field.fill('Discard this');
  await field.press('Escape');
  await button('Edit description').click();
  expect(await field.inputValue()).toBe(text);
  await field.fill('');
  await button('Save').click();
  await button('Add description').waitFor();
  expect((await home.paper('warranty')).description).toBeUndefined();
  await button('Undo').click();
  await button('Edit description').waitFor();
  expect((await home.paper('warranty')).description).toBe(text);
});

test('a description never embeds remote content or runs HTML; only web links are active', async () => {
  const home = await open();
  const { page, button } = home;
  const sent: string[] = [];
  await page.context().route('https://example.invalid/**', route => {
    sent.push(route.request().url());
    return route.fulfill({ body: 'Example' });
  });
  await home.open('vet');
  await button('Add description').click();
  const field = page.getByRole('textbox', { name: 'Description' });
  await field.fill([
    '<script>alert(1)</script>',
    '<img src="https://example.invalid/private">',
    '![photo](https://example.invalid/picture)',
    '[bad](javascript:alert(1)) [bad](data:text/html,abc) [relative](/auth)',
    '- *Open* the [receipt](https://example.invalid/slip)',
  ].join('\n\n'));
  await button('Save').click();
  const note = page.locator('.markdown');
  await note.locator('li em').waitFor();
  expect(await note.locator('img,script,iframe,object,embed').count()).toBe(0);
  expect(await note.locator('a').allTextContents()).toEqual(['receipt']);
  expect(sent).toEqual([]);
  const popup = page.waitForEvent('popup');
  await note.getByRole('link').click();
  const opened = await popup;
  await opened.waitForLoadState();
  expect(sent).toEqual(['https://example.invalid/slip']);
  expect(await opened.evaluate(() => [opener, document.referrer])).toEqual([null, '']);
});

test('a failed save keeps the draft open', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('vet');
  await button('Add description').click();
  const field = page.getByRole('textbox', { name: 'Description' });
  await field.fill('a'.repeat(20_001));
  expect(await button('Save').isDisabled()).toBe(true);
  expect((await field.inputValue()).length).toBe(20_001);
  await field.fill('Service date pending');
  home.between = (_, path) => path.endsWith('/changes') ? failure(500) : undefined;
  await button('Save').click();
  await page.getByRole('alert').waitFor();
  expect(await field.inputValue()).toBe('Service date pending');
  home.between = undefined;
  await field.press('Control+Enter');
  await button('Edit description').waitFor();
  expect((await home.paper('vet')).description).toBe('Service date pending');
});
