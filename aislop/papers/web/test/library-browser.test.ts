import { expect, test } from 'vitest';
import type { Card } from '../src/shared/types.js';
import { browserTests, failure, type Home } from './browser.js';

const open = browserTests();
const rows = ({ page }: Home) => page.locator('.slip');
const titles = ({ page }: Home) => page.locator('.slip .name > span').allTextContents();
const total = ({ page }: Home) => page.locator('.total small').textContent();
const choice = ({ page }: Home, name: string) => page.getByRole('checkbox', { name: new RegExp(`^${name}, `) });

test.each([382, 1440])('Clear all removes an unfinished amount as well as the active bounds at %i wide', async width => {
  const { page, visit, button } = await open({ width, height: 800 });
  await visit('Library');
  await button('List').click();
  if (width === 382) await button('Filters').click();
  const from = page.locator('.bounds:not(.days) input').first();
  await from.fill('500');
  await from.blur();
  const to = page.locator('.bounds:not(.days) input').last();
  await to.pressSequentially('12x');
  await page.getByText('Invalid amount').waitFor();
  await page.locator(width === 382 ? '.filter-sheet' : '.filter-chips').getByRole('button', { name: 'Clear all' }).click();
  expect(await to.inputValue()).toBe('');
  expect(await page.getByText('Invalid amount').count()).toBe(0);
});

test('closing Settings keeps a newly covered search out of the address', async () => {
  const home = await open({ width: 1440, height: 900, between: (_, path) => path === '/redaction' ?
    Response.json({ profile: 'local', revision: 1, rules: [{ kind: 'text', text: 'Tansy', label: '', enabled: true }] }) : undefined });
  const { page } = home;
  await page.getByRole('searchbox').fill('Tansy');
  await page.locator('.results').waitFor();
  expect(page.url()).toContain('q=Tansy');
  await home.redact();
  await page.waitForFunction(() => !history.state.dialogs);
  expect(page.url()).not.toContain('Tansy');
});

test.each([['12,50', '$12.50'], ['1,250', '$1,250'], ['1,250.50', '$1,250.50']])('an amount filter distinguishes cents from groups in %s', async (text, chip) => {
  const { page, button, visit } = await open();
  await visit('Library');
  await button('List').click();
  await button('Filters').click();
  await page.locator('.bounds:not(.days) input').first().pressSequentially(text);
  await page.locator('.filter-sheet > .primary').click();
  expect(await page.locator('.filter-chips').innerText()).toContain(`From ${chip}`);
});

test('the count in the filter sheet follows an amount before blur', async () => {
  const home = await open({ width: 669, height: 867 });
  const { page, button, visit } = home;
  await visit('Library');
  await button('List').click();
  await button('Filters').click();
  const apply = page.locator('.filter-sheet > .primary');
  const from = page.locator('.bounds:not(.days) input').first();
  await from.pressSequentially('500');
  const count = await apply.innerText();
  await apply.click();
  expect(count).toBe(await total(home));
  await page.goBack();
  await button('Filters').waitFor();
});

test('the view is chosen on the page, remembered on the device and used for a search', async () => {
  const home = await open();
  const { page, button } = home;
  await home.visit('Library');
  await page.locator('.covers').first().waitFor();
  await button('List').click();
  await rows(home).first().waitFor();
  expect(await page.locator('.covers').count()).toBe(0);
  await home.visit('Timeline');
  await page.getByRole('searchbox').fill('washing machine filter');
  const row = page.locator('.slip[data-id="w-manual"]');
  await row.locator('mark').first().waitFor();
  expect(await row.locator('.why').textContent()).toContain('Page 43');
  await row.getByRole('button', { name: 'Page 118' }).click();
  await page.locator('.turn b').filter({ hasText: '118 /' }).waitFor();
  await page.goBack();
  await button('Shelves').click();
  await page.locator('.hits [data-id="w-manual"] mark').first().waitFor();
});

test('near misses say why in the list too', async () => {
  const home = await open();
  const { page } = home;
  await page.goto(`${page.url()}library#view=list&q=the+letter+about+the+car+from+spring`);
  await page.getByRole('heading', { name: 'Almost' }).waitFor();
  expect(await page.locator('.slip .kind.off').textContent()).toBe('Certificate');
  expect(await page.locator('.slip .when.off').textContent()).toContain('2025');
});

test('on a phone filters are in a sheet, the same for both views, and each goes away by its chip', async () => {
  const home = await open();
  const { page, button } = home;
  await home.visit('Library');
  await button('List').click();
  await button('Filters').click();
  await choice(home, 'Bill').click();
  await choice(home, 'Letter').click();
  const shown = (await page.locator('.filter-sheet > .primary').textContent())!;
  await page.locator('.filter-sheet > .primary').click();
  await page.locator('.filter-sheet').waitFor({ state: 'detached' });
  expect(await total(home)).toBe(shown);
  await button('Filters, 2 set').waitFor();
  const ids = await rows(home).evaluateAll(all => all.map(row => row.dataset.id!).sort());
  await button('Shelves').click();
  await page.locator('.covers').first().waitFor();
  expect(await page.locator('.cover[data-id]').evaluateAll(all => all.map(cover => (cover as HTMLElement).dataset.id!).sort())).toEqual(ids);
  await button('Remove Bill').click();
  await button('Remove Bill').waitFor({ state: 'detached' });
  await button('Filters, 1 set').waitFor();
  await button('Clear all').click();
  await button('Filters').waitFor();
  expect(new URL(page.url()).hash).toBe('#view=shelves');
});

