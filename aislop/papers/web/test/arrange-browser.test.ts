import { expect, test } from 'vitest';
import type { Paper } from '../src/shared/types.js';
import { browserTests, failure, type Home } from './browser.js';

const open = browserTests();
/** While a dialog is open, the notice also stands behind it. */
const alert = ({ page }: Home) => page.getByRole('alert').first();

async function start(home: Home, id: string, action: 'Split' | 'Join') {
  await home.open(id);
  await home.button('Paper actions').click();
  await home.page.locator('.arrange').getByRole('button', { name: action }).click();
}
const submit = ({ page }: Home) => page.locator('.arrange footer .main').click();

test('Back after splitting a paper skips the retired source', async () => {
  const home = await open();
  const { page, button } = home;
  await start(home, 'vet', 'Split');
  await button('Start a paper at page 2').click();
  await submit(home);
  await page.locator('.paper .parts').waitFor();
  await button('Back').click();
  await page.locator('.paper').waitFor({ state: 'detached' });
  await page.locator('.today').waitFor();
  expect(await page.getByText('Paper unavailable').count()).toBe(0);
});
const titled = async (home: Home, title: string) => (await home.catalog()).papers.filter(paper => paper.title === title);

/** The request arrives, and its answer does not. */
const lose = (home: Home) => {
  home.between = async (method, path, next) => {
    if (method !== 'POST' || path !== '/arrange') return;
    await next();
    return 'lost';
  };
};

test('a late tag replaces the provisional title without reopening the split paper', async () => {
  const home = await open();
  const { page, button } = home;
  await start(home, 'vet', 'Split');
  await button('Start a paper at page 2').click();
  await submit(home);
  await page.getByText('Split into 2 papers').waitFor();
  await page.locator('.paper .parts').waitFor();
  const id = new URL(page.url()).pathname.split('/').pop()!;
  await page.waitForTimeout(500);
  await home.elsewhere(id, { key: 'title', value: 'Settled title' });
  await page.locator('.paper h1').filter({ hasText: 'Settled title' }).waitFor();
  expect(await button('Undo').isVisible()).toBe(true);
});

test('after a lost answer to a split, Undo does not take back the decision before it', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('warranty');
  await page.locator('.paper h1 button').click();
  await button('Other').click();
  await page.locator('.writing input').last().fill('Renamed');
  await button('Save').click();
  await button('Undo').waitFor();
  await button('Back').click();
  await start(home, 'vet', 'Split');
  await button('Start a paper at page 2').click();
  lose(home);
  await submit(home);
  await alert(home).getByText('No connection').waitFor();
  await page.locator('.arrange').waitFor({ state: 'detached' });
  expect(await button('Undo').count()).toBe(0);
  expect((await home.paper('warranty')).title).toBe('Renamed');
  const catalog = await home.catalog();
  expect(catalog.papers.some(paper => paper.id === 'vet')).toBe(false);
  expect(home.log.filter(line => line === 'POST /arrange')).toHaveLength(1);
  await page.locator('.paper').waitFor({ state: 'detached' });
});

test('a split that did not arrive keeps the marks for another try', async () => {
  const home = await open();
  const { page, button } = home;
  await start(home, 'vet', 'Split');
  await button('Start a paper at page 2').click();
  home.between = (method, path) => method === 'POST' && path === '/arrange' ? 'lost' : undefined;
  await submit(home);
  await alert(home).getByText('No connection').waitFor();
  expect(await button('Start a paper at page 2').getAttribute('aria-pressed')).toBe('true');
  home.between = undefined;
  await submit(home);
  await page.getByText('Split into 2 papers').waitFor();
});

test('a change in another tab does not end a split or get lost in it', async () => {
  const home = await open();
  const { page, button } = home;
  await start(home, 'vet', 'Split');
  await button('Start a paper at page 2').click();
  await home.elsewhere('vet', { key: 'title', value: 'Named elsewhere' });
  await submit(home);
  await alert(home).getByText('This paper has changed').waitFor();
  expect(await button('Start a paper at page 2').getAttribute('aria-pressed')).toBe('true');
  await submit(home);
  await page.getByText('Split into 2 papers').waitFor();
  expect(await titled(home, 'Named elsewhere')).toHaveLength(1);
});

test('a change to the other paper in another tab does not end a join, and the order of pages stays', async () => {
  const home = await open();
  const { page, button } = home;
  await start(home, 'vet', 'Join');
  await page.locator('.match .row').filter({ hasText: 'Groceries' }).first().click();
  await button('Move A · Page 2 down').click();
  await home.elsewhere('groceries', { key: 'sender', value: 'Sender from elsewhere' });
  await submit(home);
  await alert(home).getByText('This paper has changed').waitFor();
  expect(await page.locator('.order .row-main').allInnerTexts()).toEqual(['A · Page 1', 'B · Page 1', 'A · Page 2', 'B · Page 2']);
  await submit(home);
  await page.getByText('Papers joined').waitFor();
  const { papers } = await home.catalog();
  const joined = papers.find(paper => paper.id.startsWith('join-'))!;
  expect(joined.pages).toBe(4);
  expect(JSON.stringify(await home.paper(joined.id))).toContain('Sender from elsewhere');
});

