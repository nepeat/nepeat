import { expect, test } from 'vitest';
import type { Reread } from '../src/shared/types.js';
import { answered, browserTests, failure, question, reparseInline } from './browser.js';

const open = browserTests();
const read = 'Reparse';
const day = '2026-10-06';

test.each(['Unsure', 'Paper actions', 'Retry'])('%s waits for a deliberate second tap to spend a try', async surface => {
  const home = await open({ between: async (_, path, next) => {
    if (surface === 'Retry' && path === '/papers/vet') {
      const reread: Reread = { state: 'failed', day, used: false, error: 'Monthly limit reached' };
      return Response.json({ ...await (await next()).json(), reread });
    }
  } });
  const { page, button } = home;
  if (surface === 'Unsure') await home.visit('Unsure');
  else await home.open('vet');
  if (surface === 'Paper actions') await button('Paper actions').tap();
  const original = surface === 'Paper actions' ? button('Reparse 1 try') : button(read);
  const confirm = button('Reparse?');
  const cancel = button('Cancel');
  const requests = () => home.log.filter(line => line.endsWith('/reread'));
  await original.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const before = (await original.boundingBox())!;
  expect(before.height).toBeGreaterThanOrEqual(44);
  await page.mouse.dblclick(before.x + 10, before.y + before.height / 2);
  await confirm.waitFor();
  expect(await confirm.isDisabled()).toBe(true);
  const yes = (await confirm.boundingBox())!;
  const no = (await cancel.boundingBox())!;
  expect(Math.min(yes.width, yes.height, no.width, no.height)).toBeGreaterThanOrEqual(44);
  expect(yes.x + yes.width).toBeLessThanOrEqual(no.x);
  await cancel.tap();
  expect(await original.boundingBox()).toEqual(before);
  await original.tap();
  await confirm.waitFor();
  await page.keyboard.press('Escape');
  await original.tap();
  await expect.poll(() => confirm.isEnabled()).toBe(true);
  expect(requests()).toEqual([]);
  await confirm.tap();
  await expect.poll(requests).toEqual(['POST /papers/vet/reread']);
});

test('Unsure keeps the result when the paper is loaded before the list', async () => {
  let done = false;
  const { page, visit } = await open({ between: async (method, path, next) => {
    if (path.endsWith('/reread')) done = true;
    if (path !== '/catalog' || !done) return;
    await new Promise(resolve => setTimeout(resolve, 500));
    return next();
  } });
  await visit('Unsure');
  await reparseInline(page);
  await question(page).filter({ hasText: 'Glasses' }).waitFor();
  expect(await page.locator('.reread-notice').innerText()).toContain('Sender: Mossfoot Veterinary');
});

test('Unsure keeps the result when the list could not be loaded at first', async () => {
  let failures = 0;
  let done = false;
  const { page, button, visit } = await open({ between: async (_, path) => {
    if (path.endsWith('/reread')) done = true;
    if (path === '/catalog' && done && !failures++) return Response.error();
  } });
  await visit('Unsure');
  await reparseInline(page);
  await button('Try again').click();
  await question(page).filter({ hasText: 'Glasses' }).waitFor();
  expect(await page.locator('.reread-notice').innerText()).toContain('Sender: Mossfoot Veterinary');
});

test('a result that was dismissed stays away, also after leaving Unsure while it was read', async () => {
  const { page, button, visit, log } = await open();
  await visit('Unsure');
  await reparseInline(page);
  await page.getByRole('progressbar', { name: 'Reparsing' }).waitFor();
  await visit('Timeline');
  await visit('Unsure');
  await question(page).filter({ hasText: 'Glasses' }).waitFor();
  await button('Dismiss').click();
  const asked = log.length;
  await page.waitForTimeout(2500);
  expect(await page.locator('.reread-notice').count()).toBe(0);
  expect(log.slice(asked)).toEqual([]);
});

