import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import playwright, { type Page } from 'playwright-core';
import { createServer } from 'vite';
import { repairs } from './repairs.js';

if (process.argv[2] !== '--exercise' && !process.argv[2]?.endsWith('.html')) {
  const { pictures } = await import('./pictures.js');
  await pictures(process.argv.slice(2));
  process.exit(0);
}

const sizes = { closed: [382, 580], side: [594, 368], open: [669, 867], landscape: [951, 585], minimum: [1104, 720], desktop: [1280, 800] } as const;
const design = process.argv[2] === '--exercise' ? undefined : process.argv[2];
const out = '.data/shots';
const browser = await playwright.chromium.launch({ executablePath: process.env.CHROME ?? '/usr/local/bin/chromium' });
const errors: string[] = [];

function check(page: Page) {
  page.setDefaultTimeout(7000);
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', error => errors.push(error.message));
}

async function capture(page: Page, path: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].filter(img => {
      const rect = img.getBoundingClientRect();
      return rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
    }).map(img => {
      img.loading = 'eager';
      return img.decode();
    }));
    await new Promise(requestAnimationFrame);
    for (const el of document.querySelectorAll('html,.time,.paper,.check,.check-side,.dialog')) {
      if (el.scrollWidth > el.clientWidth + 1) throw new Error(`Overflow on ${el.className}: ${el.scrollWidth} > ${el.clientWidth}`);
    }
  });
  await page.screenshot({ path: `${out}/${path}.png`, animations: 'disabled', caret: 'hide' });
}

async function exercise(page: Page, prefix: string, wide: boolean) {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const search = page.getByRole('searchbox');
  const shot = (name: string) => capture(page, `${prefix}-${name}`);
  const open = async (id: string) => {
    const entry = page.locator(`[data-id="${id}"]`);
    await entry.evaluate(node => node.scrollIntoView({ block: 'start' }));
    await entry.locator('.over').waitFor();
    await entry.evaluate(node => node.scrollIntoView({ block: 'start' }));
    await entry.locator('.over').click({ position: { x: 72, y: 45 } });
    await page.locator('.paper h1').waitFor();
  };
  const back = () => button('Back').click();
  await page.locator('.today').waitFor();
  if (prefix.startsWith('closed')) assert.equal(await page.locator('.coming').count(), 2);
  await shot('home');
  await button(wide ? 'Add' : 'Scan').click();
  await page.locator('input[multiple]').setInputFiles({
    name: 'brio-2-manual.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\n%%EOF'),
  });
  await shot('1-add');
  await button('Close').click();
  await button('Discard 1 file').click();
  await page.locator('nav button').filter({ hasText: 'Unsure' }).click();
  await page.locator('.check .spot-pick').last().waitFor();
  await shot('2-unsure');
  await page.waitForTimeout(400);
  await page.locator('.check .spot-pick').last().click();
  await page.locator('.asking h2').filter({ hasText: 'Glasses' }).waitFor();
  await button('Undo').click();
  await page.locator('.asking h2').filter({ hasText: 'Dental' }).waitFor();
  await button('Timeline').click();
  assert.equal(await page.locator('nav .dot').count(), 0);
  await search.pressSequentially('the letter about the car from spring', { delay: 12 });
  assert.equal(await page.getByText('No such paper').count(), 0);
  await page.getByText('Almost', { exact: true }).waitFor();
  await shot('3-search');
  await button('Clear').click();
  await open('warranty');
  await shot('4-warranty');
  await back();
  await button('Library').click();
  await page.locator('.drawn').first().waitFor();
  await shot('5-library');
  await search.fill('washing machine filter');
  await search.press('Enter');
  await button('Page 118').waitFor();
  await shot('6-manual');
  await open('w-manual');
  await page.locator('.turn b').filter({ hasText: '43 /' }).waitFor();
  await page.locator('.paper .spot').first().waitFor();
  await shot('6-page');
  await back();
  await button('Clear').click();
  await button('Timeline').click();
  await open('groceries');
  await button('36 more').waitFor();
  await shot('7-receipt');
  await button('36 more').click();
  await button('Fewer').click();
  await page.locator('.bill .line').filter({ hasText: 'Lemons' }).click();
  await page.locator('.bill .spot').waitFor();
  await button('Yes').click();
  await button('37 more').waitFor();
  await button('Undo').click();
  await button('36 more').waitFor();
  await back();
  await open('hotel');
  await page.locator('.price .about').waitFor();
  await shot('8-hotel');
  await page.locator('.price .about').click();
  await page.getByText(/1 EUR =/).waitFor();
  await page.locator('.line').filter({ hasText: 'Not in the lines' }).click();
  await page.locator('.bill .spot').waitFor();
  await back();
  assert.deepEqual(errors, []);
}

