import { expect, test } from 'vitest';
import type { Page } from 'playwright-core';
import { browserTests, failure, type Home } from './browser.js';

const open = browserTests();
const title = (page: Page) => page.locator('.viewer').getAttribute('aria-label');

test('closing the viewer keeps the last page found in the strip', async () => {
  const { page, button } = await open();
  await page.getByRole('searchbox').fill('washing machine filter');
  await page.locator('.results [data-id="w-manual"] .over').click();
  await button('Page 43').click();
  await button('Find').click();
  await page.getByRole('searchbox', { name: 'Find in this paper' }).fill('E18');
  await page.locator('.leaf[data-page="43"] .hit.now').first().waitFor();
  await button('Next hit').click();
  await page.locator('.leaf[data-page="118"] .hit.now').first().waitFor();
  await button('Close').click();
  await page.locator('.viewer').waitFor({ state: 'detached' });
  expect(await page.locator('.turn b').innerText()).toBe('118 / 212');
});

test('the page strip takes one Tab and moves by arrow keys', async () => {
  const { page, button } = await open({ width: 1280, height: 800 });
  await page.goto(`${page.url()}papers/w-manual?page=43`);
  await button('Page 43').focus();
  await page.keyboard.press('Tab');
  const focus = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  expect(await focus()).toBe('Page');
  await page.keyboard.press('Shift+Tab');
  expect(await focus()).toBe('Page 43');
  await page.keyboard.press('ArrowRight');
  expect(await focus()).toBe('Page 44');
  await page.keyboard.press('ArrowLeft');
  expect(await focus()).toBe('Page 43');
});
const pictures = (home: Home) => home.log.filter(line => /\/pages\/\d+\?size=full/.test(line)).map(line => Number(/pages\/(\d+)/.exec(line)![1]));

async function manual(home: Home) {
  await home.visit('Library');
  await home.page.locator('[data-id="w-manual"] .over').first().click();
  await home.button('Page 1').click();
  await home.page.locator('.leaf[data-page="1"] .page-text').waitFor();
}