test('a new try is not replaced by the failure before it while the paper is loaded again', async () => {
  let done = false;
  let asked = 0;
  const { page, button, open: show } = await open({ between: async (_, path, next) => {
    if (path !== '/papers/warranty') return;
    if (done) return Response.error();
    const paper = await (await next()).json();
    if (!asked++) paper.reread = { state: 'failed', day, used: false, error: 'Monthly limit reached' };
    done = paper.reread?.state === 'done';
    return Response.json(paper);
  } });
  await show('warranty');
  await page.getByText('Monthly limit reached').first().waitFor();
  await reparseInline(page);
  await expect.poll(() => done, { timeout: 5000 }).toBe(true);
  await page.waitForTimeout(400);
  expect(await page.locator('.paper .reread').innerText()).toContain('Read by Sonnet');
  expect(await button(read).count()).toBe(0);
});

test('a result that was dismissed stays away after coming back before the paper was loaded again', async () => {
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  let started = false;
  let done = false;
  const { page, button, visit } = await open({ between: async (_, path, next) => {
    if (path.endsWith('/reread')) started = true;
    if (path === '/catalog' && started || path === '/papers/vet' && done) await released;
    if (path !== '/papers/vet') return;
    const paper = await (await next()).json();
    done ||= paper.reread?.state === 'done';
    return Response.json(paper);
  } });
  await visit('Unsure');
  await reparseInline(page);
  await page.getByRole('progressbar', { name: 'Reparsing' }).waitFor();
  for (const place of ['Timeline', 'Unsure']) await visit(place);
  await page.getByText('Read by Sonnet').waitFor();
  for (const place of ['Timeline', 'Unsure']) await visit(place);
  await page.waitForTimeout(250);
  release();
  await question(page).filter({ hasText: 'Glasses' }).waitFor();
  await button('Dismiss').click();
  await page.waitForTimeout(1700);
  expect(await page.locator('.reread-notice').count()).toBe(0);
});

test.each([true, false])('Unsure keeps the result when the paper leaves the queue (more: %s)', async more => {
  const home = await open({ between: async (_, path, next) => {
    if (more || path !== '/catalog') return;
    const catalog = await (await next()).json();
    catalog.queue = catalog.queue.filter(({ id }: { id: string }) => id === 'vet');
    return Response.json(catalog);
  } });
  const { page, button } = home;
  await home.visit('Unsure');
  await reparseInline(page);
  await page.getByRole('progressbar', { name: 'Reparsing' }).waitFor();
  expect(await button(read).count()).toBe(0);
  await (more ? question(page).filter({ hasText: 'Glasses' }) : page.getByText('That’s all')).waitFor();
  const notice = page.locator('.reread-notice');
  expect(await notice.innerText()).toContain('Dental cleaning, Biscuit');
  expect(await notice.innerText()).toContain('Read by Sonnet · Dec 28, 2026');
  expect(await notice.innerText()).toContain('Sender: Mossfoot Veterinary');
  await button('Dismiss').click();
  expect(await notice.count()).toBe(0);
  expect(answered(home)).toEqual([]);
  expect(home.log.filter(line => line.endsWith('/reread'))).toEqual(['POST /papers/vet/reread']);
  await home.visit('Timeline');
  await home.open('vet');
  await page.locator('.paper .result').filter({ hasText: 'Sender: Mossfoot Veterinary' }).waitFor();
  expect(await button(read).count()).toBe(0);
  expect((await home.paper('vet')).fields.sender?.corrected).toBe(false);
});

test('a lost response does not spend another try; search and the corrected paper refresh', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page, log } = home;
  await page.getByRole('searchbox').fill('dental');
  await page.locator('.results [data-id="vet"] .over').first().click();
  await page.locator('.paper h1').waitFor();
  expect(await page.locator('.paper .reread').count()).toBe(0);
  const searches = log.filter(line => line === 'POST /search').length;
  let body: RequestInit['body'] = 'not sent';
  home.between = async (_, path, next, sent) => {
    if (!path.endsWith('/reread')) return;
    body = sent;
    await next();
    return 'lost';
  };
  await home.reparse();
  await page.getByText('Reparsing…').waitFor();
  await home.elsewhere('vet', { key: 'sender', value: 'A corrected name' });
  await page.locator('.paper .result').filter({ hasText: 'No changes' }).waitFor();
  await page.locator('.paper .facts').getByText('A corrected name').waitFor();
  expect(log.filter(line => line.endsWith('/reread'))).toHaveLength(1);
  expect(body).toBeUndefined();
  expect(log.filter(line => line === 'POST /search').length).toBeGreaterThan(searches);
  expect((await home.paper('vet')).fields.sender?.corrected).toBe(true);
});

