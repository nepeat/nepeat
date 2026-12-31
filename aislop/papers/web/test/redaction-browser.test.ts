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
  if (width < 1104) await home.visit('More');
  await button('Settings').click();
  expect(await page.locator('.settings .rows').innerText()).toContain('Credit card');
  await button('Add rule').click();
  await button('Regular expression').click();
  const field = page.getByLabel('Regular expression RE2', { exact: true });
  await field.fill('private[');
  expect(await button('Save').isDisabled()).toBe(true);
  expect(await page.locator('.settings [role=alert]').innerText()).not.toContain('private');
  await button('Name').click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Label', { exact: true }).fill('Confidential');
  await page.getByLabel('Test line').fill(`From ${name}`);
  expect(await page.locator('.sample').innerText()).toContain('1 match');
  expect(await page.locator('.sample p').innerText()).toBe(`From ${name}`);
  expect(sent).toEqual([]);
  await button('Save').click();
  await button('Add rule').waitFor();
  expect(await page.locator('.settings .rows').innerText()).toContain('Confidential');
  expect(await page.locator('.settings').innerText()).not.toContain(name);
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
  const description = page.getByRole('textbox', { name: 'Description' });
  expect(await description.count()).toBe(0);
  await button('Show original to edit').click();
  expect(await description.innerText()).toBe(`**${name}**`);
  await button('Cancel').click();
  await protectedPage(page);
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
  await home.redact();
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
  await home.visit('More');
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
  await home.redact();
  await home.visit('Timeline');
  await home.open('groceries');
  await page.locator('.paper .leaves .dust').first().waitFor();
  await page.locator('.paper .leaves button').first().click();
  await page.locator('.viewer').getByText('Page unavailable').first().waitFor();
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

test('Original shows the upload while its own positions are pending, then covers only the match', async () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  const home = await open({ between: async (_, path) => {
    if (path === '/redaction') return Response.json({ ...saved, rules: [{ kind: 'text', text: 'Oat milk', label: '', enabled: true }] });
    if (path.endsWith('/layout?size=full&original=true')) await promise;
  } });
  const { page, button } = home;
  await home.redact();
  await home.visit('Timeline');
  await home.open('groceries');
  await button('Page 1').click();
  const leaf = page.locator('.viewer .leaf[aria-current]');
  const scan = await leaf.locator('.dust').first().getAttribute('style');
  await button('Original').click();
  const photo = leaf.getByAltText('Original photo 1');
  const notice = page.getByText('Original not redacted', { exact: true });
  try {
    await expect.poll(() => photo.evaluateAll(images => (images[0] as HTMLImageElement | undefined)?.naturalWidth ?? 0)).toBeGreaterThan(0);
    await notice.waitFor();
    expect(await leaf.locator('.dust').count()).toBe(0);
  } finally {
    resolve();
  }
  await notice.waitFor({ state: 'hidden' });
  expect(await leaf.locator('.dust').first().getAttribute('style')).not.toBe(scan);
  expect(await leaf.locator('.dust').count()).toBe(1);
});

test('Original keeps the upload during a refetch and its warning while part of the page is visible', async () => {
  let requests = 0;
  const home = await open({ between: (_, path) => {
    if (path === '/redaction') return Response.json(saved);
    if (path.endsWith('/layout?size=full&original=true')) return ++requests === 1 ? failure(503) : 'none';
  } });
  const { page, button } = home;
  await home.redact();
  await home.visit('Timeline');
  await home.open('groceries');
  await button('Page 1').click();
  await button('Original').click();
  const image = await page.getByAltText('Original photo 1').elementHandle();
  const notice = page.getByText('Original not redacted', { exact: true });
  await notice.waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => requests, { timeout: 4000 }).toBeGreaterThan(1);
  await page.locator('.viewer .preview').evaluate(view => { view.scrollTop = view.clientHeight * .7; });
  await page.locator('.leaf[data-page="2"][aria-current]').waitFor();
  expect(await image.evaluate(img => img.isConnected && img.getBoundingClientRect().bottom > img.closest('.preview')!.getBoundingClientRect().top)).toBe(true);
  expect(await notice.isVisible()).toBe(true);
  await page.locator('.viewer .preview').evaluate(view => { view.scrollTop = view.scrollHeight; });
  await notice.waitFor({ state: 'hidden' });
});

