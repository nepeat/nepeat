import { expect, test } from 'vitest';
import type { Page } from 'playwright-core';
import { browserTests, failure } from './browser.js';

const open = browserTests();
const name = 'Morgan Example';
const saved = { profile: 'local', revision: 1, rules: [{ kind: 'name', enabled: true, label: 'Private', text: name }] };

async function protectedPage(page: Page) {
  const exposed = await page.evaluate(() => {
    const all = [...document.querySelectorAll('*')];
    return [document.title, document.body.textContent, ...all.flatMap(node => [...node.attributes].map(attr => attr.value)),
      ...[...document.querySelectorAll('textarea,input')].map(field => (field as HTMLInputElement).value)]
      .some(text => /morgan/i.test(text ?? ''));
  });
  expect(exposed).toBe(false);
}

test.each([[382, 580], [1280, 800]])('personal rules on a %i-wide screen stay out of the page and edits keep real values', async (width, height) => {
  const sent: string[] = [];
  const home = await open({ width, height, between: async (_, path, next, body) => {
    if (typeof body === 'string' && body.includes(name)) sent.push(path);
    if (path === '/catalog') {
      const catalog = await (await next()).json();
      for (const doc of catalog.papers) Object.assign(doc, { sender: name, title: name, summary: name });
      return Response.json(catalog);
    }
    if (path === '/papers/vet') {
      const doc = await (await next()).json();
      Object.assign(doc, { sender: name, title: name, summary: name, description: `**${name}**` });
      doc.fields.title.value = name;
      doc.fields.sender.value = name;
      doc.fields.sender.choices[0].value = 'EXAMPLE, MORGAN';
      doc.lines = doc.lines?.map((line: object) => ({ ...line, name }));
      return Response.json(doc);
    }
    if (path === '/search') return Response.json({
      understood: name, words: ['Morgan'], almost: [], found: [
        { id: 'vet', lines: [], passages: [{ page: 1, places: [], text: `Hello, ${name}` }] },
      ],
    });
  } });
  const { page, button } = home;
  await home.visit('Library');
  await button('Settings').click();
  await button('Show labels').click();
  expect(await page.locator('.settings .rows').innerText()).toContain('Credit card');
  await button('Hide labels').click();
  await button('Add rule').click();
  await button('Regular expression').click();
  const field = page.getByLabel('Regular expression', { exact: true });
  await field.fill('private[');
  expect(await button('Save').isDisabled()).toBe(true);
  expect(await page.locator('.settings [role=alert]').innerText()).not.toContain('private');
  await button('Name').click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Label (optional)').fill('Confidential');
  await page.getByLabel('Test line').fill(`From ${name}`);
  expect(await page.locator('.sample').innerText()).toContain('1 match');
  expect(await page.locator('.settings input[type=password]').count()).toBe(4);
  expect(sent).toEqual([]);
  await button('Save').click();
  await button('Add rule').waitFor();
  expect(await page.locator('.settings').innerText()).not.toContain('Confidential');
  expect(sent).toEqual(['/redaction']);
  await page.locator('.settings .preference input').check();
  await button('Close').click();
  await protectedPage(page);
  await home.visit('Timeline');
  await page.getByRole('searchbox').fill('vet');
  await page.getByRole('searchbox').press('Enter');
  await page.locator('.results .passage').waitFor();
  await protectedPage(page);
  await page.locator('.results .over').click({ position: { x: 72, y: 45 } });
  await page.locator('.paper .markdown .dust').waitFor();
  await protectedPage(page);
  await button('Edit description').click();
  await protectedPage(page);
  await button('Show original to edit').click();
  expect(await page.locator('#description').inputValue()).toBe(`**${name}**`);
  await button('Cancel').click();
  await page.locator('.paper h1 button').click();
  await button('Other').click();
  await protectedPage(page);
  await button('Show original to edit').click();
  expect(await page.locator('.writing input').inputValue()).toBe(name);
  await button('Save').click();
  await page.locator('.undo').waitFor();
  await page.locator('.paper .writing').waitFor({ state: 'detached' });
  expect(sent.at(-1)).toBe('/papers/vet/changes');
  await protectedPage(page);
  await button('Back').click();
  await home.visit('Unsure');
  await page.locator('.check .spot-pick').first().waitFor();
  if (width === 382) await button('Unsure papers').click();
  await page.locator('.review-list .dust').first().waitFor();
  await protectedPage(page);
  await page.reload();
  await page.locator('.check .spot-pick').first().waitFor();
  await protectedPage(page);
});