test('reopening resumes a running read, retries a missed poll and shows a spent failure', async () => {
  let visits = 0;
  const { page, button, log, open: paper } = await open({ between: async (_, path, next) => {
    if (path !== '/papers/warranty') return;
    if (++visits === 2) return failure(502);
    const reread: Reread = visits === 1 ? { state: 'running', day, used: true } :
      { state: 'failed', day, used: true, error: 'The answer was incomplete' };
    return Response.json({ ...await (await next()).json(), reread });
  } });
  await paper('warranty');
  await page.getByText('Reparsing…').waitFor();
  await page.getByRole('alert').filter({ hasText: 'The answer was incomplete' }).waitFor();
  expect(await page.getByRole('alert').innerText()).toContain('Oct 6, 2026 · No tries left');
  expect(await button(read).count()).toBe(0);
  expect(log.some(line => line.endsWith('/reread'))).toBe(false);
});

test('a try already spent in another tab shows the returned labels as given', async () => {
  const changes = ['Title', 'Date: 2026-11-08?', 'Amount: USD14.88', 'Bill lines', 'Search text'];
  const reread: Reread = { state: 'done', day, used: true, changes };
  let started = false;
  const { page, button, open: paper, reparse } = await open({ between: async (_, path, next) => {
    if (path.endsWith('/reread')) {
      started = true;
      return Response.json(reread, { status: 202 });
    }
    if (started && path === '/papers/warranty') return Response.json({ ...await (await next()).json(), reread });
  } });
  await paper('warranty');
  await reparse();
  await page.locator('.paper .result').waitFor();
  expect(await page.locator('.paper .result').innerText()).toContain(changes.join(' · '));
  expect(await button(read).count()).toBe(0);
  await button('Paper actions').click();
  const entry = page.locator('.arrange button.row').filter({ hasText: read });
  expect(await entry.innerText()).toContain('No tries left');
  expect(await entry.isDisabled()).toBe(true);
});

test('an unused failure and a refused request both leave a retry', async () => {
  let attempts = 0;
  const { page, button, open: paper } = await open({ between: async (_, path, next) => {
    if (path.endsWith('/reread') && ++attempts === 1) return failure(429, 'Not available yet');
    if (path !== '/papers/warranty' || attempts > 1) return;
    const reread: Reread = { state: 'failed', day, used: false, error: 'Monthly limit reached' };
    return Response.json({ ...await (await next()).json(), reread });
  } });
  await paper('warranty');
  await page.getByRole('alert').filter({ hasText: 'Monthly limit reached' }).waitFor();
  await reparseInline(page);
  await page.getByRole('alert').filter({ hasText: 'Not available yet' }).waitFor();
  await reparseInline(page);
  await page.getByText('No changes').waitFor();
  expect(attempts).toBe(2);
  expect(await button(read).count()).toBe(0);
});

test('unreadable and incomplete papers cannot be read again', async () => {
  const home = await open({ between: async (_, path, next) => {
    if (path === '/papers/warranty') return Response.json({ ...await (await next()).json(), pages: 0, ready: 0 });
    if (path === '/papers/vet') return Response.json({ ...await (await next()).json(), ready: 1 });
  } });
  await home.open('warranty');
  await home.button('Paper actions').click();
  await home.button('Delete').waitFor();
  expect(await home.page.getByRole('dialog').getByText(read).count()).toBe(0);
  await home.button('Close').click();
  await home.visit('Unsure');
  await question(home.page).waitFor();
  expect(await home.button(read).count()).toBe(0);
});