test.each([[382, 580], [1280, 800]])('a long manual is one column that loads only what is near (%i wide)', async (width, height) => {
  const home = await open({ width, height });
  const { page, button } = home;
  await manual(home);
  expect(await title(page)).toBe('Page 1 of 212');
  expect(Math.max(...pictures(home))).toBeLessThanOrEqual(4);
  const column = page.locator('.viewer .preview');
  await column.evaluate(node => new Promise<void>(resolve => {
    node.addEventListener('scroll', () => resolve(), { once: true });
    node.scrollTop = document.querySelector<HTMLElement>('.leaf[data-page="2"]')!.offsetTop + 5;
  }));
  await expect.poll(() => title(page)).toBe('Page 2 of 212');
  await button('Next').click();
  await expect.poll(() => title(page)).toBe('Page 3 of 212');
  await expect.poll(() => pictures(home)).toContain(4);
  const slider = page.getByRole('slider', { name: 'Go to page' });
  const before = pictures(home).length;
  await slider.evaluate((input: HTMLInputElement) => {
    for (let n = 10; n <= 118; n += 4) {
      input.value = String(n);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await page.locator('.leaf[data-page="118"] .page-text').waitFor();
  expect(await title(page)).toBe('Page 118 of 212');
  expect(pictures(home).slice(before).filter(n => n < 116)).toEqual([]);
  expect(await page.locator('.leaf').count()).toBeLessThanOrEqual(6);
  expect(await page.locator('.leaf[data-page="118"]').evaluate(node =>
    Math.abs(node.getBoundingClientRect().top - node.closest('.preview')!.getBoundingClientRect().top))).toBeLessThan(2);
  await page.setViewportSize({ width: 700, height: 600 });
  await expect.poll(() => page.locator('.leaf[data-page="118"]').evaluate(node =>
    Math.abs(node.getBoundingClientRect().top - node.closest('.preview')!.getBoundingClientRect().top))).toBeLessThan(2);
  await slider.press('End');
  await expect.poll(() => title(page)).toBe('Page 212 of 212');
  expect(await button('Next').isDisabled()).toBe(true);
});

test('text is selected along the lines, also between them, and copied with line breaks', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page, button } = home;
  await home.visit('Library');
  await page.locator('[data-id="w-manual"] .over').first().click();
  await button('Page 2').click();
  const lines = page.locator('.leaf[data-page="2"] .page-text > div:not(.page-text-end)');
  await lines.first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await lines.nth(3).hover({ trial: true });
  const texts = await lines.allTextContents();
  const [from, to, leaf] = await Promise.all([lines.nth(3), lines.nth(5), page.locator('.leaf[data-page="2"]')].map(place => place.boundingBox()));
  await page.mouse.move(from!.x + 1, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, { steps: 5 });
  // The page hears of a selection a moment later, and no hand is as fast as this mouse.
  await page.locator('.page-text-end.selecting').waitFor({ state: 'attached' });
  await page.mouse.move(leaf!.x + leaf!.width - 10, to!.y + to!.height / 2, { steps: 5 });
  await expect.poll(() => page.evaluate(() => getSelection()!.toString().trim())).toBe(texts.slice(3, 6).join('\n'));
  await page.mouse.up();
  const selected = await page.evaluate(() => getSelection()!.toString());
  expect(selected.trim()).toBe(texts.slice(3, 6).join('\n'));
  expect(home.log.filter(line => line.includes('/layout')).every(line => line.endsWith('&image=false'))).toBe(true);
  await page.locator('.viewer .preview').evaluate(node => { node.scrollTop = 60_000; });
  await expect.poll(() => title(page)).not.toBe('Page 2 of 212');
  expect(await page.evaluate(() => getSelection()!.toString())).toBe(selected);
});

test('find counts and marks hits, also on pages that were never loaded', async () => {
  const home = await open();
  const { page, button } = home;
  await manual(home);
  const pages = await page.evaluate(async () => (await fetch('/api/v1/papers/w-manual/pages?text=true')).json()) as { lines: string[] }[];
  const all = pages.flatMap(({ lines }, i) => Array.from(lines.join(' ').matchAll(/e18/gi), () => i + 1));
  expect(all.length).toBeGreaterThan(2);
  await page.keyboard.press('Control+f');
  const field = page.getByRole('searchbox', { name: 'Find in this paper' });
  expect(await field.evaluate(node => node === document.activeElement)).toBe(true);
  await field.fill('E18');
  const count = page.locator('.find output');
  const now = page.locator('.hit.now');
  const at = async (i: number) => {
    await expect.poll(() => count.innerText()).toBe(`${i + 1} / ${all.length}`);
    await expect.poll(() => now.first().evaluate(node => Number(node.closest<HTMLElement>('.leaf')!.dataset['page']))).toBe(all[i]);
    await expect.poll(() => now.first().evaluate(node => {
      const view = node.closest('.preview')!.getBoundingClientRect(), { top, bottom } = node.getBoundingClientRect();
      return top >= view.top && bottom <= view.bottom;
    })).toBe(true);
  };
  await at(0);
  expect(await title(page)).toBe(`Page ${all[0]} of 212`);
  for (let i = 1; i < all.length; i++) {
    await field.press('Enter');
    await at(i);
  }
  await button('Next hit').click();
  await at(0);
  await field.press('Shift+Enter');
  await at(all.length - 1);
  await field.fill('no such words');
  await expect.poll(() => count.innerText()).toBe('0');
  expect(await page.locator('.hit').count()).toBe(0);
  await field.press('Escape');
  await field.waitFor({ state: 'detached' });
  expect(await page.locator('.viewer').count()).toBe(1);
  await page.keyboard.press('Escape');
  await page.locator('.viewer').waitFor({ state: 'detached' });
});

test('covered text cannot be found, selected or read in the text layer', async () => {
  const rules = [{ kind: 'text', text: 'Oat milk', label: '', enabled: true }, { kind: 'text', text: 'Mustard', label: '', enabled: true, replacement: 'Fruit' }];
  const home = await open({ between: (_, path) => path === '/redaction' ?
    Response.json({ profile: 'local', revision: 1, rules }) : undefined });
  const { page, button } = home;
  await home.visit('Library');
  await home.redact();
  await home.visit('Timeline');
  await home.open('groceries');
  await page.locator('.paper .leaves button').first().click();
  await page.locator('.leaf[data-page="1"] .page-text').waitFor();
  const read = await page.locator('.page-text').first().evaluate(node => node.textContent!);
  expect(read).toContain('████');
  expect(read).toContain('Fruit');
  expect(await page.locator('.viewer').evaluate(node => /oat milk|mustard/i.test(node.outerHTML))).toBe(false);
  await page.locator('.page-text').first().evaluate(node => getSelection()!.selectAllChildren(node));
  expect(await page.evaluate(() => getSelection()!.toString())).not.toMatch(/oat milk|mustard/i);
  await button('Find').click();
  const field = page.getByRole('searchbox', { name: 'Find in this paper' });
  const count = page.locator('.find output');
  for (const [query, hits] of [['oat milk', false], ['milk', false], ['mustard', false], ['fruit', true]] as const) {
    await field.fill(query);
    await expect.poll(() => count.innerText()).toMatch(hits ? /^1 \/ \d+$/ : /^0$/);
  }
});

test('the original photo stays on its page while the others are read, and a hit leads back to the scan', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('groceries');
  await button('Page 1').click();
  await button('Original').click();
  await page.locator('.leaf[data-page="1"] img[alt="Original photo 1"]').waitFor();
  expect(await page.locator('.leaf[data-page="1"] .page-text').count()).toBe(0);
  await button('Next').click();
  await expect.poll(() => title(page)).toBe('Page 2 of 2');
  expect(await page.locator('.leaf[data-page="2"] img').getAttribute('alt')).toBe('Page 2');
  await button('Previous').click();
  expect(await button('Original').getAttribute('aria-pressed')).toBe('true');
  await button('Find').click();
  await page.getByRole('searchbox', { name: 'Find in this paper' }).fill('Fennimore');
  await page.locator('.leaf[data-page="1"] .hit.now').waitFor();
  expect(await button('Original').getAttribute('aria-pressed')).toBe('false');
});

