import type { Page } from 'playwright-core';
import type { Step } from '../../../binventory/dev/contact.js';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const ready = (page: Page) => page.locator('.today').waitFor();

async function open(page: Page, id: string) {
  const entry = page.locator(`[data-id="${id}"]`);
  await entry.evaluate(node => node.scrollIntoView({ block: 'start' }));
  await entry.locator('.over').waitFor();
  await entry.evaluate(node => node.scrollIntoView({ block: 'start' }));
  await entry.locator('.over').click({ position: { x: 72, y: 45 } });
  await page.locator('.paper h1').waitFor();
}

async function search(page: Page, text: string) {
  const field = page.getByRole('searchbox');
  await field.fill(text);
  await field.press('Enter');
}

async function manual(page: Page) {
  await search(page, 'washing machine filter');
  await button(page, 'Page 118').waitFor();
}

async function receipt(page: Page) {
  await open(page, 'groceries');
  await button(page, '36 more').waitFor();
}

const step = (name: string, show: (page: Page) => Promise<void>): Step => ({ name, path: '/', do: show });

export const tours: Record<string, Step[]> = {
  timeline: [step('home', ready)],
  add: [step('file', async page => {
    await button(page, page.viewportSize()!.width >= 1104 ? 'Add' : 'Scan').click();
    await page.locator('input[multiple]').setInputFiles({
      name: 'brio-2-manual.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\n%%EOF'),
    });
    await page.locator('dialog .main').waitFor();
  })],
  unsure: [step('question', async page => {
    await page.locator('nav button').filter({ hasText: 'Unsure' }).click();
    await page.locator('.check .spot-pick').last().waitFor();
  })],
  search: [
    step('letter', async page => {
      await search(page, 'the letter about the car from spring');
      await page.getByText('Almost', { exact: true }).waitFor();
    }),
    step('manual', manual),
  ],
  library: [step('shelves', async page => {
    await button(page, 'Library').click();
    await page.locator('.drawn').first().waitFor();
  })],
  reader: [
    step('warranty', page => open(page, 'warranty')),
    step('page', async page => {
      await manual(page);
      await open(page, 'w-manual');
      await page.locator('.turn b').filter({ hasText: '43 /' }).waitFor();
      await page.locator('.paper .spot').first().waitFor();
    }),
  ],
  receipt: [
    step('groceries', receipt),
    step('line', async page => {
      await receipt(page);
      await page.locator('.bill .line').filter({ hasText: 'Lemons' }).click();
      await page.locator('.bill .spot').waitFor();
    }),
    step('hotel', async page => {
      await open(page, 'hotel');
      await page.locator('.price .about').waitFor();
    }),
  ],
};

export const areas = {
  browse: { tours: ['timeline', 'library', 'search'], files: /\/(timeline|search|strip|library)\b/ },
  capture: { tours: ['add'], files: /\/(scan|uploads)\b/ },
  review: { tours: ['unsure', 'receipt'], files: /\/(decisions|bill|amount)\b/ },
  papers: { tours: ['reader', 'receipt'], files: /\/(paper|pages|artwork)\b/ },
};

export function affected(files: string[]) {
  const found = new Set<string>();
  for (const path of files) {
    if (!/^(src\/|dev\/(mock\/|standalone\.)|vite\.config\.)/.test(path)) continue;
    const matches = Object.entries(areas).filter(([, area]) => area.files.test(path));
    if (!matches.length) return ['all'];
    for (const [name] of matches) found.add(name);
  }
  return [...found];
}
