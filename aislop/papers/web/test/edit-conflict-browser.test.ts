import { expect, test } from 'vitest';
import { browserTests, type Home } from './browser.js';

const open = browserTests();

async function reconnect({ page }: Home, id: string) {
  const refreshed = page.waitForResponse(response => response.url().endsWith(`/papers/${id}`));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await refreshed;
  await page.locator('.writing button.primary:enabled').waitFor();
}

async function describe({ page, paper }: Home, description: string) {
  const revision = (await paper('warranty')).revision;
  expect(await page.evaluate(async body => (await fetch('/api/v1/papers/warranty/changes', {
    method: 'POST', body, headers: { 'Content-Type': 'application/json' },
  })).status, JSON.stringify({ revision, action: 'describe', description }))).toBe(200);
}

test('reconnecting never authorizes an older description, even with the keyboard shortcut', async () => {
  const home = await open();
  const { page, button, paper } = home;
  await home.open('warranty');
  await button('Add description').click();
  const input = page.getByRole('textbox', { name: 'Description' });
  await input.fill('Filter replaced');
  await describe(home, 'Motor replaced');
  await reconnect(home, 'warranty');
  await input.press('Control+Enter');
  const dialog = page.getByRole('dialog');
  await expect.poll(async () => [await dialog.count(), (await paper('warranty')).description]).toEqual([1, 'Motor replaced']);
  expect(await dialog.innerText()).toContain('Motor replaced');
  expect(await dialog.innerText()).toContain('Filter replaced');
  await button('Keep saved').click();
  expect(await input.innerText()).toBe('Filter replaced');
  await button('Save').click();
  await describe(home, 'Both replaced');
  await button('Use draft').click();
  await dialog.getByText('Both replaced').waitFor();
  expect((await paper('warranty')).description).toBe('Both replaced');
  await button('Use draft').click();
  await button('Edit description').waitFor();
  expect((await paper('warranty')).description).toBe('Filter replaced');
});

test.each(['title', 'number', 'line:0'] as const)('a %s draft survives a conflicting refresh', async key => {
  const home = await open();
  const { page, button, paper } = home;
  await home.open('groceries');
  if (key === 'number') await button('Add receipt number').click();
  else {
    await page.locator(key === 'title' ? '.paper h1 button' : '.bill .line').first().click();
    await button('Other').click();
  }
  const input = page.locator('.writing input').last();
  const amount = key === 'line:0';
  const saved = amount ? 'USD12.80' : 'Market 50';
  const draft = amount ? '9.20' : 'Market 51';
  await input.fill(draft);
  await home.elsewhere('groceries', { key, value: saved });
  await reconnect(home, 'groceries');
  expect(await input.inputValue()).toBe(draft);
  await input.press('Enter');
  const read = async () => {
    const doc = await paper('groceries');
    return amount ? doc.lines![0]!.amount.value : doc[key];
  };
  await expect.poll(async () => [await page.getByRole('dialog').count(), await read()]).toEqual([1, saved]);
  await button('Use draft').click();
  await expect.poll(read).toBe(amount ? 'USD9.20' : draft);
});

test('a rejected write compares the new title without losing the draft', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('warranty');
  await page.locator('.paper h1 button').click();
  await button('Other').click();
  const input = page.locator('.writing input');
  await input.fill('Kitchen');
  await home.elsewhere('warranty', { key: 'title', value: 'Laundry' });
  await button('Save').click();
  await page.getByRole('dialog').getByText('Laundry').waitFor();
  await page.keyboard.press('Escape');
  expect(await input.inputValue()).toBe('Kitchen');
});

test('Enter from the page leaves a conflicting Unsure correction open for comparison', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page, button } = home;
  await home.visit('Unsure');
  await button('Other').click();
  const sender = page.getByRole('textbox', { name: 'Sender' });
  await sender.fill('Dr. Moss');
  await home.elsewhere('vet', { key: 'sender', value: 'Dr. Green' });
  await reconnect(home, 'vet');
  await sender.blur();
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').getByText('Dr. Green').waitFor();
  expect(home.log.filter(line => line.endsWith('/changes'))).toEqual([]);
});

test('a human correction during a reread still needs a comparison in Unsure', async () => {
  const home = await open();
  const { page, button } = home;
  await home.visit('Unsure');
  await button('Other').click();
  await page.getByRole('textbox', { name: 'Sender' }).fill('Dr. Moss');
  await home.elsewhere('vet', { key: 'sender', value: 'Dr. Green' });
  home.between = async (_, path, next) => {
    if (path === '/papers/vet') return Response.json({ ...await (await next()).json(),
      reread: { state: 'done', used: true, day: '2026-12-01', changes: [] } });
  };
  await reconnect(home, 'vet');
  await button('Save').click();
  await page.getByRole('dialog').getByText('Dr. Green').waitFor();
  expect((await home.paper('vet')).sender).toBe('Dr. Green');
});

