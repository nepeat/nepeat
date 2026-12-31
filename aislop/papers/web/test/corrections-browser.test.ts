import { expect, test } from 'vitest';
import { answered, browserTests, failure, question, type Home } from './browser.js';

const open = browserTests();

async function write({ page, button }: Home, text: string) {
  await button('Other').click();
  await page.locator('.writing input').last().fill(text);
}
/** Waits until a tap counts, which it does not right after the question has come. */
async function asks({ page }: Home, text: string) {
  await question(page).filter({ hasText: text }).waitFor();
  await page.waitForTimeout(400);
}
const written = (home: Home) => home.page.locator('.writing input').last().inputValue();

test('Other selects the old answer for replacement', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page, button } = home;
  await home.open('warranty');
  await page.locator('.facts .value').first().click();
  await button('Other').click();
  const sender = page.getByRole('textbox', { name: 'Sender' });
  await expect.poll(() => sender.evaluate(node => node === document.activeElement)).toBe(true);
  await page.keyboard.type('Acme');
  expect(await sender.inputValue()).toBe('Acme');
});

test('Enter uses the correction as soon as Other opens, before the next frame', async () => {
  const home = await open();
  await home.visit('Unsure');
  await asks(home, 'Dental');
  await home.button('Other').evaluate((other: HTMLElement) => {
    const observer = new MutationObserver(() => {
      const input = document.querySelector<HTMLInputElement>('.writing input');
      if (!input) return;
      observer.disconnect();
      input.value = 'Animal Clinic';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.blur();
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    observer.observe(document.body, { childList: true, subtree: true });
    other.click();
  });
  await question(home.page).filter({ hasText: 'Glasses' }).waitFor();
  expect((await home.paper('vet')).sender).toBe('Animal Clinic');
});

test.each(['primary', 'Enter', 'Cancel'])('Unsure handles Other with %s', async action => {
  const home = await open();
  const { page, button } = home;
  await home.visit('Unsure');
  await asks(home, 'Dental');
  await button('Skip').tap();
  await asks(home, 'Glasses');
  await write(home, 'Prescription');
  if (action === 'Cancel') {
    await button('Cancel').tap();
    expect(await button('Yes').isVisible()).toBe(true);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    expect(answered(home)).toHaveLength(1);
    await button('Other').tap();
    expect(await written(home)).toBe('Letter');
    expect(answered(home)).toHaveLength(1);
    return;
  }
  if (action === 'Enter') {
    await page.locator('.writing input').blur();
    await page.keyboard.press('Enter');
  } else await page.locator('.decide .main').tap();
  await question(page).filter({ hasNotText: 'Glasses' }).waitFor();
  expect((await home.paper('glasses')).kind).toBe('Prescription');
  expect(answered(home)).toHaveLength(2);
});

test('a date correction in Unsure uses the same primary action as text', async () => {
  const home = await open();
  const { page, button } = home;
  await home.visit('Unsure');
  for (const title of ['Dental', 'Glasses']) {
    await asks(home, title);
    await button('Skip').tap();
  }
  await asks(home, 'Windshield');
  await button('Other').click();
  await page.getByLabel('Year', { exact: true }).fill('2025');
  await page.locator('.decide .main').click();
  await expect.poll(async () => (await home.paper('glass')).date).toBe('2025-07-15');
});

test('a month can be confirmed in Unsure and changed to just a year or a whole day', async () => {
  const home = await open({ width: 466, height: 678 });
  const { page, button } = home;
  await home.visit('Unsure');
  for (const title of ['Dental', 'Glasses']) {
    await asks(home, title);
    await button('Skip').tap();
  }
  await asks(home, 'Windshield');
  await button('July 2026').tap();
  await expect.poll(async () => (await home.paper('glass')).date).toBe('2026-07');
  await home.visit('Timeline');
  await home.open('glass');
  for (const date of ['2024', '2024-02-29', '2024-02']) {
    await page.locator('.facts > div').filter({ hasText: /^Date/ }).locator('.value').click();
    await button('Other').tap();
    await page.getByLabel('Year', { exact: true }).fill('2024');
    const month = page.getByRole('combobox', { name: 'Month' });
    const day = page.getByRole('combobox', { name: 'Day' });
    await month.selectOption(date.slice(5, 7));
    if (date === '2024') expect(await day.isDisabled()).toBe(true);
    else await day.selectOption(date.slice(8));
    await button('Save').tap();
    await expect.poll(async () => (await home.paper('glass')).date).toBe(date);
    await button('Dismiss').click();
  }
});

test.each(['Unsure', 'paper', 'timeline'])('an amount in %s can change sign without leaving the number pad', async where => {
  const home = await open({ between: async (_, path, next) => {
    if (path !== '/catalog') return;
    const catalog = await (await next()).json();
    catalog.queue = [{ id: 'vet', key: 'amount' }];
    catalog.papers.find((p: { id: string }) => p.id === 'vet').unsure = ['amount'];
    return Response.json(catalog);
  } });
  const { page, button } = home;
  if (where === 'Unsure') {
    await home.visit('Unsure');
    await asks(home, 'Dental');
  } else if (where === 'paper') {
    await home.open('vet');
    await page.locator('.bill .line').filter({ hasText: 'Total' }).click();
  } else await page.locator('[data-id="vet"] .guess').click();
  await write(home, '1,234.50');
  const amount = page.getByRole('textbox', { name: 'Amount' });
  expect(await amount.getAttribute('inputmode')).toBe('decimal');
  if (where === 'Unsure') {
    await page.setViewportSize({ width: 594, height: 368 });
    expect((await amount.boundingBox())!.width).toBeGreaterThan(90);
  }
  await amount.evaluate((node: HTMLInputElement) => node.setSelectionRange(2, 5));
  await page.setViewportSize({ width: 382, height: 310 });
  for (const negative of [true, false, true]) {
    await button('Change sign').tap();
    expect(await amount.evaluate((node: HTMLInputElement) => [node === document.activeElement, node.value, node.selectionStart, node.selectionEnd]))
      .toEqual(negative ? [true, '-1,234.50', 3, 6] : [true, '1,234.50', 2, 5]);
  }
  await button('Save').click();
  await expect.poll(async () => (await home.paper('vet')).amount).toBe('USD-1234.50');
});

test('without a connection, Unsure keeps what was typed', async () => {
  const home = await open();
  const { page, button } = home;
  await home.visit('Unsure');
  await asks(home, 'Dental');
  await button('Yes').click();
  await asks(home, 'Glasses');
  await write(home, 'Lens slip');
  home.between = () => 'lost';
  await button('Save').click();
  await page.getByRole('alert').getByText('No connection').waitFor();
  expect(await written(home)).toBe('Lens slip');
  home.between = undefined;
  await button('Save').click();
  await question(page).filter({ hasNotText: 'Glasses' }).waitFor();
  expect((await home.paper('glasses')).kind).toBe('Lens slip');
});

test('a refused save keeps the editor in the timeline, a good one closes it', async () => {
  const home = await open();
  const { page, button } = home;
  const entry = page.locator('.entry:has(.guess)').first();
  const id = (await entry.getAttribute('data-id'))!;
  await entry.locator('.guess').click();
  await write(home, 'Typed by a person');
  home.between = method => method === 'POST' ? failure(500) : undefined;
  await button('Save').click();
  await page.getByRole('alert').waitFor();
  expect(await written(home)).toBe('Typed by a person');
  home.between = undefined;
  await button('Save').click();
  await page.locator('.fix').waitFor({ state: 'detached' });
  expect(JSON.stringify(await home.paper(id))).toContain('Typed by a person');
});

test('a change to something else on the paper in another tab does not cost what was typed', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('warranty');
  await page.locator('.facts .value').first().click();
  await write(home, 'Meridew Home');
  await home.elsewhere('warranty', { key: 'title', value: 'New title' });
  await button('Save').click();
  await page.getByRole('alert').getByText('This paper has changed').waitFor();
  await page.locator('.paper h1').filter({ hasText: 'New title' }).waitFor();
  expect(await written(home)).toBe('Meridew Home');
  await button('Save').click();
  await page.locator('.writing').waitFor({ state: 'detached' });
  expect(await home.paper('warranty')).toMatchObject({ title: 'New title', sender: 'Meridew Home' });
});

test('after a lost answer, Undo does not take back the decision before it', async () => {
  const home = await open();
  const { page, button } = home;
  await home.visit('Unsure');
  await asks(home, 'Dental');
  await button('Yes').click();
  await asks(home, 'Glasses');
  home.between = async (method, path, next) => {
    if (!path.endsWith('/changes')) return;
    await next();
    return 'lost';
  };
  await button('Yes').click();
  await question(page).filter({ hasNotText: 'Glasses' }).waitFor();
  expect(await button('Undo').count()).toBe(0);
  expect((await home.paper('vet')).fields.sender?.corrected).toBe(true);
  expect(answered(home)).toHaveLength(2);
});

test('a saved decision stays undoable when the list cannot be loaded after it', async () => {
  const home = await open();
  const { page, button } = home;
  await home.visit('Unsure');
  await asks(home, 'Dental');
  home.between = (_, path) => path === '/catalog' ? failure(502) : undefined;
  await button('Yes').click();
  await button('Try again').waitFor();
  expect(await button('Yes').isDisabled()).toBe(true);
  home.between = undefined;
  await button('Try again').click();
  await question(page).filter({ hasText: 'Glasses' }).waitFor();
  await button('Undo').click();
  await question(page).filter({ hasText: 'Dental' }).waitFor();
  expect(answered(home)).toHaveLength(1);
});

test('Undo in Unsure is only for decisions made there', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('warranty');
  await page.locator('.paper h1 button').click();
  await write(home, 'Renamed');
  await button('Save').click();
  await page.locator('.paper h1').filter({ hasText: 'Renamed' }).waitFor();
  await home.visit('Unsure');
  await question(page).waitFor();
  expect(await button('Undo').count()).toBe(0);
  await home.visit('Timeline');
  await button('Undo').click();
  await button('Undo').waitFor({ state: 'detached' });
  expect((await home.paper('warranty')).title).toBe('Washing machine, 5-year warranty');
});

