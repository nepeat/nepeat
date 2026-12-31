import { expect, test } from 'vitest';
import { browserTests, failure, question } from './browser.js';

const open = browserTests();

test.each(['reload', 'forward'])('the viewer does not leave an extra Back step after %s', async way => {
  const home = await open();
  const { page, button } = home;
  await home.open('vet');
  await button('Page 1').click();
  await page.locator('.viewer').waitFor();
  if (way === 'reload') await page.reload();
  else {
    await page.goBack();
    await page.locator('.viewer').waitFor({ state: 'detached' });
    await page.goForward();
  }
  await button('Back').click();
  await page.locator('.paper').waitFor({ state: 'detached' });
  await page.locator('.today').waitFor();
});

test('Back from a linked paper reaches the original list', async () => {
  const home = await open();
  const { page, button } = home;
  await home.visit('Library');
  await home.open('w-manual');
  await page.locator('.paper .row').filter({ hasText: 'Washing machine' }).first().click();
  await page.locator('dialog .row').filter({ hasText: 'warranty' }).click();
  await page.locator('.paper h1').filter({ hasText: 'warranty' }).waitFor();
  await button('Back').click();
  await page.locator('.paper').waitFor({ state: 'detached' });
  expect(page.url()).toContain('/library');
});

test('Back closes the viewer first and then the paper', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('vet');
  await button('Page 1').click();
  await page.locator('.viewer').waitFor();
  await page.goBack();
  await page.locator('.viewer').waitFor({ state: 'detached' });
  expect(await page.locator('.paper').isVisible()).toBe(true);
  await page.goBack();
  await page.locator('.paper').waitFor({ state: 'detached' });
});

test('Back dismisses Settings without changing the list behind it', async () => {
  const { page, visit, button } = await open({ width: 1280, height: 800 });
  await visit('Library');
  await page.locator('.library').waitFor();
  const list = page.url();
  await button('Settings').click();
  await page.locator('.settings').waitFor();
  await page.goBack();
  expect(page.url()).toBe(list);
  await page.locator('.settings').waitFor({ state: 'detached' });
});

test('closing a search result does not put the paper behind the list in history', async () => {
  const home = await open();
  const { page, button } = home;
  const root = page.url();
  await page.getByRole('searchbox').fill('Hotel Lindenhof');
  await page.locator('.results [data-id="hotel"]').waitFor();
  await home.open('hotel');
  await button('Back').click();
  await page.locator('.paper').waitFor({ state: 'detached' });
  expect(page.url()).toContain('q=Hotel+Lindenhof');
  await page.goBack();
  expect(page.url()).toBe(root);
});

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
  expect(page.url()).toBe(`${address}library#view=shelves`);
});

test('each screen opens from its own address, including after a reload', async () => {
  const { page, button } = await open();
  const root = page.url();
  for (const [path, screen] of [['library#view=shelves', '.library'], ['unsure', '.asking'], ['papers/vet', '.paper h1']] as const) {
    await page.goto(root + path);
    await page.locator(screen).waitFor();
    await page.reload();
    await page.locator(screen).waitFor();
    expect(page.url()).toBe(root + path);
  }
  await button('Back').click();
  await page.locator('.paper').waitFor({ state: 'detached' });
  expect(page.url()).toBe(root);
  await page.locator('.today').waitFor();
});

test('a search gives the manual a page number and keeps the words where no server sees them', async () => {
  const { page } = await open();
  const sent: string[] = [];
  page.on('request', request => sent.push(request.url()));
  const root = page.url();
  await page.getByRole('searchbox').fill('washing machine filter');
  await page.locator('.results [data-id="w-manual"] .over').click();
  await page.locator('.turn b').filter({ hasText: '43 /' }).waitFor();
  expect(page.url()).toBe(`${root}papers/w-manual?page=43`);
  await page.goBack();
  await page.locator('.paper').waitFor({ state: 'detached' });
  expect(page.url()).toBe(`${root}library#view=shelves&q=washing+machine+filter`);
  await page.reload();
  await page.locator('.results [data-id="w-manual"]').waitFor();
  expect(sent.filter(url => url.includes('washing'))).toEqual([]);
  await page.goto(`${root}papers/w-manual?page=118`);
  await page.locator('.turn b').filter({ hasText: '118 /' }).waitFor();
});

test('an old address or a 404 after the catalog loaded offers the timeline, a temporary failure offers retry', async () => {
  const home = await open();
  const { page, button } = home;
  const root = page.url();
  home.between = (_, path) => path === '/papers/vet' ? failure(404) : undefined;
  for (const id of ['removed', 'vet']) {
    await page.goto(`${root}papers/${id}`);
    const notice = page.getByRole('alert').filter({ hasText: 'Paper unavailable' });
    await notice.getByText('Timeline').click();
    await notice.waitFor({ state: 'detached' });
    expect(page.url()).toBe(root);
  }
  home.between = undefined;
  await home.open('vet');
  home.between = (_, path) => path === '/papers/vet' ? failure(503) : undefined;
  await page.reload();
  await button('Try again').waitFor();
  home.between = undefined;
  await button('Try again').click();
  await page.locator('.paper h1').waitFor();
  expect(page.url()).toBe(`${root}papers/vet`);
});

test.each(['delete', 'split', 'join'])('a bookmark after a %s does not ask for the retired paper', async action => {
  const home = await open();
  const { page, log } = home;
  const revision = async (id: string) => ({ id, revision: (await home.paper(id)).revision });
  const paper = await revision('vet');
  const change = action === 'join' ? {
    action, papers: [paper, await revision('groceries')],
    order: ['vet', 'groceries'].flatMap(id => [1, 2].map(page => ({ id, page }))),
  } : action === 'split' ? { action, paper, starts: [2], keep: 1 } : { action, paper };
  expect(await page.evaluate(async body => (await fetch('/api/v1/arrange', { method: 'POST', body })).ok, JSON.stringify(change))).toBe(true);
  await page.goto(`${page.url()}papers/vet`);
  await page.getByRole('alert').filter({ hasText: 'Paper unavailable' }).waitFor();
  expect(log).not.toContain('GET /papers/vet');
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
  await page.getByRole('alert').filter({ hasText: 'Paper unavailable' }).waitFor();
  await button('Undo').click();
  await page.locator('.paper h1').filter({ hasText: 'Dental cleaning' }).waitFor();
});
