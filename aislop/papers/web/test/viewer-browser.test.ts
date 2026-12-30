import { expect, test } from 'vitest';
import type { Page } from 'playwright-core';
import { browserTests, failure, type Home } from './browser.js';

const open = browserTests();
const title = (page: Page) => page.locator('.viewer').getAttribute('aria-label');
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
  await column.evaluate(node => { node.scrollTop = document.querySelector<HTMLElement>('.leaf[data-page="2"]')!.offsetTop + 5; });
  await expect.poll(() => title(page)).toBe('Page 2 of 212');
  await button('Next').click();
  await expect.poll(() => title(page)).toBe('Page 3 of 212');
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
  const texts = await lines.allTextContents();
  const [from, to, leaf] = await Promise.all([lines.nth(3), lines.nth(5), page.locator('.leaf[data-page="2"]')].map(place => place.boundingBox()));
  await page.mouse.move(from!.x + 1, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, { steps: 5 });
  await page.mouse.move(leaf!.x + leaf!.width - 10, to!.y + to!.height / 2, { steps: 5 });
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
  await page.locator('.account input').check();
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