test('an answer waits for whoever is writing one', async () => {
  const home = await open();
  const { page, button, log } = home;
  await home.visit('Unsure');
  await reparseInline(page);
  await button('Other').click();
  const input = page.getByRole('textbox', { name: 'Sender' });
  await input.fill('Dr. Moss');
  await page.locator('.check .result').filter({ hasText: 'Read by Sonnet' }).waitFor();
  const loads = () => log.filter(line => line === 'GET /catalog').length;
  const before = loads();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(loads).toBeGreaterThan(before);
  await page.waitForTimeout(300);
  expect(await question(page).innerText()).toContain('Dental cleaning, Biscuit');
  expect(await input.inputValue()).toBe('Dr. Moss');
  await button('Save').click();
  await question(page).filter({ hasText: 'Glasses' }).waitFor();
  expect(answered(home)).toEqual(['POST /papers/vet/changes']);
  expect((await home.paper('vet')).sender).toBe('Dr. Moss');
});

test('Yes does not take a value that has just come', async () => {
  let changed = false;
  const home = await open({ between: async (_, path, next) => {
    if (!changed || path !== '/papers/vet') return;
    const paper = await (await next()).json();
    Object.assign(paper.fields.sender, { value: 'Another name', unsure: true });
    return Response.json(paper);
  } });
  const { page, button } = home;
  await home.visit('Unsure');
  await question(page).waitFor();
  await page.waitForTimeout(500);
  changed = true;
  await page.evaluate(() => {
    const asked = document.querySelector('.value-asked')!;
    new MutationObserver((_, watch) => {
      if (!asked.textContent?.includes('Another name')) return;
      watch.disconnect();
      document.querySelector<HTMLElement>('.decide .main')!.click();
    }).observe(asked, { subtree: true, childList: true, characterData: true });
    window.dispatchEvent(new Event('focus'));
  });
  await page.locator('.value-asked').filter({ hasText: 'Another name' }).waitFor();
  await page.waitForTimeout(500);
  expect(answered(home)).toEqual([]);
  await button('Yes').click();
  await expect.poll(() => answered(home).length).toBe(1);
});

test('on a phone held sideways, a failure in Unsure covers nothing and can be tried again', async () => {
  const home = await open({ width: 594, height: 368, between: async (_, path, next) => {
    if (path !== '/papers/vet') return;
    const reread: Reread = { state: 'failed', day, used: false, error: 'The monthly Claude budget has too little left for this paper.' };
    return Response.json({ ...await (await next()).json(), reread });
  } });
  await home.visit('Unsure');
  const again = (await home.button(read).boundingBox())!;
  const asked = (await question(home.page).boundingBox())!;
  expect(again.y + again.height).toBeLessThanOrEqual(asked.y);
  await reparseInline(home.page);
  await expect.poll(() => home.log.filter(line => line.endsWith('/reread')).length).toBe(1);
});

test('Reparse in the menu of a paper shows the try and cannot be started twice', async () => {
  let running = false;
  const home = await open({ width: 669, height: 867, between: async (_, path, next) => {
    if (path.endsWith('/reread')) {
      running = true;
      return Response.json({ state: 'running', day, used: false }, { status: 202 });
    }
    if (running && path === '/papers/warranty') return Response.json({ ...await (await next()).json(), reread: { state: 'running', day, used: false } });
  } });
  const { page, button } = home;
  await home.open('warranty');
  expect(await page.locator('.top').innerText()).toBe('');
  await button('Paper actions').click();
  const entry = page.locator('.arrange button.row').filter({ hasText: read });
  expect(await entry.innerText()).toContain('1 try');
  await entry.click();
  await button('Reparse?').click();
  await page.locator('.top').getByRole('progressbar', { name: 'Reparsing' }).waitFor();
  expect(await page.getByRole('dialog').count()).toBe(0);
  await button('Paper actions').click();
  expect(await entry.isDisabled()).toBe(true);
});