test('Back undoes a visit to the filter sheet in one step, and a filter with a search stays after a reload', async () => {
  const home = await open();
  const { page, button } = home;
  await home.visit('Library');
  await button('Filters').click();
  await choice(home, 'Bill').click();
  await choice(home, 'Letter').click();
  await button('Close').click();
  await page.waitForURL(url => new URLSearchParams(url.hash.slice(1)).getAll('kind').length === 2);
  await page.goBack();
  await button('Filters').waitFor();
  await page.goForward();
  await button('Filters, 2 set').waitFor();
  await page.getByRole('searchbox').fill('dental');
  await page.locator('.results').waitFor();
  const before = await total(home);
  await page.reload();
  await page.locator('.results').waitFor();
  expect(await page.getByRole('searchbox').inputValue()).toBe('dental');
  expect(await total(home)).toBe(before);
  await button('Filters, 2 set').waitFor();
});

test.each([[1440, 900, true], [951, 669, true], [669, 951, false]])('the filters stand beside the papers when there is room (%i wide)', async (width, height, beside) => {
  const home = await open({ width, height });
  const { page, button } = home;
  await home.visit('Library');
  await button('List').click();
  const panel = page.locator('.filter-panel');
  expect(await panel.count()).toBe(beside ? 1 : 0);
  if (!beside) return;
  const [left, list] = [(await panel.boundingBox())!, (await page.locator('.shown').boundingBox())!];
  expect(left.x + left.width).toBeLessThan(list.x);
  await choice(home, 'Manual').click();
  await button('Remove Manual').waitFor();
  await button('Filters, 1 set').click();
  await panel.waitFor({ state: 'detached' });
  await page.reload();
  await button('Remove Manual').waitFor();
  expect(await panel.count()).toBe(0);
});

test('a column sorts one way and then the other, and a link brings it back', async () => {
  const home = await open({ width: 1440, height: 900 });
  const { page, button } = home;
  await home.visit('Library');
  await button('List').click();
  const newest = await titles(home);
  await button('Sort by title').click();
  await page.waitForFunction(first => document.querySelector('.slip .name > span')!.textContent !== first, newest[0]);
  const up = await titles(home);
  expect(up).toEqual([...newest].sort(new Intl.Collator('en', { sensitivity: 'base', numeric: true }).compare));
  await button('Sort by title').click();
  await page.waitForFunction(last => document.querySelector('.slip .name > span')!.textContent === last, up.at(-1));
  const link = page.url();
  await home.visit('Timeline');
  await page.goto('about:blank');
  await page.goto(link);
  await rows(home).first().waitFor();
  expect((await titles(home))[0]).toBe(up.at(-1));
});

test('clearing a search that began on the timeline goes back to it, and one that began in the library stays', async () => {
  const home = await open();
  const { page, button } = home;
  const field = page.getByRole('searchbox');
  await field.fill('dental');
  await page.locator('.results').waitFor();
  await button('Clear').click();
  await page.locator('.today').waitFor();
  await home.visit('Library');
  await field.fill('dental');
  await page.locator('.results').waitFor();
  await button('Clear').click();
  await page.locator('.results').waitFor({ state: 'detached' });
  expect(await page.locator('.library').isVisible()).toBe(true);
});

test('redaction covers names in filters, chips and the address', async () => {
  const home = await open({
    width: 1440, height: 900, between: (_, path) => path === '/redaction' ? Response.json({ profile: 'local', revision: 1, rules: [
      { kind: 'text', text: 'Tansy', label: '', enabled: true },
    ] }) : undefined,
  });
  const { page, button } = home;
  await home.redact();
  await home.visit('Library');
  await button('List').click();
  await choice(home, 'Redacted Credit Union').click();
  await button('Remove Redacted Credit Union').waitFor();
  await page.getByRole('searchbox').fill('Tansy');
  await page.locator('.results').waitFor();
  await page.getByRole('searchbox').blur();
  expect(page.url()).toContain('sender=');
  expect(page.url()).not.toMatch(/tansy/i);
  expect(await page.locator('.library').innerText()).not.toMatch(/tansy/i);
  expect(await page.locator('.library').innerHTML()).not.toMatch(/tansy/i);
  const count = await total(home);
  await page.reload();
  await button('Remove Redacted Credit Union').waitFor();
  await page.locator('.results').waitFor();
  expect(await total(home)).toBe(count);
});

test('redaction that is switched on covers the words in the address, also in the steps before', async () => {
  const home = await open({
    width: 1440, height: 900, between: (_, path) => path === '/redaction' ? Response.json({ profile: 'local', revision: 1, rules: [
      { kind: 'text', text: 'Tansy', label: '', enabled: true },
    ] }) : undefined,
  });
  const { page } = home;
  await page.getByRole('searchbox').fill('Tansy');
  await page.locator('.results').waitFor();
  expect(page.url()).toContain('q=Tansy');
  await home.visit('Library');
  await page.locator('.results').waitFor({ state: 'detached' });
  await home.redact();
  await page.goBack();
  await page.locator('.results').waitFor();
  expect(page.url()).toContain('q=');
  expect(page.url()).not.toContain('Tansy');
});