test('saving a description leaves a separate title draft open', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('warranty');
  await page.locator('.paper h1 button').click();
  await button('Other').click();
  const title = page.locator('.writing input');
  await title.fill('Kitchen');
  await button('Add description').click();
  await page.getByRole('textbox', { name: 'Description' }).fill('Filter replaced');
  await page.locator('.description .primary').click();
  await button('Edit description').waitFor();
  expect(await title.inputValue()).toBe('Kitchen');
  await button('Save').click();
  await expect.poll(() => home.paper('warranty')).toMatchObject({ title: 'Kitchen', description: 'Filter replaced' });
});

test('a handwritten message survives a new transcription', async () => {
  const home = await open();
  const { page, button } = home;
  await home.elsewhere('note', { key: 'kind', value: 'Postcard' });
  await home.visit('Library');
  await home.open('note');
  await page.locator('.facts > div').filter({ hasText: /^Message/ }).locator('.value').click();
  const message = page.getByRole('textbox', { name: 'Message' });
  await message.fill('The lighthouse\nat dawn');
  await home.elsewhere('note', { key: 'message', value: 'The lighthouse at dusk' });
  await reconnect(home, 'note');
  await button('Save').click();
  await page.getByRole('dialog').getByText('The lighthouse at dusk').waitFor();
  await button('Keep saved').click();
  expect(await message.inputValue()).toBe('The lighthouse\nat dawn');
});

test('a date draft stays on its timeline card when a new, redacted date moves it to a different month', async () => {
  const home = await open({ between: (_, path) => path === '/redaction' ? Response.json({
    profile: 'local', revision: 1, rules: [{ kind: 'text', enabled: true, label: '', text: 'May 9' }],
  }) : undefined });
  const { page, button } = home;
  await home.redact();
  await page.locator('[data-id="glass"]').first().scrollIntoViewIfNeeded();
  await page.locator('[data-id="glass"] .guess').click();
  await button('Other').click();
  const year = page.getByRole('textbox', { name: 'Year' });
  await year.fill('2024');
  await home.elsewhere('glass', { key: 'date', value: '2025-05-09' });
  await reconnect(home, 'glass');
  await button('Save').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Redacted' }).click();
  await page.getByRole('dialog').getByText(/May 9/).waitFor();
  await button('Keep saved').click();
  expect(await year.inputValue()).toBe('2024');
  await button('Cancel').click();
  await page.locator('[data-month="2025-05"] [data-id="glass"]').waitFor();
});

test('a redacted base value stays covered when the new value is public', async () => {
  const home = await open({ between: (_, path) => path === '/redaction' ? Response.json({
    profile: 'local', revision: 1, rules: [{ kind: 'text', enabled: true, label: '', text: 'Washing machine' }],
  }) : undefined });
  const { page, button } = home;
  await home.redact();
  await home.open('warranty');
  await page.locator('.paper h1 button').click();
  await button('Other').click();
  await button('Show original to edit').waitFor();
  await home.elsewhere('warranty', { key: 'title', value: 'Laundry' });
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.locator('.paper h1').getByText('Laundry').waitFor();
  expect(await page.locator('.writing input').count()).toBe(0);
  expect(await button('Show original to edit').isVisible()).toBe(true);
});

test('a normalized amount is not a competing edit while the list refreshes', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('vet');
  await page.locator('.bill .line').filter({ hasText: 'Total' }).click();
  await button('Other').click();
  await page.getByRole('textbox', { name: 'Amount' }).fill('012.80');
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  home.between = async (_, path, next) => {
    if (path === '/catalog') await delayed;
    if (path === '/papers/vet') {
      const doc = await (await next()).json();
      doc.amount = doc.fields.amount.value = 'USD12.80';
      return Response.json(doc);
    }
  };
  await button('Save').click();
  try {
    await page.locator('.price').getByText('$12.80').waitFor();
    expect(await page.getByRole('dialog').count()).toBe(0);
  } finally {
    release();
  }
  await page.locator('.writing').waitFor({ state: 'detached' });
});

test('closing a paper keeps only its own dirty description and the revision it came from', async () => {
  const home = await open({ width: 1280, height: 800 });
  const { page, button } = home;
  const field = page.getByRole('textbox', { name: 'Description' });
  await home.open('warranty');
  await button('Add description').click();
  await field.fill('Claim: Room 201');
  await button('Back').click();
  await home.open('vet');
  await button('Add description').click();
  expect(await field.innerText()).not.toContain('Claim');
  await field.fill('Check total');
  await button('Back').click();
  await describe(home, 'Claim paid');
  await home.open('warranty');
  expect(await field.innerText()).toBe('Claim: Room 201');
  await page.keyboard.press('Escape');
  await page.locator('.paper').waitFor({ state: 'detached' });
  await home.open('warranty');
  expect(await field.innerText()).toBe('Claim: Room 201');
  await button('Save').click();
  await page.getByRole('dialog').getByText('Claim paid').waitFor();
  await button('Keep saved').click();
  await button('Cancel').click();
  await button('Back').click();
  await home.open('vet');
  expect(await field.innerText()).toBe('Check total');
  await button('Save').click();
  await button('Edit description').waitFor();
  await button('Back').click();
  await home.open('warranty');
  await button('Edit description').waitFor();
  expect(await page.locator('.markdown').innerText()).toBe('Claim paid');
  await button('Back').click();
  await home.open('vet');
  await button('Edit description').waitFor();
});