test('a value that the paper does not have can be skipped', async () => {
  let skipped = false;
  const home = await open({
    between: async (_, path, next) => {
      if (path.endsWith('/changes')) skipped = true;
      if (path !== '/catalog') return;
      const catalog = await (await next()).json();
      if (!skipped) catalog.queue.unshift({ id: 'warranty', key: 'due' });
      return Response.json(catalog);
    },
  });
  const { page, button } = home;
  await home.visit('Unsure');
  await asks(home, 'warranty');
  await button('Skip').click();
  await question(page).filter({ hasText: 'Dental' }).waitFor();
});

test('a double tap or a second Enter does not answer the next question', async () => {
  for (const width of [382, 1280]) {
    const home = await open({ width, height: 800 });
    const { page, button } = home;
    await home.visit('Unsure');
    await asks(home, 'Dental');
    const again = () => width === 1280 ? page.keyboard.press('Enter') : page.locator('.decide .main').click();
    if (width === 1280) await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    // In the page itself, because a slow computer takes longer than a double tap to get there.
    const second = page.evaluate(isKey => new Promise<void>(resolve => {
      const act = () => {
        if (isKey) document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        else document.querySelector<HTMLElement>('.decide .main')!.click();
        resolve();
      };
      const watch = new MutationObserver(() => {
        if (!document.querySelector('.asking h2')?.textContent?.includes('Glasses')) return;
        watch.disconnect();
        setTimeout(act, 100);
      });
      watch.observe(document.body, { subtree: true, childList: true, characterData: true });
    }), width === 1280);
    await again();
    await second;
    await page.waitForTimeout(400);
    expect(answered(home)).toHaveLength(1);
    expect(await question(page).innerText()).toContain('Glasses');
    await button('Skip').click();
    await question(page).filter({ hasNotText: 'Glasses' }).waitFor();
    expect(answered(home)).toHaveLength(2);
  }
});

test('the Enter that ends a Japanese conversion does not save or search', async () => {
  const home = await open();
  const { page } = home;
  const convert = (node: HTMLElement) => {
    node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
    node.dispatchEvent(Object.defineProperty(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }), 'keyCode', { value: 229 }));
  };
  await home.visit('Unsure');
  await asks(home, 'Dental');
  await write(home, '東京');
  await page.locator('.writing input').last().evaluate(convert);
  await page.waitForTimeout(200);
  expect(answered(home)).toHaveLength(0);
  await page.locator('.writing input').last().fill('東京電力');
  await page.locator('.writing input').last().press('Enter');
  await expect.poll(async () => (await home.paper('vet')).sender).toBe('東京電力');
});

test('coming back to the page shows what another tab changed', async () => {
  const { page, elsewhere } = await open();
  await elsewhere('vet', { key: 'title', value: 'Changed elsewhere' });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.locator('[data-id="vet"] h3').first().filter({ hasText: 'Changed elsewhere' }).waitFor();
});
