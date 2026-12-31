import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const origin = `http://127.0.0.1:${process.env.PAPERS_API_PORT ?? 17082}`;
const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  const page = await browser.newPage({ viewport: { width: 382, height: 580 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10_000);
  async function upload() {
    await page.goto(origin);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.locator('input[multiple]').setInputFiles('crates/papers/tests/papers/rent-letter.pdf');
    await page.locator('.upload .main').click();
    await page.locator('.paper h1').filter({ hasText: 'Rent' }).waitFor({ timeout: 25_000 });
    return page.url();
  }
  const paper = await upload();
  assert.match(paper, /\/papers\/\d+$/);
  assert.equal(await upload(), paper);
  await page.getByText('Already here', { exact: true }).waitFor();
  await page.goto(origin);
  const search = page.getByRole('searchbox', { name: 'Find a paper' });
  await search.fill('alderf');
  await page.locator('.results [data-id] .over').first().click({ position: { x: 32, y: 32 } });
  await page.waitForURL(paper);
  const catalog = await page.request.get(`${origin}/api/v1/catalog`);
  assert.equal((await catalog.json()).papers.length, 1);
  const unchanged = await page.request.get(catalog.url(), { headers: { 'If-None-Match': catalog.headers().etag } });
  assert.equal(unchanged.status(), 304);
} finally {
  await browser.close();
}