test('the warning does not resize the viewer as a second Original crosses its edge', async () => {
  const home = await open({ width: 390, height: 694, between: (_, path) => {
    if (path === '/redaction') return Response.json(saved);
    if (path.endsWith('/layout?size=full&original=true')) return failure(503);
  } });
  const { page, button } = home;
  await home.redact();
  await home.visit('Timeline');
  await home.open('groceries');
  await button('Page 2').click();
  await button('Original').click();
  await page.getByText('Original not redacted', { exact: true }).waitFor();
  const heights = await page.locator('.viewer .preview').evaluate(async view => {
    const sizes = [view.clientHeight];
    view.scrollTop = 0;
    for (let i = 0; i < 12; i++) {
      await new Promise(requestAnimationFrame);
      sizes.push(view.clientHeight);
    }
    return sizes;
  });
  expect(new Set(heights).size).toBe(1);
});

test('a joined page uses the selected upload without positions and can retry a broken picture', async () => {
  let broken = true;
  const home = await open({ between: async (_, path, next) => {
    if (path === '/redaction') return Response.json(saved);
    if (path === '/papers/groceries') return Response.json({
      ...await (await next()).json(), joined: true, photos: [1, 3, 2], photoPages: [1, 1, 2],
    });
    if (path.endsWith('/1/layout?size=full&original=true')) return Response.json({ ...await (await next()).json(), lines: [] });
    if (path.endsWith('/3/layout?size=full&original=true')) return broken ? 'none' : failure(503);
    if (path.endsWith('/3/original')) return new Response(broken ? 'invalid' : cat, { headers: { 'Content-Type': 'image/svg+xml' } });
  } });
  const { page, button } = home;
  await home.redact();
  await home.visit('Timeline');
  await home.open('groceries');
  await button('Page 1').click();
  await button('Photos (2)').click();
  await page.getByAltText('Original photo 1').waitFor();
  await page.getByText('Original not redacted', { exact: true }).waitFor();
  await button('Next').click();
  await page.locator('.viewer').getByText('Page unavailable').waitFor();
  broken = false;
  await button('Try again').click();
  await expect.poll(() => page.getByAltText('Original photo 3').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1600);
  await page.getByText('Original not redacted', { exact: true }).waitFor();
  await page.locator('.versions').getByText('Scan').click();
  await page.getByText('Original not redacted', { exact: true }).waitFor({ state: 'hidden' });
});

test('appearance and duration follow the person, not the active device switch', async () => {
  const home = await open();
  const { page, button } = home;
  await home.visit('Library');
  await home.visit('More');
  await button('Settings').click();
  await page.locator('.appearance').click();
  expect(await page.locator('.tuning .row:enabled').count()).toBe(6);
  await page.locator('.tuning .row').filter({ hasText: 'Paws' }).click();
  await button('Next tap').click();
  await page.locator('.tune input').first().press('ArrowRight');
  await button('Save').click();
  await page.locator('.appearance').filter({ hasText: 'Paws' }).waitFor();
  await page.reload();
  await home.visit('More');
  await button('Settings').click();
  expect(await page.locator('.settings .preference input').isChecked()).toBe(false);
  await page.locator('.appearance').click();
  expect(await page.locator('.tuning .row[aria-pressed=true]').innerText()).toContain('Paws');
  expect(await page.locator('.tune output').first().innerText()).toBe('110%');
  expect(await button('Next tap').getAttribute('aria-pressed')).toBe('true');
  expect(await page.locator('.tuning canvas').count()).toBe(5);
});

test('settings saved before the levels went keep their look', async () => {
  const appearance = { look: 'Glitter', amount: 100, speed: 100, blur: 7, back: 4 };
  const { page, button, visit } = await open({ between: (_, path) => path === '/redaction' ?
    Response.json({ ...saved, appearance, level: 5, gamification: true }) : undefined });
  await visit('Library');
  await visit('More');
  await button('Settings').click();
  await page.locator('.appearance').filter({ hasText: 'Glitter' }).click();
  expect(await page.locator('.tuning .row[aria-pressed=true]').innerText()).toContain('Glitter');
  expect(await page.locator('.tuning .row:enabled').count()).toBe(6);
});

