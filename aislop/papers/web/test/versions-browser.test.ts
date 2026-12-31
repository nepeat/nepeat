import { expect, test } from 'vitest';
import { browserTests, failure, type Home } from './browser.js';
import type { Catalog, Paper, Version } from '../src/shared/types.js';

const open = browserTests();
const sending = test.skipIf(process.env['BROWSER'] === 'webkit');

async function upload(home: Home, name: string, normal = false) {
  const { page, button } = home;
  if (normal) await button('Add').click();
  await page.locator(normal ? 'dialog input[multiple]' : '.digital-actions input').setInputFiles({
    name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.7\n% ${name}\n%%EOF`),
  });
  await page.locator('.upload .main').click();
  await page.locator('.compare dl').waitFor();
}

test('an empty receipt number can be added, searched and cleared', async () => {
  const home = await open();
  const { page, button, paper } = home;
  await home.open('groceries');
  await button('Add receipt number').click();
  await page.getByRole('textbox', { name: 'Receipt number' }).fill('0007-TEST');
  await button('Save').click();
  await page.locator('.facts').getByText('0007-TEST').waitFor();
  expect((await paper('groceries')).number).toBe('0007-TEST');
  await button('Back').click();
  await page.getByRole('searchbox').fill('0007-TEST');
  await page.locator('.results [data-id="groceries"] .over').click();
  await page.locator('.facts').getByText('0007-TEST').click();
  await button('No receipt number').click();
  await button('Add receipt number').waitFor();
  expect((await paper('groceries')).number).toBeUndefined();
});

sending('normal uploads suggest a matching paper but never join without confirmation', async () => {
  const home = await open({ between: (_, path) => path === '/redaction' ? Response.json({
    profile: 'local', revision: 1, rules: [{ kind: 'text', text: 'MW-2074', label: '', enabled: true }],
  }) : undefined });
  const { page, button, catalog, paper } = home;
  await home.redact();
  await upload(home, 'online.pdf', true);
  await page.locator('.compare .sheet .dust').last().waitFor();
  expect(await page.locator('.compare').innerText()).not.toContain('MW-2074');
  expect(await page.locator('.compare .different').count()).toBe(0);
  expect(await button('Join').isEnabled()).toBe(true);
  await button('Keep separate').click();
  expect((await paper('washer')).digital).toBeUndefined();
  expect((await catalog()).papers.filter(doc => doc.number === 'MW-2074')).toHaveLength(2);
  expect(home.log.filter(line => line.endsWith('/versions'))).toEqual(['POST /papers/washer/versions']);
});

sending('a paper scan uploaded second can keep the earlier digital file', async () => {
  const home = await open();
  await upload(home, 'online.pdf', true);
  await home.button('Swap paper and digital').click();
  await home.button('Join').click();
  await home.button('Digital').waitFor();
  const pair = (await home.catalog()).papers.find(doc => doc.digital === 'washer');
  expect(pair?.number).toBe('MW-2074');
});

sending('joining preserves the scan and switches the whole viewer, not corrections or inventory', async () => {
  const writes: Version[] = [];
  const home = await open({ width: 1280, height: 800, between: (_, path, __, body) => {
    if (path.endsWith('/versions')) writes.push(JSON.parse(String(body)));
  } });
  const { page, button, paper, catalog, log } = home;
  await home.open('washer');
  await upload(home, 'revised.pdf');
  expect(await page.locator('.different dt').allTextContents()).toEqual(['DateCheck', 'TotalCheck', 'ItemsCheck']);
  expect(await page.locator('.compare .scroll').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await button('Join anyway').click();
  await button('Digital').waitFor();
  const scan = await paper('washer');
  const digital = scan.digital!;
  expect(writes).toEqual([{ action: 'compare', digital }, { action: 'join', digital, token: expect.any(String), anyway: true }]);
  expect(scan).toMatchObject({ amount: 'USD749.00', title: 'Receipt, washing machine' });
  expect(await page.locator('.paper .price').innerText()).toBe('$749.00');
  expect((await catalog()).papers.some(doc => doc.id === digital)).toBe(false);
  const download = page.getByRole('link', { name: 'Download original' });
  await button('Page 2').waitFor();
  expect(await download.getAttribute('href')).toBe(`/api/v1/papers/${digital}/original`);
  await button('Page 1').click();
  await button('Text').click();
  await page.locator('.read-line').getByText('Revised receipt', { exact: true }).waitFor();
  await button('Find').click();
  await page.getByRole('searchbox', { name: 'Find in this paper' }).fill('Express');
  await expect.poll(() => log).toContain(`GET /papers/${digital}/pages?text=true`);
  await page.locator('.viewer [aria-label="Close"]').click();
  await button('Send to inventory').click();
  await page.getByText('Sent to inventory').waitFor();
  expect(log).toContain('POST /papers/washer/inventory');
  await button('Paper actions').click();
  expect(await page.locator('.arrange').getByText(/^(Split|Join)$/).count()).toBe(0);
  await button('Close').click();
  await page.locator('.facts').getByText('MW-2074').click();
  await button('Other').click();
  await page.getByRole('textbox', { name: 'Receipt number' }).fill('RE-0001');
  await button('Save').click();
  await page.locator('.facts').getByText('RE-0001').waitFor();
  expect(log).toContain('POST /papers/washer/changes');
  expect((await paper(digital)).number).toBe('MW-2074');
  await button('Paper').click();
  expect(await button('Page 2').count()).toBe(0);
  expect(await download.getAttribute('href')).toBe('/api/v1/papers/washer/original');
  await button('Remove digital').click();
  await button('Remove').click();
  await button('Upload digital').waitFor();
  expect(writes.at(-1)).toMatchObject({ action: 'remove', digital, revision: expect.any(String) });
  expect((await catalog()).papers.some(doc => doc.id === digital)).toBe(true);
});

sending('explicit replacement compares even an unclassified upload, checks freshness and keeps the previous file', async () => {
  const writes: Version[] = [];
  const home = await open({ between: (_, path, __, body) => {
    if (path.endsWith('/versions')) writes.push(JSON.parse(String(body)));
  } });
  const { page, button, paper, catalog } = home;
  await home.open('washer');
  await upload(home, 'online.pdf');
  await button('Join').click();
  await button('Replace digital').waitFor();
  const replace = (await paper('washer')).digital!;
  await upload(home, 'unclassified.pdf');
  expect(await page.locator('.compare').getByText('Missing').count()).toBeGreaterThan(1);
  await home.elsewhere('washer', { key: 'title', value: 'A newer title' });
  await button('Join anyway').click();
  await page.locator('.compare [role=alert]').waitFor();
  expect((await paper('washer')).digital).toBe(replace);
  await button('Try again').click();
  await button('Join anyway').click();
  await page.locator('.compare').waitFor({ state: 'detached' });
  const digital = (await paper('washer')).digital!;
  expect(digital).not.toBe(replace);
  expect(writes[1]).toEqual({ action: 'join', digital: replace, token: expect.any(String), anyway: false });
  expect(writes.slice(2).every(write => 'replace' in write && write.replace === replace && write.digital === digital)).toBe(true);
  expect((await catalog()).papers.some(p => p.id === replace)).toBe(true);
});

test('digital load failure keeps the paper available and never shows its pages under Digital', async () => {
  const home = await open({ between: async (_, path, next) => {
    if (path === '/papers/groceries') return Response.json({ ...await (await next()).json() as Paper, digital: 'missing' });
    if (path === '/papers/missing') return failure(404, 'Digital unavailable');
  } });
  await home.open('groceries');
  await home.page.getByText('Digital unavailable').waitFor();
  expect(await home.button('Page 1').count()).toBe(0);
  await home.button('Paper').click();
  await home.button('Page 2').waitFor();
});

test('the redacted picture and Text come from the selected version', async () => {
  const home = await open({ between: async (_, path, next) => {
    if (path === '/redaction') return Response.json({
      profile: 'local', revision: 1, rules: [{ kind: 'text', text: 'Oat milk', label: '', enabled: true }],
    });
    if (path === '/papers/washer') return Response.json({ ...await (await next()).json() as Paper, digital: 'groceries', digitalPages: 2 });
  } });
  const { page, button, log } = home;
  await home.redact();
  await home.open('washer');
  await page.locator('.leaves .dust').first().waitFor();
  await button('Page 1').click();
  await page.locator('.viewer .dust').first().waitFor();
  await button('Text').click();
  await page.locator('.read-line').first().waitFor();
  expect(await page.locator('.viewer').innerText()).not.toContain('Oat milk');
  expect(log).toContain('GET /papers/groceries/pages/1/layout?size=full');
  await button('Close').click();
  await button('Paper').click();
  await button('Page 1').click();
  await page.locator('.viewer img').first().waitFor();
  expect(log).toContain('GET /papers/washer/pages/1/layout?size=full');
});

test('search passages use digital page numbers and never mark the paper scan', async () => {
  const pair = { digital: 'groceries', digitalPages: 2 };
  const home = await open({ between: async (_, path, next) => {
    if (path === '/catalog') {
      const catalog = await (await next()).json() as Catalog;
      Object.assign(catalog.papers.find(p => p.id === 'washer')!, pair);
      return Response.json(catalog);
    }
    if (path === '/papers/washer') return Response.json({ ...await (await next()).json() as Paper, ...pair });
    if (path === '/search') return Response.json({
      understood: 'lemons', words: ['lemons'], almost: [],
      found: [{ id: 'washer', passages: [{ page: 2, text: 'Lemons', places: [{ page: 2, box: [.1, .2, .3, .4] }] }], lines: [] }],
    });
  } });
  const { page, button } = home;
  await page.getByRole('searchbox').fill('lemons');
  const entry = page.locator('.results [data-id="washer"]');
  expect(await entry.locator('img').getAttribute('src')).toContain('/groceries/pages/2?');
  await entry.locator('.over').click();
  await page.locator('.paper .leaves .spot').waitFor();
  expect(await page.locator('.leaves').evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
  await button('Page 2').click();
  await page.locator('.viewer .spot').waitFor();
  await button('Close').click();
  await button('Paper').click();
  expect(await page.locator('.leaves .spot').count()).toBe(0);
  expect(await page.locator('.leaves img').getAttribute('src')).toContain('/washer/pages/1?');
  await button('Digital').click();
  await page.locator('.leaves .spot').waitFor();
  await page.goto(new URL('/papers/washer?page=2', page.url()).href);
  await button('Page 2').waitFor();
  expect(await page.locator('.leaves').evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
});

sending('an unreadable scan can use a readable receipt but still offers its own download', async () => {
  const broken: Paper = { id: 'broken', title: 'Broken.pdf', kind: 'Unreadable', date: null, pages: 0, ready: 0,
    fields: {}, plain: false, unsure: [], revision: 'initial' };
  let paired = broken;
  const home = await open({ between: async (_, path, next, body) => {
    if (path === '/catalog') {
      const catalog = await (await next()).json() as Catalog;
      return Response.json({ ...catalog, papers: [paired, ...catalog.papers.filter(p => p.id !== paired.digital)] });
    }
    if (path === '/papers/broken') return Response.json(paired);
    if (path !== '/papers/broken/versions') return;
    const edit = JSON.parse(String(body)) as Version;
    const digital = await home.paper(edit.digital);
    if (edit.action === 'compare') return Response.json({ paper: broken, digital, differences: ['number', 'sender', 'date', 'amount', 'currency', 'lines'], token: 'accept' });
    if (edit.action !== 'join' || !edit.anyway) return failure(400);
    paired = { ...digital, id: 'broken', pages: 0, ready: 0, digital: digital.id, digitalPages: digital.pages };
    return new Response(null, { status: 204 });
  } });
  const { page, button, log } = home;
  await home.visit('Library');
  await home.open('broken');
  await upload(home, 'online.pdf');
  await button('Join anyway').click();
  await button('Page 2').waitFor();
  await page.locator('.facts').getByText('MW-2074').click();
  expect(await page.locator('.facts .pageview img').getAttribute('src')).toContain(`/${paired.digital}/pages/1?`);
  await button('Paper').click();
  await page.getByText('Could not read this file').waitFor();
  expect(await page.getByRole('link', { name: 'Download original' }).getAttribute('href')).toBe('/api/v1/papers/broken/original');
  expect(log.some(line => line.includes('/broken/pages'))).toBe(false);
});
