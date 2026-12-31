import type { Locator } from 'playwright-core';
import { expect, test } from 'vitest';
import { browserTests, failure } from './browser.js';

const open = browserTests();

async function replace(field: Locator, text: string) {
  await field.press('ControlOrMeta+a');
  if (text) await field.page().keyboard.insertText(text);
  else await field.press('Backspace');
}

test.each([[382, 580], [1280, 800]])('edit, search, clear and undo a description at %i wide', async (width, height) => {
  const home = await open({ width, height });
  const { page, button } = home;
  const before = await home.paper('warranty');
  await home.open('warranty');
  await button('Add description').click();
  const field = page.getByRole('textbox', { name: 'Description' });
  expect(await field.evaluate(el => el === document.activeElement)).toBe(true);
  await page.keyboard.insertText('**Sapphire**');
  await field.press('Enter');
  await page.keyboard.type('Box / shelf 3');
  const text = '**Sapphire**\nBox / shelf 3';
  expect(await field.innerText()).toBe(text);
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
  const edit = button('Edit description');
  await edit.and(page.locator(':focus')).waitFor();
  expect(await edit.evaluate(el => el === document.activeElement)).toBe(true);
  const note = page.locator('.markdown');
  expect(await note.innerText()).toBe('Sapphire\nBox / shelf 3');
  expect(await note.locator('strong').innerText()).toBe('Sapphire');
  expect(await home.paper('warranty')).toMatchObject({ description: text, summary: before.summary, fields: before.fields });
  expect((await home.catalog()).papers.find(p => p.id === 'warranty')).not.toHaveProperty('description');
  await button('Edit description').click();
  await replace(field, 'A second edit');
  await button('Save').click({ trial: true });
  await button('Cancel').click();
  await button('Dismiss').click();
  await button('Back').click();
  await page.locator('.paper').waitFor({ state: 'detached' });
  const search = page.getByRole('searchbox');
  await search.fill('sapphire');
  await search.press('Enter');
  await page.locator('.results [data-id="warranty"]').getByText('Description', { exact: true }).waitFor();
  await home.open('warranty');
  await button('Edit description').click();
  expect(await field.innerText()).toBe(text);
  await replace(field, 'Discard this');
  await field.press('Escape');
  await button('Discard').click();
  await edit.and(page.locator(':focus')).waitFor();
  expect(await edit.evaluate(el => el === document.activeElement)).toBe(true);
  await button('Edit description').click();
  expect(await field.innerText()).toBe(text);
  await replace(field, '');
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
  await replace(field, [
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
  await replace(field, 'Service date pending');
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  home.between = async (_, path) => {
    if (path.endsWith('/changes')) {
      await pending;
      return failure(500);
    }
  };
  await field.press('Meta+Enter');
  await page.locator('.description [aria-readonly=true]').waitFor();
  await field.press('Escape');
  await page.keyboard.type('x');
  expect(await field.innerText()).toBe('Service date pending');
  expect(await button('Cancel').isDisabled()).toBe(true);
  finish();
  await page.getByRole('alert').waitFor();
  expect(await field.innerText()).toBe('Service date pending');
  home.between = undefined;
  await field.press('Control+Enter');
  await button('Edit description').waitFor();
  expect((await home.paper('vet')).description).toBe('Service date pending');
});

test('Markdown colours, prose input, list continuation and undo', async () => {
  const { page, open: show, button } = await open();
  const loaded = () => page.evaluate(() => performance.getEntriesByType('resource').some(entry => entry.name.includes('/description-editor-')));
  expect(await loaded()).toBe(false);
  await show('warranty');
  await expect.poll(loaded).toBe(true);
  expect(await button('Add description').evaluate(async (element: HTMLElement) => {
    element.click();
    await Promise.resolve();
    return document.activeElement?.getAttribute('aria-label');
  })).toBe('Description');
  const field = page.getByRole('textbox', { name: 'Description' });
  expect(await field.getAttribute('autocapitalize')).toBe('sentences');
  expect(await field.getAttribute('autocorrect')).toBe('on');
  expect(await field.getAttribute('spellcheck')).toBe('true');
  const text = '# Heading\n**Bold** and *italic* [link](https://example.invalid) `code`\n> Quote\n\n- One';
  await page.keyboard.insertText(text);
  await field.locator('.cm-line span').filter({ hasText: 'Heading' }).first().waitFor();
  const styles = await field.evaluate(el => {
    const plain = getComputedStyle(el);
    return {
      font: plain.fontFamily,
      coloured: [...el.querySelectorAll('span')].filter(span => getComputedStyle(span).color !== plain.color)
        .map(span => span.textContent).join(''),
    };
  });
  expect(styles.font).toContain('monospace');
  for (const word of ['Heading', 'Bold', 'italic', 'link', 'code', 'Quote', 'One']) expect(styles.coloured).toContain(word);
  await field.press('Enter');
  expect(await field.locator('.cm-activeLine').innerText()).toBe('- ');
  expect(await page.locator('.cm-lineNumbers .cm-activeLineGutter').innerText()).toBe('6');
  await field.press('ControlOrMeta+z');
  expect(await field.locator('.cm-line').allTextContents()).toEqual(text.split('\n'));
});

test('an early tap can start editing before the idle download finishes', async () => {
  const { page, open: show, button } = await open();
  let resume!: () => void;
  const ready = new Promise<void>(resolve => { resume = resolve; });
  await page.route('**/description-editor-*.js', async route => {
    await ready;
    await route.continue();
  });
  await show('warranty');
  await button('Add description').tap();
  await page.locator('.description [role=status]').waitFor();
  resume();
  await page.getByRole('textbox', { name: 'Description' }).waitFor();
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Description');
});

test.each([[382, 580, 245], [669, 867, 524]])('a long description wraps and stays above the keyboard at %i wide', async (width, height, visible) => {
  const home = await open({ width, height });
  const { page, button } = home;
  await home.open('vet');
  await button('Add description').tap();
  const field = page.getByRole('textbox', { name: 'Description' });
  await field.waitFor();
  await page.keyboard.insertText('One\nTwo\nThree\nFour\nFive\nSix');
  await page.evaluate(height => {
    Object.defineProperty(visualViewport, 'height', { value: height, configurable: true });
    visualViewport!.dispatchEvent(new Event('resize'));
  }, visible);
  const scroller = page.locator('.description .cm-scroller');
  await expect.poll(() => scroller.evaluate(el =>
    getSelection()!.getRangeAt(0).getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom)).toBe(true);
  const text = 'a'.repeat(20_000);
  await replace(field, `${text}x`);
  await page.getByRole('alert').getByText(/Over/).waitFor();
  expect(await button('Save').isDisabled()).toBe(true);
  await field.press('Backspace');
  await expect.poll(() => scroller.evaluate(el => {
    const box = el.getBoundingClientRect();
    const cursor = getSelection()!.getRangeAt(0).getBoundingClientRect();
    return { scrolled: el.scrollTop > 0, horizontal: el.scrollWidth - el.clientWidth,
      above: Math.max(0, box.top - cursor.top), below: Math.max(0, cursor.bottom - box.bottom) };
  })).toEqual({ scrolled: true, horizontal: 0, above: 0, below: 0 });
  await expect.poll(async () => {
    const rect = await page.locator('.description').boundingBox();
    return [rect!.y >= 15, rect!.y + rect!.height <= visible - 15];
  }).toEqual([true, true]);
  await button('Save').tap();
  await button('Edit description').waitFor();
  expect((await home.paper('vet')).description).toBe(text);
});