async function comparison(width: number, height: number, prefix: string) {
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
  const items = [['home', ''], ['2-unsure', '2'], ['5-library', '5'], ['7-receipt', '7'], ['8-hotel', '8']];
  const pairs: string[] = [];
  for (const [name, hash] of items) {
    await page.goto(`${pathToFileURL(resolve(design!))}?${name}#${hash},bare`);
    await page.locator(hash === '2' ? '.asking' : hash === '5' ? '.library' : hash ? '.paper' : '.today').waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(0, 0);
    const before = await page.screenshot({ animations: 'disabled' });
    const after = await readFile(`${out}/${prefix}-light-${name}.png`);
    for (const image of [before, after]) pairs.push(`<img src="data:image/png;base64,${image.toString('base64')}">`);
  }
  await page.setViewportSize({ width: width * 2 + 36, height: 720 });
  await page.setContent(`<style>body{margin:12px;background:#283033;color:white;font:600 18px system-ui;display:grid;grid-template-columns:1fr 1fr;gap:12px}</style><span>Design D</span><span>Papers web</span>${pairs.join('')}`);
  await page.screenshot({ path: `${out}/${prefix}.png`, fullPage: true });
  await page.close();
}

try {
  await mkdir(out, { recursive: true });
  const demo = pathToFileURL(resolve('.data/papers.html')).href;
  for (const [name, [width, height]] of Object.entries(sizes)) {
    for (const colorScheme of ['light', 'dark'] as const) {
      const page = await browser.newPage({ viewport: { width, height }, colorScheme, reducedMotion: 'reduce', hasTouch: width < 1104 });
      check(page);
      try {
        await page.goto(demo);
        await exercise(page, `${name}-${colorScheme}`, width >= 1104);
        if (name === 'closed' || name === 'desktop') {
          await page.reload();
          await repairs(page, width >= 1104, scene => capture(page, `${name}-${colorScheme}-repair-${scene}`));
          assert.deepEqual(errors, []);
        }
        console.log(`${name} ${colorScheme}: eight moments`);
      } catch (error) {
        await page.screenshot({ path: `${out}/failure.png` });
        console.error(name, colorScheme, errors);
        throw error;
      } finally {
        await page.close();
      }
    }
    if (design && ['closed', 'desktop'].includes(name)) await comparison(width, height, name);
  }
  const server = await createServer({ server: { host: '127.0.0.1', port: 0 } });
  try {
    await server.listen();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    check(page);
    await page.goto(server.resolvedUrls!.local[0]!);
    await exercise(page, 'http', true);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.locator('input[multiple]').setInputFiles({
      name: 'brio-2-manual.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\n%%EOF'),
    });
    await page.locator('dialog .main').click();
    await page.locator('progress').first().waitFor();
    await page.locator('.paper h1').filter({ hasText: 'Espresso machine' }).waitFor();
    const download = page.waitForEvent('download');
    await page.getByText('Download original').click();
    assert.equal((await download).suggestedFilename(), 'brio-2-manual.pdf');
    assert.deepEqual(errors, []);
    console.log('HTTP: eight moments, upload and original');
    await page.close();
  } finally {
    await server.close();
  }
} finally {
  await browser.close();
}