test('an amount can be typed with its cents, and lines of a bill come with their page', async () => {
  const home = await open({ width: 1440, height: 900, between: (_, path) => path === '/search' ? Response.json({ understood: 'lemons', words: ['lemons'], almost: [],
    found: [{ id: 'groceries', passages: [{ page: 2, text: 'Lemons', places: [] }], lines: [{ name: 'Lemons', amount: 'USD3.97' }] }] }) : undefined });
  const { page, button } = home;
  await home.visit('Library');
  await button('List').click();
  const from = page.locator('.bounds:not(.days) input').first();
  await from.pressSequentially('219.50');
  await from.press('Enter');
  await button('Remove From $219.50').waitFor();
  await page.getByRole('searchbox').fill('lemons');
  const why = page.locator('.slip[data-id="groceries"] .why');
  await why.waitFor();
  expect(await why.textContent()).toContain('Page 2');
  expect(await why.textContent()).toContain('$3.97');
});

const many = Array.from({ length: 5000 }, (_, i): Card => ({
  id: `p${i}`, title: `Water bill ${i}`, kind: ['Bill', 'Letter', 'Manual'][i % 3]!, sender: `Sender ${i % 400}`, amount: `USD${i}.50`,
  date: new Date(Date.UTC(2026, 11, 28) - i * 86400000).toISOString().slice(0, 10), unsure: [], pages: 1, ready: 1, plain: false,
}));

test.each([[382, 580], [1440, 900]])('a list of 5,000 papers draws only the rows that are near (%i wide)', async (width, height) => {
  const home = await open({ width, height, between: (_, path) =>
    path === '/catalog' ? Response.json({ today: '2026-12-28', papers: many, queue: [], unseen: false, through: 'x' }) :
      path.includes('/pages/') ? new Response('<svg xmlns="http://www.w3.org/2000/svg" width="850" height="1100"/>', { headers: { 'Content-Type': 'image/svg+xml' } }) : undefined });
  const { page, button } = home;
  await home.visit('Library');
  await button('List').click();
  await rows(home).first().waitFor();
  expect(await total(home)).toBe('5,000 papers');
  expect(await rows(home).count()).toBeLessThan(300);
  const end = () => page.evaluate(() => {
    const scroller = innerWidth < 1104 ? document.scrollingElement! : document.querySelector('.time')!;
    scroller.scrollTop = scroller.scrollHeight;
    return scroller.scrollHeight;
  });
  const height1 = await end();
  await page.locator('.slip[data-id="p4999"]').waitFor();
  expect(await rows(home).count()).toBeLessThan(300);
  expect(Math.abs(await end() - height1)).toBeLessThan(4);
});

const hits = many.slice(0, 240).map((doc, i): Card => ({ ...doc, maker: i % 7 ? undefined : `Maker ${i % 5}`, sender: `Sender ${i % 23}`,
  title: i % 3 ? doc.title : 'A long title that takes more lines where there is less room for it' }));

test.each([
  ['shelves, search', 1280, 800, '#view=shelves&q=water'], ['shelves, search, wide', 1600, 900, '#view=shelves&q=water'],
  ['shelves, filter', 1280, 800, '#view=shelves&kind=Letter&kind=Bill'], ['list, search', 1440, 900, '#view=list&q=water'],
  ['list', 1600, 900, '#view=list'], ['phone, search', 382, 580, '#view=shelves&q=water'], ['phone, filter', 382, 580, '#view=shelves&kind=Letter'],
])('Back returns to the exact place (%s)', async (_, width, height, hash) => {
  const home = await open({ width, height, between: (_, path) => {
    if (path === '/catalog') return Response.json({ today: '2026-12-28', papers: hits, queue: [], unseen: false, through: 'x' });
    if (path === '/search') return Response.json({ understood: 'water', words: ['water'], almost: [], found: hits.slice(0, 80).map(({ id }, i) =>
      ({ id, lines: [], passages: i % 2 ? [{ page: 1, places: [], text: 'Water that was used in the month, with the words that somebody was looking for in it. '.repeat(1 + i % 3) }] : [] })) });
    if (path.includes('/pages/')) return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="850" height="1100"/>', { headers: { 'Content-Type': 'image/svg+xml' } });
    const doc = hits.find(({ id }) => path === `/papers/${id}`);
    return doc && Response.json({ ...doc, revision: 'r', fields: {} });
  } });
  const { page, button } = home;
  await page.goto(`${page.url()}library${hash}`);
  await page.locator('.library [data-id]').first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  const afterLayout = () => page.locator('.library').evaluate(library => new Promise<number[]>(resolve => {
    const list = innerWidth < 1104 ? document.scrollingElement! : document.querySelector('.time')!;
    const observer = new IntersectionObserver(() => {
      observer.disconnect();
      const positions = [list.scrollTop];
      requestAnimationFrame(() => {
        positions.push(list.scrollTop);
        requestAnimationFrame(() => resolve([...positions, list.scrollTop]));
      });
    });
    observer.observe(library);
  }));
  for (const [at, way] of [[600, 'back'], [900, 'close'], [1500, 'back'], [1500, 'escape']] as const) {
    await page.evaluate(at => { (innerWidth < 1104 ? document.scrollingElement! : document.querySelector('.time')!).scrollTop = at; }, at);
    const before = (await afterLayout()).at(-1)!;
    await page.evaluate(() => {
      const cards = [...document.querySelectorAll<HTMLElement>('.library [data-id] > .over')];
      cards.find(card => { const { top, bottom } = card.getBoundingClientRect(); return top < innerHeight - 90 && bottom > 200; })!.click();
    });
    await page.locator('.paper h1').waitFor();
    await afterLayout();
    if (way === 'back') await page.goBack();
    else if (way === 'close') await button('Back').click();
    else await page.keyboard.press('Escape');
    await page.locator('.paper').waitFor({ state: 'detached' });
    for (const top of await afterLayout()) expect(Math.abs(top - before), `${at}, ${way}`).toBeLessThanOrEqual(1);
  }
});

