import { expect, test } from 'vitest';
import { browserTests } from './browser.js';

const open = browserTests();

test.each([[382, 580], [466, 678], [678, 466], [669, 867], [1280, 800]])('bill details precede the pages and actions at %i', async (width, height) => {
  const home = await open({ width, height });
  const { page, button } = home;
  await home.open('vet');
  const paper = page.locator('.paper');
  const facts = paper.locator('.facts');
  const preview = paper.locator('.leaves');
  const info = paper.locator('.bill-details');
  const due = (await info.getByText('Due Jan 16, 2027').boundingBox())!;
  const bounds = (await paper.boundingBox())!;
  expect(due.y + due.height).toBeLessThan(bounds.y + bounds.height);
  expect(await info.innerText()).toContain((await home.paper('vet')).sender);
  expect(await info.innerText()).toContain('Dec 17, 2026');
  expect((await info.boundingBox())!.y).toBeLessThan((await preview.boundingBox())!.y);
  for (const action of ['Upload digital', 'Send to inventory']) {
    expect((await button(action).boundingBox())!.y).toBeGreaterThan((await facts.boundingBox())!.y);
  }
});

test.each([[382, 580], [798, 548]])('the wordmark leaves but search, years and Library controls stay at %i', async (width, height) => {
  const { page, visit } = await open({ width, height });
  for (const view of ['Timeline', 'Library']) {
    await visit(view);
    if (view === 'Library') await page.locator('.shelves').waitFor();
    await page.evaluate(() => scrollTo(0, 600));
    const mark = (await page.locator('.desk > .wordmark').boundingBox())!;
    expect(mark.y + mark.height).toBeLessThanOrEqual(1);
    expect((await page.getByRole('searchbox').boundingBox())!.y).toBeGreaterThanOrEqual(0);
    const controls = (await page.locator(view === 'Library' ? '.head .filters-button' : '.head .strip').boundingBox())!;
    expect(controls.y).toBeGreaterThanOrEqual(0);
    expect(controls.y + controls.height).toBeLessThan(140);
  }
});

test('More opens Deleted without a trip through Library', async () => {
  const { page, visit } = await open();
  await visit('More');
  const deleted = page.locator('.more-pages').getByRole('button', { name: 'Deleted' });
  expect(await deleted.count()).toBe(1);
  await deleted.click();
  await page.getByRole('dialog').getByText('No deleted papers').waitFor();
});

test('opening a sender brings Other above the bar', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('vet');
  await page.locator('.facts .value').first().tap();
  const other = (await button('Other').boundingBox())!;
  expect(other.y + other.height).toBeLessThan((await page.locator('.tabs').boundingBox())!.y);
});

test('the last empty continuation of a list is not saved', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('warranty');
  await button('Add description').click();
  const field = page.getByRole('textbox', { name: 'Description' });
  await field.waitFor();
  await page.keyboard.insertText('- paid by card');
  await field.press('Enter');
  await button('Save').click();
  await button('Edit description').waitFor();
  expect((await home.paper('warranty')).description).toBe('- paid by card');
});

test('the check and heading stay together on a wide screen', async () => {
  const { page, visit } = await open({ width: 1280, height: 800, between: async (_, path, next) => {
    if (path === '/catalog') return Response.json({ ...await (await next()).json(), queue: [] });
  } });
  await visit('Unsure');
  const title = (await page.getByText('That’s all').boundingBox())!;
  const check = (await page.locator('.check-done > .icon').boundingBox())!;
  expect(title.y - check.y - check.height).toBeLessThanOrEqual(24);
});

test('phone controls have at least a 44 pixel hit area', async () => {
  const home = await open();
  const { page, visit, button } = home;
  const hit = async (selector: string) => {
    const box = (await page.locator(selector).first().boundingBox())!;
    expect.soft(Math.min(box.width, box.height), selector).toBeGreaterThanOrEqual(44);
  };
  await hit('.guess');
  await visit('Unsure');
  await hit('.check-page button:has-text("pages")');
  await visit('Timeline');
  await home.open('vet');
  await button('Paper actions').click();
  await button('Join').click();
  await page.locator('.match .row').first().click();
  await hit('.join-pair button');
  await button('Close').click();
  await page.locator('.facts .value').first().click();
  await button('Yes').click();
  await hit('.undo button');
});