test('only the photos in a mixed join get comparison and individual downloads', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page, button } = home;
  await start(home, 'vet', 'Join');
  await page.locator('.match .row').filter({ hasText: 'Groceries' }).first().click();
  await button('Move A · Page 2 down').click();
  await submit(home);
  await page.getByText('Papers joined').waitFor();
  const joined = (await home.catalog()).papers.find(paper => paper.id.startsWith('join-'))!;
  await button('Page 1').click();
  const viewer = page.getByRole('dialog');
  expect(await viewer.getByRole('group', { name: 'Page view' }).getByRole('button').allInnerTexts()).toEqual(['Page', 'Text']);
  await button('Next').click();
  await button('Original').click();
  const path = `/api/v1/papers/${joined.id}/pages/2`;
  expect(await viewer.locator('[aria-current=page] img').getAttribute('src')).toBe(`${path}?size=full&original=true`);
  expect(await viewer.getByRole('link').getAttribute('href')).toBe(`${path}/original`);
  await button('Next').click();
  expect(await viewer.locator('[aria-current=page] img').getAttribute('src')).toBe(`/api/v1/papers/${joined.id}/pages/3?size=full`);
  expect(await button('Original').count()).toBe(0);
  expect(await viewer.getByRole('link').count()).toBe(0);
});

test('long titles leave the buttons of a join within the dialog', async () => {
  const home = await open();
  const { page, button } = home;
  const long = 'Rindfleischetikettierungsüberwachungsaufgabenübertragungsgesetz, Festsetzung der Vorauszahlungen';
  await home.elsewhere('vet', { key: 'title', value: long });
  await home.elsewhere('groceries', { key: 'title', value: `Groceries ${long}` });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.locator('[data-id="vet"] h3').first().filter({ hasText: long }).waitFor();
  await start(home, 'vet', 'Join');
  await page.locator('.match .row').filter({ hasText: 'Groceries' }).first().click();
  const change = (await button('Change').boundingBox())!;
  const dialog = (await page.locator('.arrange').boundingBox())!;
  expect(change.x + change.width).toBeLessThanOrEqual(dialog.x + dialog.width - 12);
  expect(await page.locator('.arrange').evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
});

test('Undo of a split does not run over a correction made in the meantime', async () => {
  const home = await open();
  const { page, button } = home;
  await start(home, 'vet', 'Split');
  await button('Start a paper at page 2').click();
  await submit(home);
  await button('Undo').waitFor();
  const part = (await home.catalog()).papers.find(paper => paper.id.startsWith('split-') && paper.id.endsWith('-2'))!;
  await home.elsewhere(part.id, { key: 'title', value: 'Second letter' });
  await button('Undo').click();
  await alert(home).getByText('This paper has changed').waitFor();
  expect(await button('Undo').count()).toBe(0);
  expect(await titled(home, 'Second letter')).toHaveLength(1);
  await page.locator('.paper h1').waitFor();
});

test('a dialog about a paper closes when the paper is gone', async () => {
  const home = await open();
  const { page } = home;
  await start(home, 'vet', 'Split');
  const { revision } = await home.paper('vet') as Paper;
  await page.evaluate(body => fetch('/api/v1/arrange', { method: 'POST', body, headers: { 'Content-Type': 'application/json' } }),
    JSON.stringify({ action: 'delete', paper: { id: 'vet', revision } }));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.locator('.arrange').waitFor({ state: 'detached' });
  await page.locator('.paper').waitFor({ state: 'detached' });
  await home.open('groceries');
  expect(await page.locator('.arrange').count()).toBe(0);
});

test.each([
  { purgeEnabled: false, overdue: true, status: 'Deleted Nov 27, 2026' },
  { purgeEnabled: true, overdue: true, status: 'Removal pending' },
  { purgeEnabled: true, overdue: false, status: 'Removal due Jan 27, 2027' },
])('Deleted allows restore until removal: $status', async ({ purgeEnabled, overdue, status }) => {
  const home = await open({ between: async (_, path, next) => {
    if (path === '/catalog') return Response.json({ ...await (await next()).json(), purgeEnabled });
    if (path === '/deleted' && overdue) {
      const [item] = await (await next()).json();
      return Response.json([{ ...item, deleted: '2026-11-27', expires: '2026-12-27' }]);
    }
  } });
  const { page, button } = home;
  await home.open('vet');
  await button('Paper actions').click();
  const warning = purgeEnabled ? 'Papers are permanently deleted after 30 days.' : 'Permanent deletion after 30 days is paused.';
  const dialog = page.getByRole('dialog');
  await dialog.getByText(warning).waitFor();
  await dialog.getByText(/Originals used by other papers and copies sent to Inventory are kept/).waitFor();
  await button('Delete').click();
  await page.getByText('Paper deleted').waitFor();
  await home.visit('Library');
  await button('Deleted').click();
  await dialog.getByText(warning).waitFor();
  await dialog.getByText(status, { exact: false }).waitFor();
  await button('Restore').click();
  await page.getByText('Paper restored').waitFor();
  expect((await home.catalog()).papers.some(paper => paper.id === 'vet')).toBe(true);
});

test('Deleted loads again after a restore that failed', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('vet');
  await button('Paper actions').click();
  await button('Delete').click();
  await page.getByText('Paper deleted').waitFor();
  await home.visit('Library');
  await button('Deleted').click();
  await button('Restore').waitFor();
  lose(home);
  await button('Restore').click();
  await alert(home).getByText('No connection').waitFor();
  await page.getByText('No deleted papers').waitFor();
  expect((await home.catalog()).papers.some(paper => paper.id === 'vet')).toBe(true);
  home.between = () => failure(500);
});
