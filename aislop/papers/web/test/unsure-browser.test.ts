import { expect, test } from 'vitest';
import { answered, browserTests, question } from './browser.js';
import type { Catalog, Paper, Reread } from '../src/shared/types.js';

const open = browserTests();
const read = 'Read again with Sonnet';

async function amount(outcome: 'amount' | 'title' | 'unchanged' | 'failed', missing = true) {
  let started = false;
  let finished = false;
  let moved = false;
  const day = '2026-12-28';
  const result: Reread = outcome === 'failed' ? { state: 'failed', day, used: false, error: 'Not available' } :
    { state: 'done', day, used: true, changes: outcome === 'amount' ? ['Amount: USD12.50'] : outcome === 'title' ? ['Title'] : [] };
  const home = await open({ between: async (_, path, next) => {
    if (path === '/papers/vet/reread') {
      started = true;
      return Response.json({ state: 'running', day, used: false }, { status: 202 });
    }
    if (path === '/papers/vet/changes') moved = true;
    if (path === '/catalog') {
      const catalog: Catalog = await (await next()).json();
      const vet = catalog.papers.find(p => p.id === 'vet')!;
      vet.unsure = moved || (finished && outcome === 'amount') ? [] : ['amount'];
      catalog.queue = catalog.queue.filter(q => q.id !== 'vet');
      if (vet.unsure.length) catalog.queue.unshift({ id: 'vet', key: 'amount' });
      return Response.json(catalog);
    }
    if (path !== '/papers/vet') return;
    const paper: Paper = await (await next()).json();
    if (started) {
      finished = true;
      paper.reread = result;
      if (outcome === 'title') paper.title = 'New title';
    }
    if (missing || (started && outcome === 'title')) {
      delete paper.amount;
      paper.fields.amount = { state: 'missing', sure: 0, corrected: false, unsure: true, place: null, value: null,
        choices: [{ value: 'USD14.00', place: null }] };
    }
    return Response.json(paper);
  } });
  await home.visit('Unsure');
  await question(home.page).waitFor();
  return home;
}

test.each(['amount', 'title', 'unchanged', 'failed'] as const)('Sonnet: %s while reviewing an amount', async outcome => {
  const home = await amount(outcome);
  const { page, button } = home;
  await button(read).click();
  if (outcome === 'amount') {
    await question(page).filter({ hasText: 'Glasses' }).waitFor();
    expect(await page.locator('.reread-notice').innerText()).toContain('Amount: USD12.50');
    return;
  }
  await page.locator('.check .result').waitFor();
  if (outcome === 'title') await question(page).filter({ hasText: 'New title' }).waitFor();
  if (outcome === 'failed') await button('Try Sonnet again').waitFor();
  const input = page.getByRole('textbox', { name: 'Amount' });
  expect(await input.isVisible()).toBe(true);
  expect(await input.evaluate(node => node === document.activeElement)).toBe(false);
  expect(await button('Save').isVisible()).toBe(true);
  expect(await page.locator('.decide .main').innerText()).toBe('Skip');
  if (outcome === 'title') {
    await input.fill('16.50');
    await button('Save').click();
  } else if (outcome === 'unchanged') await page.locator('.answers button').filter({ hasText: '14.00' }).click();
  else await button('Skip').click();
  await question(page).filter({ hasText: 'Glasses' }).waitFor();
  expect(answered(home)).toHaveLength(1);
  if (outcome !== 'failed') expect((await home.paper('vet')).amount).toBe(outcome === 'title' ? 'USD16.50' : 'USD14.00');
});

test('the editor already open when an amount goes missing keeps the draft', async () => {
  const { page, button } = await amount('title', false);
  await button(read).click();
  await button('Other').click();
  const input = page.getByRole('textbox', { name: 'Amount' });
  await input.fill('17.89');
  await question(page).filter({ hasText: 'New title' }).waitFor();
  expect(await input.inputValue()).toBe('17.89');
});

test('moving on before Sonnet finishes does not pull the reader back', async () => {
  const { page, button } = await amount('title');
  await page.waitForTimeout(400);
  await button(read).click();
  await button('Skip').click();
  await question(page).filter({ hasText: 'Glasses' }).waitFor();
  await page.locator('.reread-notice').filter({ hasText: 'Title' }).waitFor();
  expect(await question(page).innerText()).toContain('Glasses');
});