test('after another paper was opened beside the list, Back stays with that one', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page, button } = home;
  await home.visit('Library');
  await page.locator('.cover .over').first().click();
  await page.locator('.paper h1').waitFor();
  await page.locator('.time').hover();
  await page.mouse.wheel(0, 900);
  await page.waitForTimeout(300);
  const id = await page.evaluate(() => {
    const cover = [...document.querySelectorAll<HTMLElement>('.cover[data-id]')].find(node => node.getBoundingClientRect().top > 200)!;
    cover.querySelector<HTMLElement>('.over')!.click();
    return cover.dataset.id;
  });
  await page.locator(`.cover[data-id="${id}"].current`).waitFor();
  const y = () => page.locator(`.cover[data-id="${id}"]`).evaluate(node => node.getBoundingClientRect().top);
  await page.waitForTimeout(300);
  const before = await y();
  await button('Back').click();
  await page.locator('.paper').waitFor({ state: 'detached' });
  await page.waitForTimeout(300);
  expect(Math.abs(await y() - before)).toBeLessThanOrEqual(1);
});

test('scrolling right after a paper was closed is not undone when the window changes', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page, button } = home;
  await home.visit('Library');
  await page.locator('.cover .over').first().click();
  await page.locator('.paper h1').waitFor();
  await page.locator('.time').hover();
  await button('Back').click();
  await page.locator('.paper').waitFor({ state: 'detached' });
  await page.locator('.time').hover();
  await page.mouse.wheel(0, 500);
  await page.waitForFunction(() => document.querySelector('.time')!.scrollTop > 300);
  await page.setViewportSize({ width: 1240, height: 800 });
  await page.waitForTimeout(300);
  expect(await page.locator('.time').evaluate(node => node.scrollTop)).toBeGreaterThan(300);
});

test('the heading above results does not show a part of a covered name', async () => {
  const home = await open({ between: (_, path) => path === '/redaction' ? Response.json({ profile: 'local', revision: 1, rules: [
    { kind: 'name', text: 'Morgan Example', label: '', enabled: true },
  ] }) : path === '/search' ? Response.json({ understood: 'morgan, example', words: ['morgan', 'example'], found: [],
    almost: [{ id: 'vet', passages: [], lines: [], off: 'Missing: example' }, { id: 'groceries', passages: [], lines: [], off: 'Missing: morgan' }] }) : undefined });
  const { page, button } = home;
  await home.redact();
  const field = page.getByRole('searchbox');
  await field.fill('Morgan Example');
  await page.locator('.results').waitFor();
  await field.blur();
  for (const view of ['Shelves', 'List']) {
    await button(view).click();
    await page.locator('.results small.off').first().waitFor();
    expect(await page.locator('.library').innerText()).toContain('Missing: Redacted');
    expect(await page.locator('.library').innerHTML()).not.toMatch(/morgan|example/i);
  }
});

test('on a phone the filter sheet has the same distance on all sides, and its date fields are as wide as those for amounts', async () => {
  const home = await open({ width: 382, height: 580 });
  const { page, button } = home;
  await home.visit('Library');
  await button('Filters').tap();
  for (const isInstalled of [false, true]) {
    await page.evaluate(on => { if (on) document.documentElement.dataset.duo = 'top'; }, isInstalled);
    const box = (await page.locator('.filter-sheet').boundingBox())!;
    expect([box.x, box.y, 382 - box.x - box.width, 580 - box.y - box.height].map(Math.round)).toEqual([16, 16, 16, 16]);
  }
  const fields = page.locator('.bounds input');
  const sizes = () => fields.evaluateAll(all => all.map(field => {
    const { width, height } = field.getBoundingClientRect();
    const { appearance, minWidth } = getComputedStyle(field);
    return [Math.round(width), Math.round(height), appearance === 'none' || (field as HTMLInputElement).type === 'text', minWidth];
  }));
  const empty = await sizes();
  expect(empty).toEqual(Array(4).fill([empty[2]![0], 44, true, '0px']));
  await fields.first().fill('2026-09-30');
  await page.locator('.filter-sheet .dialog-head .plain').waitFor();
  expect(await sizes()).toEqual(empty);
  const tops = await fields.evaluateAll(all => all.map(field => field.getBoundingClientRect().top));
  expect([tops[0], tops[2]]).toEqual([tops[1], tops[3]]);
  expect(await page.locator('.day-field > .icon').count()).toBe(2);
});