test('only covers in front are drawn, and they go on after a dialog without covers', async () => {
  const home = await open({ between: (_, path) => path === '/redaction' ? Response.json({ ...saved,
    rules: [{ kind: 'pattern', text: '[a-z]+', label: '', enabled: true }],
    appearance: { look: 'Twinkle', amount: 100, speed: 100, blur: 6, back: 4 } }) : undefined });
  const { page, button } = home;
  await page.evaluate(() => {
    const drawn: Element[] = [];
    Object.assign(window, { drawn });
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function (...box) {
      drawn.push(this.canvas);
      clear.apply(this, box);
    };
  });
  const places = async () => {
    await page.evaluate(() => { (window as unknown as { drawn: Element[] }).drawn.length = 0; });
    await page.waitForTimeout(400);
    return page.evaluate(() => [...new Set((window as unknown as { drawn: Element[] }).drawn
      .map(node => node.closest('.paper') ? 'paper' : node.closest('.time') ? 'time' : 'other'))]);
  };
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await home.visit('Library');
  await home.redact();
  await home.visit('Timeline');
  await page.locator('.entry canvas').first().waitFor();
  expect(await places()).toEqual(['time']);
  await button('Add').click();
  await page.locator('dialog').waitFor();
  expect(await places()).toEqual([]);
  await button('Close').click();
  expect(await places()).toEqual(['time']);
  await home.open('vet');
  expect(await places()).toEqual(['paper']);
  await button('Back').click();
  expect(await places()).toEqual(['time']);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(100);
  expect(await places()).toEqual([]);
});

test('a covered page comes once it is read, and after a lost connection', async () => {
  let ready = 0;
  let lost = false;
  const home = await open({ between: async (_, path, next) => {
    if (path === '/catalog') {
      const catalog = await (await next()).json();
      for (const paper of catalog.papers) if (paper.id === 'vet') paper.ready = ready;
      return Response.json(catalog);
    }
    if (path.includes('/layout') && lost) return 'lost';
    if (path.startsWith('/papers/vet/pages/1/layout') && !ready) return failure(503);
  } });
  const { page } = home;
  await home.visit('Library');
  await home.redact();
  await home.visit('Timeline');
  const card = page.locator('.entry[data-id=vet]').first();
  const show = () => card.evaluate(node => node.scrollIntoView({ block: 'center' }));
  const comes = (event: string) => expect.poll(async () => {
    await page.evaluate(event => window.dispatchEvent(new Event(event)), event);
    return card.locator('img').count();
  }, { interval: 300, timeout: 8000 }).toBe(1);
  await show();
  await page.waitForTimeout(200);
  expect(await card.locator('img').count()).toBe(0);
  ready = 2;
  await comes('focus');
  lost = true;
  await page.reload();
  await card.waitFor();
  await show();
  await card.getByText('Page unavailable').waitFor();
  lost = false;
  await comes('online');
});

test('no matched text in the history, in the list of papers to join or for the password manager', async () => {
  const home = await open({ width: 1280, height: 800, between: (_, path) => {
    if (path === '/redaction') return Response.json({ ...saved, rules: [...saved.rules,
      { kind: 'pattern', text: String.raw`[a-z]{3} \d{1,2}, \d{4}`, label: '', enabled: true }] });
    if (path === '/search') return Response.json({ understood: name, words: ['Morgan'], almost: [], found: [
      { id: 'vet', lines: [], passages: [{ page: 1, places: [], text: `Hello, ${name}` }] }] });
  } });
  const { page, button } = home;
  await home.redact();
  await page.getByRole('searchbox').fill('vet');
  await page.getByRole('searchbox').press('Enter');
  await page.locator('.results .over').click({ position: { x: 72, y: 45 } });
  await page.locator('.paper h1').waitFor();
  const state = await page.evaluate(() => JSON.stringify(history.state));
  expect(state).toContain('"page":1');
  expect(state).not.toContain('Morgan');
  await button('Paper actions').click();
  await button('Join').click();
  await page.locator('.match .dust').first().waitFor();
  expect(await page.locator('.match').innerText()).not.toMatch(/\w{3} \d{1,2}, \d{4}/);
  await button('Close').click();
  await button('Settings').click();
  await button('Add rule').click();
  expect(await page.locator('.settings input:not([type=checkbox])').count()).toBe(4);
  expect(await page.locator('.settings input:not([type=checkbox]):not([type=text][autocomplete=off])').count()).toBe(0);
});

