import { expect, test } from 'vitest';
import { browserTests, failure, type Between, type Home } from './browser.js';

const open = browserTests();
const title = ({ page }: Home) => page.locator('.paper h1');
const focus = ({ page }: Home) => page.evaluate(() => { window.dispatchEvent(new Event('focus')); });

const gate = () => {
  let release!: () => void;
  return { wait: new Promise<void>(resolve => { release = resolve; }), release };
};

/** Holds the answers to these requests back, as they were when they were asked for. */
function hold(wanted: string) {
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  const between: Between = async (method, path, next) => {
    if (method !== 'GET' || path !== wanted) return;
    const answer = await next();
    await released;
    return answer;
  };
  return { between, release };
}
async function close(home: Home) {
  await home.page.goBack();
  await home.page.locator('main.paper').waitFor({ state: 'detached' });
}
/** Does not wait for the paper, unlike `home.open`. */
async function tap({ page }: Home, id: string) {
  const card = page.locator(`[data-id="${id}"]`).first();
  await card.evaluate(node => node.scrollIntoView({ block: 'center' }));
  await card.locator('.over').evaluate((node: HTMLElement) => node.click());
}
async function correct(home: Home, id: string, value: string) {
  const { page, button } = home;
  await home.open(id);
  await page.locator('.facts .value').first().click();
  await button('Other').click();
  await page.locator('.writing input').last().fill(value);
  await button('Save').click();
  await page.locator('.writing').waitFor({ state: 'detached' });
}

test('a paper that was open before is there at once, and then as another tab changed it', async () => {
  const home = await open();
  await home.open('warranty');
  const before = await title(home).innerText();
  await close(home);
  await home.elsewhere('warranty', { key: 'title', value: 'Changed elsewhere' });
  const { between, release } = hold('/papers/warranty');
  home.between = between;
  await tap(home, 'warranty');
  await title(home).waitFor();
  expect(await title(home).innerText()).toBe(before);
  release();
  await title(home).filter({ hasText: 'Changed elsewhere' }).waitFor();
});

test('after a decision no paper shows from before it', async () => {
  const home = await open();
  await home.open('vet');
  await close(home);
  await correct(home, 'warranty', 'Meridew Home');
  await close(home);
  const { between, release } = hold('/papers/vet');
  home.between = between;
  await tap(home, 'vet');
  await home.page.locator('.paper').getByText('Loading…').waitFor();
  expect(await title(home).count()).toBe(0);
  release();
  await title(home).waitFor();
});

test.each(['in memory', 'not in memory'])('an answer that was asked for before Undo is not shown after it (%s)', async kept => {
  const home = await open();
  const { page, button } = home;
  await correct(home, 'warranty', 'Meridew Home');
  await close(home);
  if (kept === 'not in memory') {
    // A refused deletion empties the memory and keeps Undo.
    await home.open('vet');
    home.between = (_, path) => path === '/arrange' ? failure(409) : undefined;
    await button('Paper actions').click();
    await button('Delete').click();
    await page.locator('dialog[open]').getByRole('alert').waitFor();
    await page.locator('dialog[open]').getByRole('button', { name: 'Close' }).click();
    await close(home);
  }
  const { between, release } = hold('/papers/warranty');
  let asked = 0;
  home.between = (method, path, ...rest) =>
    method === 'GET' && path === '/papers/warranty' && asked++ ? undefined : between(method, path, ...rest);
  await tap(home, 'warranty');
  await expect.poll(() => asked).toBe(1);
  await button('Undo').click();
  await title(home).waitFor();
  release();
  await page.waitForTimeout(300);
  expect(asked).toBe(2);
  expect((await home.paper('warranty')).sender).not.toBe('Meridew Home');
  expect(await page.locator('.facts').innerText()).not.toContain('Meridew Home');
});

test('a paper can be corrected although loading it again failed', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('warranty');
  home.between = method => method === 'GET' ? failure(503) : undefined;
  await focus(home);
  await button('Try again').waitFor();
  home.between = undefined;
  await page.locator('.facts .value').first().click();
  await button('Other').click();
  await page.locator('.writing input').last().fill('Meridew Home');
  expect(await button('Save').isEnabled()).toBe(true);
});

test('what is being typed stays when a paper that showed at once is loaded again', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('warranty');
  await close(home);
  await home.elsewhere('warranty', { key: 'title', value: 'Changed elsewhere' });
  const { between, release } = hold('/papers/warranty');
  home.between = between;
  await tap(home, 'warranty');
  await title(home).waitFor();
  await page.locator('.facts .value').first().click();
  await button('Other').click();
  await page.locator('.writing input').last().fill('Meridew Home');
  release();
  await title(home).filter({ hasText: 'Changed elsewhere' }).waitFor();
  expect(await page.locator('.writing input').last().inputValue()).toBe('Meridew Home');
  await button('Save').click();
  await page.locator('.writing').waitFor({ state: 'detached' });
  expect(await home.paper('warranty')).toMatchObject({ title: 'Changed elsewhere', sender: 'Meridew Home' });
});