test('a dialog that opens by touch shows no ring, and one that opens by the keyboard does', async () => {
  const home = await open();
  const { page, button } = home;
  const ring = () => page.evaluate(() => {
    const { outlineStyle } = getComputedStyle(document.activeElement!);
    return [document.activeElement!.getAttribute('aria-label'), document.activeElement!.matches(':focus-visible') && outlineStyle !== 'none'];
  });
  await home.visit('Library');
  await button('Filters').tap();
  await page.locator('.filter-sheet').waitFor();
  expect(await ring()).toEqual(['Close', false]);
  await page.keyboard.press('Tab');
  expect((await ring())[1]).toBe(true);
  await page.keyboard.press('Escape');
  await page.locator('.filter-sheet').waitFor({ state: 'detached' });
  await button('Filters').focus();
  await page.keyboard.press('Enter');
  await page.locator('.filter-sheet').waitFor();
  expect(await ring()).toEqual(['Close', true]);
});

test.each([[1104, 600], [1280, 720], [2560, 1200]])('on a desktop the years stay in a low bar under every page, and the filters in the sidebar (%i × %i)', async (width, height) => {
  const home = await open({ width, height });
  const { page, button } = home;
  const box = async (name: string) => (await page.locator(name).boundingBox())!;
  const bar = await box('.years-bar');
  expect([bar.x + bar.width, bar.y + bar.height]).toEqual([width, height]);
  expect(bar.height).toBeLessThanOrEqual(64);
  expect(await page.locator('.side .filter-panel').count()).toBe(0);
  for (const name of ['Library', 'Unsure', 'Timeline', 'Library']) {
    await home.visit(name);
    expect(await box('.years-bar')).toEqual(bar);
  }
  const [panel, foot, list] = [await box('.side .filter-panel'), await box('.side .account'), await box('.time')];
  expect(panel.height).toBeGreaterThan(130);
  expect(panel.y + panel.height).toBeLessThanOrEqual(foot.y);
  expect(foot.y + foot.height).toBeLessThanOrEqual(height);
  expect(list.y + list.height).toBeLessThanOrEqual(bar.y);
  await button('Sign out').click({ trial: true });
  await page.locator('.side .filter-panel').evaluate(node => { node.scrollTop = node.scrollHeight; });
  await button('Shelves').click();
  await page.locator('.bounds input').last().fill('500');
  await page.locator('.bounds input').last().press('Enter');
  await button('Remove To $500').waitFor();
  expect(await page.locator('.strip i.asked').count()).toBeGreaterThan(0);
  await button('Filters, 1 set').click();
  await page.locator('.filter-panel').waitFor({ state: 'detached' });
  await button('Remove To $500').waitFor();
});

test('the bar of years names the month in view and the one under the mouse, and goes there', async () => {
  const home = await open({ width: 1280, height: 720 });
  const { page } = home;
  await home.visit('Library');
  const strip = page.locator('.strip');
  const { x, y, width } = (await strip.boundingBox())!;
  expect(await strip.locator('.here').textContent()).toBe('December 2026');
  await page.mouse.move(x + width * .45, y + 12);
  const name = (await strip.locator('.bubble').textContent())!;
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => strip.getAttribute('aria-valuetext')).toBe(name);
  expect(await page.locator('.today').isVisible()).toBe(true);
  await page.mouse.move(400, 300);
  await strip.locator('.bubble').waitFor({ state: 'detached' });
  expect(await strip.locator('.here').textContent()).toBe(name);
});

test('a notice stands above the bar of years', async () => {
  const home = await open({ width: 1280, height: 720 });
  const { page, button } = home;
  await home.open('vet');
  await button('Paper actions').click();
  await button('Delete').click();
  const notice = (await page.locator('.corner .undo').boundingBox())!;
  expect(notice.y + notice.height).toBeLessThan((await page.locator('.years-bar').boundingBox())!.y);
});

test('the bar of years covers a month that a rule names', async () => {
  const home = await open({ width: 1280, height: 720, between: (_, path) => path === '/redaction' ? Response.json({ profile: 'local', revision: 1, rules: [
    { kind: 'text', text: 'December 2026', label: '', enabled: true },
  ] }) : undefined });
  const { page } = home;
  const strip = page.locator('.strip');
  expect(await strip.locator('.here').textContent()).toBe('December 2026');
  await home.redact();
  const now = (await strip.locator('i.now').boundingBox())!;
  await page.mouse.move(now.x + now.width / 2, now.y + 8);
  await strip.locator('.bubble').waitFor();
  expect(await strip.evaluate(node => node.outerHTML)).not.toContain('December 2026');
});

test('no filters of the search before stand beside one that failed', async () => {
  const home = await open({ width: 1280, height: 720, between: (_, path) => path === '/search' ? failure(503) : undefined });
  const { page } = home;
  await home.visit('Library');
  await page.locator('.side .filter-panel').waitFor();
  await page.getByRole('searchbox').fill('washing machine');
  await page.locator('.time [role=alert]').waitFor();
  expect(await page.locator('.filter-panel').count()).toBe(0);
});