test('the list hides names and texts without a label, and the editor shows every field', async () => {
  const pattern = String.raw`\bFM-\d{6}\b`;
  const rules = [
    { kind: 'name', text: name, label: '', enabled: true },
    { kind: 'text', text: '14 Example Road', label: '', enabled: true },
    { kind: 'pattern', text: pattern, label: '', enabled: true },
    { kind: 'name', text: 'Robin Sample', label: 'Neighbor', replacement: 'Someone', enabled: true },
    { kind: 'pattern', text: 'open[', label: '', enabled: true },
  ];
  const home = await open({ between: (_, path) => path === '/redaction' ? Response.json({ ...saved, rules }) : undefined });
  const { page, button } = home;
  await home.visit('Library');
  await home.visit('More');
  await button('Settings').click();
  const rows = page.locator('.settings .rows .row');
  await rows.first().waitFor();
  expect(await rows.locator('button span').allInnerTexts()).toEqual(['Name', 'Text', pattern, 'Neighbor', 'open[']);
  expect(await rows.locator('small').allInnerTexts()).toEqual(['Invalid']);
  const listed = await page.locator('.settings').innerHTML();
  for (const hidden of [name, '14 Example Road', 'Robin Sample']) expect(listed).not.toContain(hidden);
  for (const [i, rule] of rules.entries()) {
    await rows.nth(i).getByRole('button').click();
    const fields = page.locator('.settings input:not([type=checkbox])');
    expect(await fields.evaluateAll(nodes => nodes.map(node => (node as HTMLInputElement).type))).toEqual(Array(4).fill('text'));
    expect(await fields.first().inputValue()).toBe(rule.text);
    expect(await page.getByLabel('Label', { exact: true }).inputValue()).toBe(rule.label);
    expect(await page.getByLabel('Show instead').inputValue()).toBe(rule.replacement ?? '');
    await button('Cancel').click();
  }
});

test('a paystub covers its rows, figures and period, and corrects the real gross', async () => {
  const sent: string[] = [];
  const home = await open({ between: async (method, path, next, body) => {
    if (method === 'POST' && typeof body === 'string') sent.push(body);
    if (path === '/redaction') return Response.json({ ...saved, rules: [...saved.rules,
      { kind: 'pattern', text: String.raw`\d+\.\d+|[a-z]{3} \d+ – \d+, \d{4}`, label: '', enabled: true }] });
    if (path === '/papers/pay' && method === 'GET') {
      const doc = await (await next()).json();
      for (const row of doc.paystub.rows) row.name = `${row.name} for ${name}`;
      doc.paystub.failed = [`Payment to ${name}`];
      return Response.json(doc);
    }
  } });
  const { page, button } = home;
  await home.visit('Library');
  await home.redact();
  await home.visit('Timeline');
  await home.open('pay');
  await page.locator('.paystub .dust').first().waitFor();
  await protectedPage(page);
  for (const place of ['.paystub', '[data-id=pay] .amount']) {
    const text = await page.locator(place).first().innerText();
    expect(text).not.toMatch(/\d\.\d|, 2026/);
  }
  await page.locator('.pay-total button').first().click();
  await button('Other').click();
  await button('Show original to edit').click();
  expect(await page.getByRole('textbox', { name: 'Gross' }).inputValue()).toBe('2332.75');
  await button('Save').click();
  await page.locator('.undo').waitFor();
  expect(sent.some(body => body.includes('"value":"USD2332.75"'))).toBe(true);
  await protectedPage(page);
});