test('a page that is not read yet says so, and has its text once it is', async () => {
  let ready = 1;
  const home = await open({ between: async (_, path, next) => {
    if (path === '/catalog' || path === '/papers/vet') {
      const answer = await (await next()).json();
      for (const doc of answer.papers ?? [answer]) if (doc.id === 'vet') doc.ready = ready;
      return Response.json(answer);
    }
    if (ready === 1 && path.startsWith('/papers/vet/pages/2')) return failure(503);
    if (ready === 1 && path === '/papers/vet/pages') return Response.json([{ ratio: 850 / 1100 }, null]);
  } });
  const { page, button } = home;
  await home.open('vet');
  await button('Page 1').click();
  await page.locator('.leaf[data-page="1"] .page-text').waitFor();
  await button('Next').click();
  await page.locator('.leaf[data-page="2"]').getByText('Not read yet').waitFor();
  ready = 2;
  await expect.poll(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    return page.locator('.leaf[data-page="2"] .page-text').count();
  }, { interval: 300, timeout: 8000 }).toBe(1);
});

test('copying under redaction takes the text only, and a new rule holds at once', async () => {
  const rule = (text: string) => ({ kind: 'text', text, label: '', enabled: true });
  const home = await open({ between: (_, path) => path === '/redaction' ?
    Response.json({ profile: 'local', revision: 1, rules: [rule('Oat milk'), { ...rule('Yeast'), replacement: 'Cabbage' }] }) : undefined });
  const { page, button } = home;
  await home.visit('Library');
  await home.redact();
  await home.visit('Timeline');
  await home.open('groceries');
  await button('Page 1').click();
  await page.locator('.leaf[data-page="2"] .page-text').waitFor();
  const copied = await page.evaluate(() => {
    getSelection()!.selectAllChildren(document.querySelector('.column')!);
    const data = new DataTransfer();
    const wasFree = document.querySelector('.column')!.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
    return { wasFree, types: [...data.types], text: data.getData('text/plain') };
  });
  expect(copied.wasFree).toBe(false);
  expect(copied.types).toEqual(['text/plain']);
  expect(copied.text).toContain('████');
  expect(copied.text).not.toMatch(/oat milk|yeast/i);
  expect(copied.text.match(/Cabbage/g)).toHaveLength(1);
  await button('Find').click();
  await page.getByRole('searchbox', { name: 'Find in this paper' }).fill('Mustard');
  await expect.poll(() => page.locator('.find output').innerText()).toBe('1 / 1');
  expect(home.log.some(line => line.endsWith('/layout?size=full&image=false'))).toBe(false);
  await page.evaluate(settings => {
    const states: boolean[] = [];
    Object.assign(window, { states });
    new MutationObserver(() => states.push(/mustard/i.test(document.querySelector('.viewer .column')!.textContent!)))
      .observe(document.querySelector('.viewer')!, { subtree: true, childList: true, characterData: true });
    localStorage.setItem('papers.rules', JSON.stringify(settings));
    window.dispatchEvent(new StorageEvent('storage', { key: 'papers.rules', newValue: JSON.stringify(settings) }));
  }, { profile: 'local', revision: 2, rules: [rule('Oat milk'), rule('Mustard')] });
  await expect.poll(() => page.evaluate(() => /mustard/i.test(document.querySelector('.viewer .column')!.textContent!))).toBe(false);
  expect(await page.evaluate(() => (window as unknown as { states: boolean[] }).states.includes(true))).toBe(false);
  await expect.poll(() => page.locator('.find output').innerText()).toBe('0');
});