const field = ({ page }: Home) => page.getByRole('textbox', { name: 'Find a filter' });
const choices = ({ page }: Home) => page.locator('.filters').getByRole('checkbox').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')!.replace(/, \d+$/, '')));

test.each([[466, 678], [669, 951], [951, 669], [1280, 720]])('typing narrows the choices, and one row ticks what it found (%i × %i)', async (width, height) => {
  const home = await open({ width, height });
  const { page, button } = home;
  await home.visit('Library');
  await button('List').click();
  const isSheet = !await page.locator('.filter-panel').count();
  if (isSheet) await button('Filters').click();
  expect(await field(home).evaluate(node => node === document.activeElement)).toBe(false);
  const before = await choices(home);
  await field(home).fill('ALDER, ');
  expect(await choices(home)).toEqual(['Alderfinch Property']);
  expect(await page.locator('.filters legend').allTextContents()).toEqual(['Sender']);
  await choice(home, 'Alderfinch Property').click();
  await field(home).fill('tan');
  expect(await choices(home)).toEqual(['All 2 in Sender', 'Tansy Credit Union', 'Tanabe Knives', 'Alderfinch Property']);
  const every = page.getByRole('checkbox', { name: 'All 2 in Sender' });
  await choice(home, 'Tansy Credit Union').click();
  expect(await every.getAttribute('aria-checked')).toBe('mixed');
  await every.click();
  expect(await every.getAttribute('aria-checked')).toBe('true');
  expect(await page.locator('.filter-chip').count()).toBe(3);
  await every.click();
  expect(await page.locator('.filter-chip').allTextContents()).toEqual(['Alderfinch Property']);
  await field(home).fill('zebra');
  expect(await page.locator('.filter-none').innerText()).toBe('No match');
  expect(await choices(home)).toEqual(['Alderfinch Property']);
  await choice(home, 'Alderfinch Property').click();
  await field(home).press('Escape');
  expect(await field(home).inputValue()).toBe('');
  expect(await choices(home)).toEqual(before);
  await field(home).fill('port');
  await button('Clear text').click();
  expect(await choices(home)).toEqual(before);
  if (!isSheet) return;
  await field(home).fill('port');
  await button('Close').click();
  await button('Filters').click();
  expect(await field(home).inputValue()).toBe('');
});

test.each([[466, 678, 335], [382, 580, 300], [669, 951, 560]])('a keyboard in Safari leaves room for the choices (%i × %i)', async (width, height, free) => {
  const home = await open({ width, height });
  const { page, button } = home;
  await home.visit('Library');
  await button('Filters').click();
  await field(home).fill('er');
  const keyboard = (left: number) => page.evaluate(left => {
    Object.defineProperty(visualViewport, 'height', { value: left, configurable: true });
    visualViewport!.dispatchEvent(new Event('resize'));
  }, left);
  await keyboard(free);
  const sheet = (await page.locator('.filter-sheet').boundingBox())!;
  expect([sheet.y, free - sheet.y - sheet.height].map(Math.round)).toEqual([16, 16]);
  const list = (await page.locator('.filter-sheet .scroll').boundingBox())!;
  const input = (await field(home).boundingBox())!;
  expect(list.y + list.height - input.y - input.height).toBeGreaterThan(120);
  await field(home).fill('alder');
  expect((await field(home).boundingBox())!.y).toBe(input.y);
  await field(home).press('Enter');
  await keyboard(height);
  expect((await page.locator('.filter-sheet').boundingBox())!.y + (await page.locator('.filter-sheet').boundingBox())!.height).toBe(height - 16);
  await page.locator('.filter-sheet > .primary').click();
});

test.each([[466, 678], [951, 669]])('the counts have room beside a scroll bar that lies over them (%i × %i)', async (width, height) => {
  const home = await open({ width, height });
  const { page } = home;
  await home.visit('Library');
  if (!await page.locator('.filter-panel').count()) await home.button('Filters').click();
  const list = (await page.locator('.filter-panel, .filter-sheet .scroll').boundingBox())!;
  const number = (await page.locator('.filter-choice small').first().boundingBox())!;
  expect(list.x + list.width - number.x - number.width).toBeGreaterThanOrEqual(14);
});

test('a covered name is not found by typing it, and does not stay in the field', async () => {
  const home = await open({ width: 1280, height: 720, between: (_, path) => path === '/redaction' ? Response.json({ profile: 'local', revision: 1, rules: [
    { kind: 'text', text: 'Tansy', label: '', enabled: true },
  ] }) : undefined });
  const { page } = home;
  await home.visit('Library');
  await field(home).fill('Tansy');
  expect(await choices(home)).toEqual(['Tansy Credit Union']);
  await home.redact();
  await expect.poll(() => field(home).inputValue()).toBe('');
  for (const typed of ['Tansy', 'tans']) {
    await field(home).fill(typed);
    expect(await choices(home)).toEqual([]);
  }
  await field(home).fill('credit');
  expect(await choices(home)).toEqual(['Redacted Credit Union']);
  await field(home).fill('Tansy');
  await field(home).blur();
  expect(await field(home).inputValue()).toBe('');
  expect(await field(home).getAttribute('autocomplete')).toBe('off');
  expect(await page.locator('datalist').count()).toBe(0);
});