test('a partly covered name stays one text beside its icon or mark', async () => {
  const home = await open({ between: (_, path) => path === '/redaction' ? Response.json({ ...saved,
    rules: [{ kind: 'pattern', text: String.raw`\b(billing|[a-z]{2,4})\b`, label: '', enabled: true }] }) : undefined });
  const { page, button } = home;
  const torn = () => page.evaluate(() => [...document.querySelectorAll('.dust')].map(cover => cover.parentElement!)
    .filter(node => /flex|grid/.test(getComputedStyle(node).display) &&
      [...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE && child.textContent!.trim()))
    .map(node => node.outerHTML));
  await home.visit('Library');
  await home.redact();
  await page.locator('.shelf-row h2 button').first().click();
  await page.locator('dialog .dust').first().waitFor();
  expect(await torn()).toEqual([]);
  await button('Close').click();
  await home.visit('Timeline');
  await page.locator('.guess .dust').first().waitFor();
  expect(await torn()).toEqual([]);
  for (const id of ['w-manual', 'vet', 'pay']) {
    await page.goto(new URL(`/papers/${id}`, page.url()).href);
    await page.locator('.paper .dust').first().waitFor();
    expect(await torn()).toEqual([]);
  }
});

const cat = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><rect width="1600" height="1200" fill="#d9c8a8"/>
  <path d="M500 900V380l150 130h300l150-130v520z" fill="#4a4038"/><circle cx="690" cy="640" r="40" fill="#ffd21f"/><circle cx="910" cy="640" r="40" fill="#ffd21f"/></svg>`;

test('redaction covers matched text and hides no page', async () => {
  let state: 'none' | 'unread' | 'text' | 'failed' = 'none';
  const home = await open({ width: 669, height: 867, between: async (_, path, next) => {
    if (path === '/redaction') return Response.json({ ...saved, rules: [{ kind: 'text', text: name, label: '', enabled: true }] });
    if (path === '/catalog' || path === '/papers/warranty') {
      const answer = await (await next()).json();
      for (const doc of answer.papers ?? [answer]) if (doc.id === 'warranty') Object.assign(doc, { pages: 1, ready: state === 'unread' ? 0 : 1 });
      return Response.json(answer);
    }
    if (path === '/papers/warranty/pages') return Response.json([{ ratio: 4 / 3 }]);
    if (!path.startsWith('/papers/warranty/pages/1/layout')) return;
    if (state === 'failed') return failure(503);
    const quad = [[.1, .1], [.5, .1], [.5, .2], [.1, .2]];
    const edges = Array.from({ length: name.length + 1 }, (_, i) => i / name.length);
    const lines = { none: [], unread: undefined, text: [{ text: name, sure: 1, quad, edges }] }[state];
    return Response.json({ image: btoa(cat), mime: 'image/svg+xml', lines });
  } });
  const { page, button } = home;
  const sheet = page.locator('.paper .leaves .sheet');
  const ratio = () => sheet.evaluate(node => node.clientWidth / node.clientHeight);
  await home.visit('Library');
  await home.redact();
  await home.open('warranty');
  for (const next of ['none', 'unread'] as const) {
    state = next;
    await page.reload();
    await sheet.locator('img').waitFor();
    await expect.poll(ratio).toBeCloseTo(4 / 3, 1);
    expect(await sheet.locator('.dust').count()).toBe(0);
    await button('Page 1').click();
    await page.locator('.viewer img').waitFor();
    if (next === 'none') await button('Close').click();
  }
  state = 'text';
  await expect.poll(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    return page.locator('.viewer .dust').count();
  }, { interval: 300, timeout: 8000 }).toBe(1);
  await button('Close').click();
  await sheet.locator('.dust').waitFor();
  await page.addInitScript(() => new MutationObserver(() => {
    if (document.querySelector('.paper .print img') && !document.querySelector('.paper .print .dust')) document.documentElement.dataset['bare'] = 'yes';
  }).observe(document, { childList: true, subtree: true }));
  await page.reload();
  await sheet.locator('.dust').waitFor();
  expect(await page.locator('html').getAttribute('data-bare')).toBeNull();
  state = 'failed';
  await page.reload();
  await sheet.getByText('Page unavailable').waitFor();
  await expect.poll(ratio).toBeCloseTo(4 / 3, 1);
  await button('Page 1').click();
  await page.locator('.viewer').getByText('Page unavailable').waitFor();
  expect(await page.locator('.viewer .leaf').evaluate(node => node.clientWidth / node.clientHeight)).toBeCloseTo(4 / 3, 1);
});