test('a selection keeps its page but not all those between it and the view', async () => {
  const home = await open();
  const { page } = home;
  await manual(home);
  await page.locator('.leaf[data-page="1"] .page-text').evaluate(node => getSelection()!.selectAllChildren(node.firstElementChild!));
  const selected = await page.evaluate(() => String(getSelection()));
  expect(selected).not.toBe('');
  await page.locator('.viewer .preview').evaluate(node => { node.scrollTop = 40_000; });
  await expect.poll(() => page.locator('.leaf').count()).toBeLessThanOrEqual(7);
  expect(await page.locator('.leaf[data-page="1"]').count()).toBe(1);
  expect(await page.evaluate(() => String(getSelection()))).toBe(selected);
});

test('the last page is still the one in view after the phone is turned', async () => {
  const home = await open({ width: 375, height: 915 });
  const { page } = home;
  await manual(home);
  await page.getByRole('slider', { name: 'Go to page' }).press('End');
  await expect.poll(() => title(page)).toBe('Page 212 of 212');
  await page.setViewportSize({ width: 1300, height: 750 });
  await expect.poll(() => page.locator('.leaf[data-page="212"]').evaluate(node =>
    node.getBoundingClientRect().top - node.closest('.preview')!.getBoundingClientRect().top), { timeout: 8000 }).toBeLessThan(2);
  expect(await title(page)).toBe('Page 212 of 212');
});