test('after saving, the list and the paper are asked for together', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('warranty');
  await page.locator('.facts .value').first().click();
  await button('Other').click();
  await page.locator('.writing input').last().fill('Meridew Home');
  const { between, release } = hold('/catalog');
  home.between = between;
  home.log.length = 0;
  await button('Save').click();
  await expect.poll(() => home.log).toContain('GET /papers/warranty');
  await page.waitForTimeout(300);
  expect(await page.locator('.writing').count()).toBe(1);
  expect(await button('Save').isDisabled()).toBe(true);
  release();
  await page.locator('.writing').waitFor({ state: 'detached' });
});

test('the next person gets nothing of the one before', async () => {
  const home = await open();
  const { page } = home;
  await home.open('warranty');
  await close(home);
  const held = hold('/papers/warranty');
  const asPerson = async (next: () => Promise<Response>) => Response.json({ ...await (await next()).json(), profile: 'second' });
  home.between = (method, path, next, body) => path === '/catalog' || path === '/redaction' ? asPerson(next) : held.between(method, path, next, body);
  await page.evaluate(() => { document.querySelector('.desk')!.setAttribute('data-first', ''); });
  await focus(home);
  await page.locator('.desk:not([data-first])').waitFor();
  await tap(home, 'warranty');
  await page.locator('.paper').getByText('Loading…').waitFor();
  expect(await title(home).count()).toBe(0);
  held.release();
  await title(home).waitFor();
});