test('two spellings of a sender are one choice, also from an old link', async () => {
  const home = await open({ width: 1280, height: 720, between: async (_, path, next) => {
    if (path !== '/catalog') return;
    const catalog = await (await next()).json() as { papers: Card[] };
    catalog.papers.filter(doc => doc.sender === 'Tansy Credit Union').forEach((doc, i) => { if (!i) doc.sender = 'TANSY Credit-Union.'; });
    return Response.json(catalog);
  } });
  const { page, button } = home;
  await home.visit('Library');
  await field(home).fill('tansy');
  expect(await page.locator('.filters [role=checkbox]').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))).toEqual(['Tansy Credit Union, 4']);
  await page.evaluate(() => { location.hash = 'view=list&sender=TANSY+Credit-Union.'; });
  await page.reload();
  await button('Remove Tansy Credit Union').waitFor();
  expect(await rows(home).count()).toBe(4);
  // As the version before kept it.
  await page.evaluate(() => {
    const ask = { ...history.state.papers.ask, sender: ['TANSY Credit-Union.'] };
    history.replaceState({ papers: { ...history.state.papers, ask } }, '', '#view=list&sender=TANSY+Credit-Union.');
  });
  await button('List').click();
  await home.visit('Timeline');
  const length = await page.evaluate(() => history.length);
  await page.goBack();
  await button('Remove Tansy Credit Union').waitFor();
  expect(await page.evaluate(() => history.length)).toBe(length);
  await page.goForward();
  await page.locator('.today').waitFor();
});

test.each([[382, 580], [951, 669], [1280, 720], [2560, 1200]])('the bar of years goes exactly to a month, and scrolling right after is not undone (%i × %i)', async (width, height) => {
  const home = await open({ width, height });
  const { page } = home;
  if (width >= 1104) await home.visit('Library');
  const strip = page.locator('.strip');
  const { x, y, width: long } = (await strip.boundingBox())!;
  // What a finger on the years sends as well.
  await strip.evaluate(node => node.addEventListener('pointerup', () => node.dispatchEvent(new Event('touchmove', { bubbles: true }))));
  await page.mouse.click(x + long * .45, y + 12);
  const key = await strip.getAttribute('aria-valuetext');
  const off = () => page.evaluate(() => {
    const now = document.querySelector('.strip')!.getAttribute('aria-valuetext')!;
    const month = [...document.querySelectorAll('.month:not(.ahead)')].find(node => node.querySelector('h2')!.textContent === now)!;
    const list = document.querySelector('.time')!.getBoundingClientRect().top;
    const head = document.querySelector('.head')!.getBoundingClientRect().bottom;
    return Math.round(month.getBoundingClientRect().top - Math.max(list, head));
  });
  await page.waitForTimeout(400);
  expect(await strip.getAttribute('aria-valuetext')).toBe(key);
  expect(Math.abs(await off())).toBeLessThanOrEqual(1);
  await page.mouse.move(width / 2, height / 2);
  const place = () => page.locator('.time').evaluate(node => node.querySelector('.today')!.getBoundingClientRect().top);
  const before = await place();
  await page.mouse.wheel(0, 150);
  await page.waitForTimeout(400);
  expect(before - await place()).toBeGreaterThan(100);
});

test.each([[382, 580], [1280, 720]])('papers without a date stand among the others by their upload day until they get one (%i × %i)', async (width, height) => {
  const home = await open({ width, height });
  const { page, button } = home;
  const months = () => page.locator('.month[data-month]').evaluateAll(all => all.flatMap(month =>
    [...month.querySelectorAll<HTMLElement>('[data-id]')].map(entry => [entry.dataset.id!, (month as HTMLElement).dataset.month!])));
  const soup = page.locator('.entry[data-id="soup"]');
  await soup.evaluate(node => node.scrollIntoView({ block: 'center' }));
  await soup.locator('.date').waitFor();
  expect(await soup.locator('.date').innerText()).toBe('Added Dec 12');
  expect(await soup.locator('.guess').count()).toBe(0);
  expect(Object.fromEntries(await months())).toMatchObject({ soup: '2026-12', bread: '2026-11', birth: '2024-10' });

  await home.visit('Library');
  await button('List').click();
  await rows(home).first().waitFor();
  const { papers } = await home.catalog();
  expect(await total(home)).toBe(`${papers.length} papers`);
  const order = await titles(home);
  const at = order.indexOf('Lentil soup');
  const day = (title: string) => papers.filter(p => p.title === title).map(p => p.date ?? p.added!)[0]!;
  expect(at).toBeGreaterThan(0);
  expect([day(order[at - 1]!) >= '2026-12-12', day(order[at + 1]!) <= '2026-12-12']).toEqual([true, true]);
  expect(order.map(day)).toEqual([...order.map(day)].sort().reverse());
  expect(await page.locator('.slip[data-id="soup"] .when').innerText()).toBe('Added Dec 12, 2026');
  expect(await page.locator('.slip[data-id="soup"] .when').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);

  if (width < 1104) await button('Filters').click();
  expect(await choice(home, 'No date').count()).toBe(0);
  await choice(home, '2024').click();
  if (width < 1104) await page.locator('.filter-sheet > .primary').click();
  await expect.poll(() => rows(home).count()).toBe(papers.filter(p => (p.date ?? p.added)!.startsWith('2024')).length);
  expect(await page.locator('.slip[data-id="birth"]').count()).toBe(1);
  await button('Shelves').click();
  expect(await page.locator('.cover[data-id="birth"] small').innerText()).toBe('Added Oct 20, 2024');

  await home.elsewhere('birth', { key: 'date', value: '1991-03' });
  await page.reload();
  await page.locator('.covers').first().waitFor();
  expect(await page.locator('.cover[data-id="birth"]').count()).toBe(0);
  await home.visit('Timeline');
  await page.locator('.today').waitFor();
  expect(Object.fromEntries(await months()).birth).toBe('1991-03');
});