test('a hit that comes late does not take the page away, and Enter waits for the new words', async () => {
  let release = () => {};
  const late = new Promise<void>(resolve => { release = resolve; });
  const home = await open({ between: async (_, path, next) => {
    if (!path.startsWith('/papers/w-manual/pages/43/layout')) return;
    const answer = await next();
    await late;
    return answer;
  } });
  const { page, button } = home;
  await manual(home);
  await button('Find').click();
  const field = page.getByRole('searchbox', { name: 'Find in this paper' });
  const count = page.locator('.find output');
  await field.fill('E18');
  await expect.poll(() => count.innerText()).toMatch(/^1 \/ \d/);
  await page.getByRole('slider', { name: 'Go to page' }).evaluate((input: HTMLInputElement) => {
    input.value = '20';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.locator('.leaf[data-page="20"] .page-text').waitFor();
  release();
  await page.waitForTimeout(300);
  expect(await title(page)).toBe('Page 20 of 212');
  await field.fill('nothing like this');
  await field.press('Enter');
  await expect.poll(() => count.innerText()).toBe('0');
  expect(await title(page)).toBe('Page 20 of 212');
});

test('results that come late do not take the page away either, nor does a hit of the words before', async () => {
  let release = () => {}, letGo = () => {};
  const late = new Promise<void>(resolve => { release = resolve; });
  const hit = new Promise<void>(resolve => { letGo = resolve; });
  const home = await open({ between: async (_, path, next) => {
    const answer = await next();
    if (path.endsWith('/pages?text=true')) await late;
    if (path.startsWith('/papers/w-manual/pages/43/layout')) await hit;
    return answer;
  } });
  const { page, button } = home;
  await manual(home);
  await button('Find').click();
  const field = page.getByRole('searchbox', { name: 'Find in this paper' });
  const count = page.locator('.find output');
  await field.fill('E18');
  await button('Next').click();
  await expect.poll(() => title(page)).toBe('Page 2 of 212');
  release();
  await expect.poll(() => count.innerText()).toMatch(/^1 \/ \d/);
  expect(await title(page)).toBe('Page 2 of 212');
  await field.fill('drain pump');
  await expect.poll(() => count.innerText()).toMatch(/^1 \/ \d/);
  await field.fill('no such words');
  letGo();
  await expect.poll(() => count.innerText()).toBe('0');
  await page.waitForTimeout(200);
  expect(await title(page)).toBe('Page 2 of 212');
});

test('a rule that covers what was found ends the jump to it', async () => {
  let release = () => {};
  const late = new Promise<void>(resolve => { release = resolve; });
  const rule = (text: string) => ({ kind: 'text', text, label: '', enabled: true });
  const home = await open({ between: async (_, path, next) => {
    if (path === '/redaction') return Response.json({ profile: 'local', revision: 1, rules: [rule('Nobody')] });
    const answer = await next();
    if (path.startsWith('/papers/w-manual/pages/43/layout') && path.endsWith('&image=false')) await late;
    return answer;
  } });
  const { page, button } = home;
  await home.visit('Library');
  await home.redact();
  await page.locator('[data-id="w-manual"] .over').first().click();
  await button('Page 1').click();
  await button('Find').click();
  await page.getByRole('searchbox', { name: 'Find in this paper' }).fill('E18');
  const count = page.locator('.find output');
  await expect.poll(() => count.innerText()).toMatch(/^1 \/ \d/);
  await page.evaluate(settings => {
    localStorage.setItem('papers.rules', JSON.stringify(settings));
    window.dispatchEvent(new StorageEvent('storage', { key: 'papers.rules', newValue: JSON.stringify(settings) }));
  }, { profile: 'local', revision: 2, rules: [rule('E18')] });
  release();
  await expect.poll(() => count.innerText()).toBe('0');
  await page.waitForTimeout(200);
  expect(await title(page)).toBe('Page 1 of 212');
});

test('a scan that fails does not hold back its photo or the next page', async () => {
  const home = await open({ between: (_, path) => path === '/papers/groceries/pages/1?size=full' ? failure(503) : undefined });
  const { page, button } = home;
  await home.open('groceries');
  await button('Page 1').click();
  await page.locator('.leaf[data-page="1"]').getByText('Page unavailable').waitFor();
  await page.locator('.leaf[data-page="2"] img').waitFor();
  await button('Original').click();
  await page.locator('.leaf[data-page="1"] img[alt="Original photo 1"]').waitFor();
});

test('text that did not come the first time comes with the search', async () => {
  let failed = 0;
  const home = await open({ between: (_, path) => path.startsWith('/papers/groceries/pages/1/layout') && !failed++ ? failure(503) : undefined });
  const { page, button } = home;
  await home.open('groceries');
  await button('Page 1').click();
  await page.locator('.leaf[data-page="2"] .page-text').waitFor();
  await expect.poll(() => failed).toBe(1);
  await button('Find').click();
  await page.getByRole('searchbox', { name: 'Find in this paper' }).fill('Fennimore');
  await page.locator('.leaf[data-page="1"] .hit.now').waitFor();
  await page.locator('.leaf[data-page="1"] .page-text').waitFor();
});

test('with redaction on, a page that is not read shows its picture and does not hold back the others', async () => {
  const home = await open({ between: async (_, path, next) => {
    if (path === '/redaction') return Response.json({ profile: 'local', revision: 1, rules: [{ kind: 'text', text: 'Biscuit', label: '', enabled: true }] });
    if (path !== '/catalog' && path !== '/papers/vet') return;
    const answer = await (await next()).json();
    for (const doc of answer.papers ?? [answer]) if (doc.id === 'vet') doc.ready = 1;
    return Response.json(answer);
  } });
  const { page, button } = home;
  await home.visit('Library');
  await home.redact();
  await home.visit('Timeline');
  await home.open('vet');
  await button('Page 2').click();
  await page.locator('.leaf[data-page="2"]').locator('img').waitFor();
  await page.locator('.leaf[data-page="1"] .page-text').waitFor();
});
