import { expect, test } from 'vitest';
import { answered, browserTests, failure, question, type Home } from './browser.js';

const open = browserTests();

async function write({ page, button }: Home, text: string) {
  await button('Other').click();
  await page.locator('.writing input').last().fill(text);
}
const written = (home: Home) => home.page.locator('.writing input').last().inputValue();

test('without a connection, Unsure keeps what was typed', async () => {
  const home = await open();
  const { page, button } = home;
  await home.visit('Unsure');
  await question(page).filter({ hasText: 'Dental' }).waitFor();
  await page.waitForTimeout(400);
  await button('Yes').click();
  await question(page).filter({ hasText: 'Glasses' }).waitFor();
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
  await question(page).filter({ hasText: 'Dental' }).waitFor();
  await page.waitForTimeout(400);
  await button('Yes').click();
  await question(page).filter({ hasText: 'Glasses' }).waitFor();
  await page.waitForTimeout(400);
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
  await question(page).filter({ hasText: 'Dental' }).waitFor();
  await page.waitForTimeout(400);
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
  await question(page).filter({ hasText: 'warranty' }).waitFor();
  await page.waitForTimeout(400);
  await button('Skip').click();
  await question(page).filter({ hasText: 'Dental' }).waitFor();
});

test('coming back to the page shows what another tab changed', async () => {
  const { page, elsewhere } = await open();
  await elsewhere('warranty', { key: 'title', value: 'Changed elsewhere' });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.locator('[data-id="warranty"] h3').first().filter({ hasText: 'Changed elsewhere' }).waitFor();
});