test('the dashboard, dated references and the open amount editor use the same rules', async () => {
  const home = await open({ between: async (_, path, next) => {
    if (path === '/redaction') return Response.json({ ...saved, rules: [...saved.rules,
      { kind: 'text', label: 'Amounts', text: '14.00', enabled: true }] });
    if (path === '/admin') {
      const dashboard = await (await next()).json();
      dashboard.people[0].email = name;
      return Response.json(dashboard);
    }
    if (path === '/catalog') {
      const catalog = await (await next()).json();
      const vet = catalog.papers.find((p: { id: string }) => p.id === 'vet');
      Object.assign(vet, { title: name, kind: 'Reference', date: '2025-05', unsure: ['amount'] });
      catalog.queue = [{ id: 'vet', key: 'amount' }];
      return Response.json(catalog);
    }
    if (path === '/papers/vet') {
      const doc = await (await next()).json();
      doc.date = '2025';
      doc.fields.amount = { state: 'missing', value: null, unsure: true, choices: [{ value: 'USD14.00', place: null }] };
      return Response.json(doc);
    }
  } });
  const { page } = home;
  await home.visit('Library');
  await page.locator('.account input').check();
  await page.locator('.library [data-id=vet] .dust').first().waitFor();
  await protectedPage(page);
  await home.visit('Unsure');
  await page.getByRole('textbox', { name: 'Amount' }).waitFor();
  await page.locator('.check .answers .dust').waitFor();
  expect(await page.locator('.check').innerText()).not.toContain('14.00');
  await page.goto(new URL('/admin', page.url()).href);
  await page.locator('.admin-people .dust').first().waitFor();
  await protectedPage(page);
});

test('no first paint before the rules; offline copy, sign out and missing settings', async () => {
  const home = await open();
  const { page } = home;
  await page.evaluate(() => localStorage.setItem('papers.redaction.local', 'on'));
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  home.between = async (_, path, next) => {
    if (path === '/redaction') { await wait; return Response.json(saved); }
    if (path === '/catalog') {
      const catalog = await (await next()).json();
      for (const paper of catalog.papers) paper.title = name;
      return Response.json(catalog);
    }
  };
  await page.reload();
  await page.getByText('Loading settings…').waitFor();
  expect(await page.locator('.desk').count()).toBe(0);
  release();
  await page.locator('.today').waitFor();
  await protectedPage(page);
  const between = home.between;
  home.between = (method, path, next, body) => path === '/redaction' ? 'lost' : between(method, path, next, body);
  await page.reload();
  await page.locator('.today').waitFor();
  await protectedPage(page);
  await page.evaluate(() => localStorage.removeItem('papers.rules'));
  await page.reload();
  await page.getByText('Could not load redaction settings.').waitFor();
  expect(await page.locator('.desk').count()).toBe(0);
  home.between = between;
  await home.button('Try again').click();
  await home.visit('Library');
  await page.context().route('**/auth/sign-out', route => route.fulfill({ status: 204 }));
  await page.context().route('**/auth/signed-out**', route => route.fulfill({ body: 'Signed out' }));
  await home.button('Sign out').click();
  await page.waitForURL('**/auth/signed-out**');
  expect(await page.evaluate(() => localStorage.getItem('papers.rules'))).toBeNull();
});