test.each([[382, 580], [1280, 720]])('a paper without a date stands by the day of its email, which is no date yet (%i × %i)', async (width, height) => {
  const mail = { kind: 'Receipt', title: 'Cafe receipt with tip', emailed: '2026-11-24' };
  const home = await open({ width, height, between: async (_, path, next) => {
    if (path !== '/catalog' && path !== '/papers/soup') return;
    const body = await (await next()).json() as Partial<Card> & { papers?: Card[] };
    const card = path === '/catalog' ? body.papers!.find(p => p.id === 'soup')! : body;
    if (!card.date) Object.assign(card, mail);
    return Response.json(body);
  } });
  const { page } = home;
  const soup = page.locator('.entry[data-id="soup"]');
  await soup.evaluate(node => node.scrollIntoView({ block: 'center' }));
  await soup.locator('.date').waitFor();
  expect(await soup.locator('.date').innerText()).toBe('Emailed Nov 24');
  expect(await page.locator('.month[data-month="2026-11"] .entry[data-id="soup"]').count()).toBe(1);
  await soup.locator('.over').click({ position: { x: 72, y: 45 } });
  await page.locator('.paper h1').waitFor();
  expect(await page.locator('.bill-details').innerText()).toContain('Emailed Nov 24, 2026');
  expect(await page.getByRole('button', { name: 'Add date', exact: true }).count()).toBe(0);
  const fact = page.locator('.facts > div').filter({ hasText: 'Emailed' });
  expect(await fact.locator('.value').innerText()).toBe('Nov 24, 2026');
  await fact.locator('.value').click();
  await page.locator('.date-input').waitFor();
});

test.each([[382, 580], [1280, 720]])('every paper stands on a shelf, the newest first, also a photo that was just added (%i × %i)', async (width, height) => {
  const photo = { id: 'photo', title: 'Cat on a radiator', kind: 'Note', date: null, added: '2026-12-28', unsure: [], pages: 1, ready: 1, plain: false };
  const notes = [{ ...photo, id: 'long', title: 'Garden plan', added: '2026-12-01', pages: 9, ready: 9 }, { ...photo, id: 'dated', title: 'List for the trip', date: '2026-12-20', added: undefined }];
  const home = await open({ width, height, between: async (_, path, next) => {
    if (path === '/papers/photo') return Response.json({ ...photo, revision: 'a', fields: {} });
    if (path !== '/catalog') return;
    const catalog = await (await next()).json() as { papers: Card[] };
    catalog.papers.push(...notes, photo);
    return Response.json(catalog);
  } });
  const { page, button } = home;
  await home.visit('Library');
  await button('List').click();
  await button(width < 1104 ? 'Shelves' : 'Sort by title').click();
  if (width >= 1104) await button('Shelves').click();
  const shelves = page.locator('.shelf-row');
  await shelves.first().waitFor();
  const count = await shelves.count();
  const found: string[] = [];
  for (let i = 0; i < count; i++) {
    const shelf = shelves.nth(i);
    await shelf.scrollIntoViewIfNeeded();
    await shelf.locator('.cover').first().waitFor();
    found.push(...await shelf.locator('.cover[data-id]').evaluateAll(all => all.map(node => (node as HTMLElement).dataset.id!)));
  }
  const papers = [...(await home.catalog()).papers, ...notes, photo] as Card[];
  expect([...found].sort()).toEqual(papers.map(p => p.id).sort());
  const own = shelves.filter({ has: page.getByRole('heading', { name: /^Notes/ }) });
  expect(await own.locator('.cover[data-id]').evaluateAll(all => all.map(node => (node as HTMLElement).dataset.id!))).toEqual(['photo', 'dated', 'long']);
  expect(await own.locator('.cover small').allTextContents()).toEqual(['Added Dec 28, 2026', 'Dec 20, 2026', 'Added Dec 1, 2026']);
  await own.locator('.cover[data-id="photo"] .over').click();
  await page.locator('.paper h1').waitFor();
  const beside = page.getByRole('heading', { name: 'Beside it' }).locator('+ .rows .row-title');
  expect(await beside.allTextContents()).toEqual(['List for the trip', 'Garden plan']);
});