test('with redaction on, a paper from the memory is covered from its first moment', async () => {
  const home = await open({ between: (_, path) => path === '/redaction' ? Response.json({
    profile: 'local', revision: 1, rules: [{ kind: 'text', text: 'Oat milk', label: '', enabled: true }],
  }) : undefined });
  const { page } = home;
  await home.redact();
  await home.open('groceries');
  await page.locator('.paper .leaves .dust').first().waitFor();
  await page.evaluate(() => {
    const seen: string[] = Object.assign(window, { seen: [] as string[] }).seen;
    new MutationObserver(() => {
      if (/oat milk/i.test(document.body.textContent ?? '')) seen.push('text');
      const picture = document.querySelector('.paper .leaves [aria-label="Page 1"] img');
      if (picture) seen.push(picture.parentElement!.querySelector('.dust') ? 'covered' : 'uncovered');
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  await close(home);
  await home.open('groceries');
  await page.locator('.paper .leaves .dust').first().waitFor();
  const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  expect(new Set(seen)).toEqual(new Set(['covered']));
});

test('a picture from before its page was read does not come back uncovered', async () => {
  const { wait, release } = gate();
  let asked = 0;
  const home = await open({ between: async (_, path, next) => {
    if (path === '/redaction') return Response.json({ profile: 'local', revision: 1, rules: [{ kind: 'text', text: 'Oat milk', label: '', enabled: true }] });
    if (path !== '/papers/groceries/pages/1/layout?size=full') return;
    const layout = await (await next()).json();
    if (asked++) await wait;
    else delete layout.lines;
    return Response.json(layout);
  } });
  const { page, button } = home;
  await home.redact();
  await home.open('groceries');
  const leaf = page.locator('.viewer .leaf[data-page="1"]');
  await button('Page 1').click();
  await leaf.locator('img').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.viewer').waitFor({ state: 'detached' });
  await button('Page 1').click();
  await expect.poll(() => asked).toBe(2);
  await page.waitForTimeout(200);
  expect(await leaf.locator('img').count()).toBe(0);
  release();
  await leaf.locator('.dust').first().waitFor();
});

/** Two answers to the catalog: a slow one for the first person, then those for the second. */
async function changePerson(home: Home) {
  const { wait, release } = gate();
  let asked = 0;
  home.between = async (_, path, next) => {
    if (path === '/redaction' && asked > 1) return Response.json({ profile: 'second', revision: 0, rules: null });
    if (path !== '/catalog') return;
    const catalog = await (await next()).json();
    if (asked++) return Response.json({ ...catalog, profile: 'second' });
    await wait;
    return Response.json(catalog);
  };
  await home.page.evaluate(() => { document.querySelector('.desk')!.setAttribute('data-first', ''); });
  await focus(home);
  await expect.poll(() => asked).toBe(1);
  return release;
}

test('another person is noticed although an earlier load is still on its way', async () => {
  const home = await open();
  const release = await changePerson(home);
  await focus(home);
  await home.page.locator('.desk:not([data-first])').waitFor();
  release();
});

test('a late answer for the person before does not cost the next one what is typed', async () => {
  const home = await open({ width: 1280 });
  const { page, button } = home;
  const write = async (text: string) => {
    await page.locator('.paper h1 button').click();
    await button('Other').click();
    await page.locator('.writing input').last().fill(text);
  };
  await home.open('warranty');
  await write('By the first');
  const release = await changePerson(home);
  await button('Save').click();
  await page.locator('.desk:not([data-first])').waitFor();
  await write('By the second');
  release();
  await page.waitForTimeout(300);
  await page.getByRole('searchbox').focus();
  expect(await page.locator('.writing input').last().inputValue()).toBe('By the second');
});

test('an editor in the timeline waits for the paper as it was saved', async () => {
  const home = await open();
  const { page, button } = home;
  await home.open('vet');
  await page.locator('.paper h1 button').click();
  await button('Other').click();
  await page.locator('.writing input').last().fill('Changed title');
  const { between, release } = hold('/papers/vet');
  home.between = between;
  await button('Save').click();
  await button('Back').click();
  const card = page.locator('.entry[data-id="vet"]').first();
  await card.locator('h3').filter({ hasText: 'Changed title' }).waitFor();
  await card.locator('.guess').first().click();
  await page.waitForTimeout(200);
  expect(await button('Other').count()).toBe(0);
  release();
  await button('Other').waitFor();
});

test('a paper that comes back after it was gone opens', async () => {
  const home = await open({ width: 1280 });
  const { page } = home;
  await home.open('vet');
  home.between = async (_, path, next) => {
    if (path === '/papers/vet') return failure(404);
    if (path !== '/catalog') return;
    const catalog = await (await next()).json();
    return Response.json({ ...catalog, papers: catalog.papers.filter((paper: { id: string }) => paper.id !== 'vet') });
  };
  await focus(home);
  await page.locator('[data-id="vet"]').waitFor({ state: 'detached' });
  home.between = undefined;
  await focus(home);
  await tap(home, 'vet');
  await title(home).waitFor();
  await page.waitForTimeout(200);
  expect(await title(home).count()).toBe(1);
});

test('a paper that comes back opens, also when it was closed before it was found to be gone', async () => {
  const home = await open({ width: 1280 });
  const { page, button } = home;
  await home.open('vet');
  const { wait, release } = gate();
  let asked = 0;
  home.between = async (_, path, next) => {
    if (path === '/papers/vet') {
      asked++;
      await wait;
      return failure(404);
    }
    if (path !== '/catalog') return;
    const catalog = await (await next()).json();
    return Response.json({ ...catalog, papers: catalog.papers.filter((paper: { id: string }) => paper.id !== 'vet') });
  };
  await focus(home);
  await expect.poll(() => asked).toBe(1);
  await button('Back').click();
  await page.locator('[data-id="vet"]').waitFor({ state: 'detached' });
  release();
  await page.waitForTimeout(100);
  const again = hold('/papers/vet');
  home.between = again.between;
  await focus(home);
  await tap(home, 'vet');
  await page.waitForTimeout(200);
  expect(new URL(page.url()).pathname).toBe('/papers/vet');
  again.release();
  await title(home).waitFor();
});

test('settings that were refused say so, also when they were loaded meanwhile', async () => {
  const home = await open({ width: 1280 });
  const { page, button } = home;
  await button('Settings').click();
  await button('Add rule').click();
  await page.getByLabel('Name', { exact: true }).fill('Another name');
  const { wait, release } = gate();
  let read = 0;
  home.between = async (method, path) => {
    if (path !== '/redaction') return;
    if (method === 'GET') return Response.json({ profile: 'local', revision: ++read, rules: [] });
    await wait;
    return failure(409);
  };
  await button('Save').click();
  await focus(home);
  await expect.poll(() => read).toBe(1);
  await page.waitForTimeout(100);
  release();
  await page.locator('.settings').getByText('Could not save').waitFor();
});

test('a saved rule is in the list as soon as its editor closes', async () => {
  const { page, button } = await open({ width: 1280 });
  await button('Settings').click();
  await page.evaluate(() => {
    const seen: string[] = Object.assign(window, { seen: [] as string[] }).seen;
    let wasEditing = false;
    new MutationObserver(() => {
      const editing = !!document.querySelector('.settings h3') && [...document.querySelectorAll('.settings h3')].some(node => / rule$/.test(node.textContent!) && node.textContent !== 'My rules');
      if (wasEditing && !editing) seen.push(document.querySelector('.settings')!.textContent!.includes('Confidential') ? 'there' : 'missing');
      wasEditing = editing;
    }).observe(document.body, { subtree: true, childList: true });
  });
  await button('Add rule').click();
  await page.getByLabel('Name', { exact: true }).fill('Another name');
  await page.getByLabel('Label', { exact: true }).fill('Confidential');
  await button('Save').click();
  await button('Add rule').waitFor();
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual(['there']);
});