test('viewers wait for page geometry and only uncover one hit temporarily', async () => {
  const home = await open({ between: (_, path) => {
    if (path === '/redaction') return Response.json({ ...saved, rules: [{ kind: 'text', text: 'Oat milk', label: '', enabled: true }] });
    if (path.includes('/layout?size=full')) return failure(503);
  } });
  const { page } = home;
  await home.visit('Library');
  await page.locator('.account input').check();
  await home.visit('Timeline');
  await home.open('groceries');
  await page.locator('.paper .leaves .dust').first().waitFor();
  await page.locator('.paper .leaves button').first().click();
  await page.locator('.viewer').getByText('Page hidden').waitFor();
  expect(await page.locator('.viewer img').count()).toBe(0);
  await home.button('Close').click();
  home.between = undefined;
  await page.locator('.paper .leaves button').first().click();
  const cover = page.locator('.viewer .dust').first();
  await cover.click();
  await page.locator('.viewer .parting').waitFor();
  await page.locator('.viewer .parting').waitFor({ state: 'detached' });
  expect(await cover.isVisible()).toBe(true);
  expect(home.log.some(request => request.endsWith('/layout?size=full'))).toBe(true);
  const scan = await cover.getAttribute('style');
  await home.button('Original').click();
  await page.locator('.viewer img[alt^="Original"]').waitFor();
  expect(await cover.getAttribute('style')).not.toBe(scan);
  expect(await page.locator('.viewer a[download]').innerText()).toContain('Not redacted');
  expect(home.log.some(request => request.endsWith('/layout?size=full&original=true'))).toBe(true);
  await page.locator('.versions button').first().click();
  await page.locator('.viewer img[alt="Page 1"]').waitFor();
  expect(await cover.getAttribute('style')).toEqual(scan);
});

test('appearance and duration follow the person, not the active device switch', async () => {
  const home = await open();
  const { page, button } = home;
  await home.visit('Library');
  await button('Settings').click();
  await page.locator('.appearance').click();
  expect(await page.locator('.tuning .row:disabled').count()).toBe(5);
  await page.getByLabel('Gamification').uncheck();
  expect(await page.locator('.tuning small').count()).toBe(0);
  await page.locator('.tuning .row').filter({ hasText: 'Paws' }).click();
  await button('Next tap').click();
  await page.locator('.tune input').first().press('ArrowRight');
  await button('Save').click();
  await page.locator('.appearance').filter({ hasText: 'Paws' }).waitFor();
  await page.reload();
  await button('Settings').click();
  expect(await page.locator('.settings .preference input').isChecked()).toBe(false);
  await page.locator('.appearance').click();
  expect(await page.locator('.tuning .row[aria-pressed=true]').innerText()).toContain('Paws');
  expect(await page.locator('.tune output').first().innerText()).toBe('110%');
  expect(await button('Next tap').getAttribute('aria-pressed')).toBe('true');
  expect(await page.locator('.tuning canvas').count()).toBe(5);
  await page.getByLabel('Gamification').check();
  expect(await page.locator('.tuning .row[aria-pressed=true]').innerText()).toContain('Plain blur');
});

test('a level link unlocks all looks up to its level once, then offers immediate use', async () => {
  const { page, button } = await open();
  await page.goto(new URL('/unlock/15', page.url()).href);
  await button('Use Stardust').waitFor();
  expect(await page.locator('.unlock .appearance').count()).toBe(3);
  await button('Use Paws').click();
  await page.locator('.today').waitFor();
  await page.goto(new URL('/unlock/10', page.url()).href);
  await page.getByText('Already unlocked').waitFor();
  await button('Back to papers').click();
  await button('Library').click();
  await button('Settings').click();
  await page.locator('.appearance').filter({ hasText: 'Paws' }).click();
  expect(await page.locator('.tuning .row:disabled').count()).toBe(2);
});
