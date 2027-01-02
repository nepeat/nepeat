import type { AddressInfo } from 'node:net';
import { serve, type ServerType } from '@hono/node-server';
import type { BrowserContext, Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { TEST_KEY } from '../dev/claude.js';
import { createTestIdp } from '../dev/idp.js';
import { openClaude } from '../src/server/claude.js';
import { startHousehold } from '../src/server/households.js';
import { createSession, sessionCookie } from '../src/server/sessions.js';
import { createSocketServer } from '../src/server/sockets.js';
import type { Household, NewInvite } from '../src/shared/types.js';
import { openChromium } from './browser-app.js';
import { STRANGER } from './browser.js';
import { ask, newLogin } from './crossing-data.js';
import { EMAIL, MAIN, SERVER, startApp, type TestApp } from './helpers.js';

let running: TestApp;
let server: ServerType;
let address: string;
let app: ReturnType<TestApp['open']>;
let idp: Awaited<ReturnType<typeof createTestIdp>>;
const contexts: BrowserContext[] = [];
const sent: string[] = [];

beforeEach(async () => {
  running = await startApp();
  server = await new Promise<ServerType>((resolve) => {
    const started = serve({
      hostname: '127.0.0.1', port: 0, websocket: { server: createSocketServer() },
      fetch: (request, env) => new URL(request.url).pathname.startsWith('/idp/')
        ? idp.app.fetch(request) : app.fetch(request, env),
    }, () => resolve(started));
  });
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const provider = { ...MAIN, name: 'Google', issuer: address.replace('127.0.0.1', 'localhost') + '/idp' };
  idp = await createTestIdp({
    ...provider, redirectUri: address + provider.callback,
    accounts: [EMAIL, STRANGER].map((email) => ({ email, verified: true })),
  });
  app = running.open({
    allowNewHouseholds: true, site: inject('site'), splash: inject('splash'), signIn: { publicUrl: address, providers: [provider] },
    signInFetch: async (url, options) => idp.app.request(url, options as RequestInit),
    claude: openClaude({ baseUrl: 'https://claude.example.com', model: 'haiku', receiptModel: 'sonnet', signIn: { apiKey: TEST_KEY } }, running.db),
  });
});

afterEach(async () => {
  await Promise.all(contexts.splice(0).map((context) => context.close()));
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await running.close();
  sent.length = 0;
});

async function open(javaScriptEnabled = true) {
  const context = await (await openChromium()).newContext({
    baseURL: address, viewport: { width: 382, height: 580 }, javaScriptEnabled, reducedMotion: 'reduce',
  });
  contexts.push(context);
  context.on('request', (request) => sent.push(request.url(), request.headers()['referer'] ?? ''));
  return context.newPage();
}

const login = async (page: Page, email: string) => {
  await page.getByRole('button', { name: 'Login with Google' }).click();
  await page.getByText(email, { exact: true }).click();
  await page.waitForURL(address + '/');
};
const issue = async () => (await (await running.send('POST', '/api/household/invites')).json()) as NewInvite;
const members = () => running.get<Household>('/api/household');

it('opens the same note from the invitation and Account without using or sharing the invite', async () => {
  const { code } = await issue();
  const page = await open();
  const read = async () => {
    const [note] = await Promise.all([
      page.waitForEvent('popup'),
      page.getByRole('link', { name: 'About binventory' }).click(),
    ]);
    await note.getByRole('heading', { name: 'About binventory' }).waitFor();
    expect(note.url()).toBe(`${address}/about`);
    expect(await note.evaluate('document.referrer')).toBe('');
    expect(await note.evaluate('document.documentElement.scrollWidth')).toBeLessThanOrEqual(382);
    const text = await note.locator('main').innerText();
    await note.close();
    return text;
  };
  await page.goto(`/auth/invite#${code}`);
  const note = await read();
  expect(note).toContain('[TODO WRITE NON SLOPPED ABOUT PAGE]');
  expect(page.url()).toBe(`${address}/auth/invite`);
  expect((await members()).invites).toHaveLength(1);
  await login(page, STRANGER);
  await page.goto('/account');
  expect(await read()).toBe(note);
  expect(sent.join(' ').toLowerCase()).not.toContain(code.toLowerCase());
});

it.skipIf(!SERVER)('keeps Add in its tab across joining, reloading and opening a label in another tab', async () => {
  const friend = await newLogin(running, 'River');
  const second = await startHousehold(running.db, 'Elm Street', friend.userId);
  const cookie = sessionCookie(await createSession(running.db, friend.loginId));
  const invite = await (await ask(running.open(), cookie, 'POST', '/api/household/invites')).json() as NewInvite;
  const old = await running.addOld('BIN-001', 'Blue toolbox');
  const first = await open();
  await first.goto('/');
  await login(first, EMAIL);
  await first.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Add', exact: true }).click();
  const name = first.getByLabel('Name', { exact: true });
  await name.fill('Pocket lantern');
  expect(await first.locator('.current-home').count()).toBe(0);
  const next = await first.context().newPage();
  await next.goto(`/auth/invite#${invite.code}`);
  await next.getByRole('button', { name: 'Login with Google' }).click();
  await next.getByText(EMAIL, { exact: true }).click();
  const home = (tab: Page) => tab.locator('.current-home');
  await home(next).getByText('Elm Street').waitFor();
  await first.bringToFront();
  await first.evaluate('dispatchEvent(new Event("online"))');
  await home(first).getByText('Home').waitFor();
  await first.reload();
  await home(first).getByText('Home').waitFor();
  expect(await first.evaluate('document.documentElement.dataset.household')).toBe('1');
  await name.fill('Pocket lantern');
  await first.getByRole('button', { name: 'Add', exact: true }).click();
  await first.waitForURL(/\/itm-/);
  expect(await running.newest()).toMatchObject({ name: 'Pocket lantern' });
  await next.getByRole('link', { name: 'Scan', exact: true }).click();
  const code = next.getByLabel('Code, name or serial', { exact: true });
  await code.fill('BIN-001');
  await code.press('Enter');
  await next.getByText(old.name).waitFor();
  expect(await home(next).innerText()).toBe('Home');
  await next.reload();
  await next.getByText(old.name).waitFor();
  const later = await first.context().newPage();
  await later.goto('/');
  await home(later).getByText('Elm Street').waitFor();
  expect(await later.evaluate('document.documentElement.dataset.household')).toBe(String(second));
  await first.goto(`/${old.code}?household=1`);
  await first.getByText(old.name).waitFor();
  await later.reload();
  await home(later).getByText('Elm Street').waitFor();
  await later.goto('/');
  await home(later).getByText('Elm Street').waitFor();
});

it.skipIf(!SERVER)('keeps an order and its receipt with the household on the page, not the browser default', async () => {
  const second = await startHousehold(running.db, 'Elm Street', 1);
  const page = await open();
  await page.goto('/');
  await page.getByRole('button', { name: 'Login with Google' }).click();
  await page.getByText(EMAIL, { exact: true }).click();
  await page.getByRole('searchbox').waitFor();
  await page.goto(`/orders/new?household=${second}`);
  await page.locator('.current-home').getByText('Elm Street').waitFor();
  await page.getByLabel('Seller', { exact: true }).fill('Example Surplus');
  await page.getByLabel('Description', { exact: true }).fill('Brass lamp');
  await page.getByRole('button', { name: 'Save the order' }).click();
  await page.getByRole('heading', { name: 'Example Surplus' }).waitFor();
  await page.getByLabel('Add a file').setInputFiles({
    name: 'receipt.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 invented'),
  });
  await page.getByRole('link', { name: 'receipt.pdf' }).waitFor();
  const order = `/api${new URL(page.url()).pathname}`;
  expect(await running.get(`${order}?household=${second}`)).toMatchObject({ files: [{ name: 'receipt.pdf' }] });
  expect((await running.request(`${order}?household=1`)).status).toBe(404);
  await page.goto('/');
  await page.locator('.current-home').getByText('Home').waitFor();
});

it.skipIf(!SERVER)('opens an owned household before an older membership on a new device', async () => {
  const friend = await newLogin(running, 'River');
  await running.send('POST', '/api/household', { action: 'rename', name: 'Maple Lodge', country: 'Canada' });
  await running.db.run("INSERT INTO members (household_id, user_id, role, joined_at) VALUES (1, ?, 'owner', 1)", friend.userId);
  await running.db.run("UPDATE members SET role = 'member' WHERE household_id = 1 AND user_id = 1");
  const second = await startHousehold(running.db, 'Elm Street', 1);
  const page = await open();
  await page.goto('/');
  await page.getByRole('button', { name: 'Login with Google' }).click();
  await page.getByText(EMAIL, { exact: true }).click();
  await page.getByRole('searchbox').waitFor();
  expect(await page.evaluate('document.documentElement.dataset.household')).toBe(String(second));
  for (const [width, height] of [[382, 580], [669, 867], [951, 585], [1280, 800]] as const) {
    await page.setViewportSize({ width, height });
    await page.getByRole('link', { name: 'Current space: Elm Street' }).waitFor();
    expect(await page.locator('.current-home').evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(height);
  }
  await page.getByRole('group', { name: 'Spaces' }).getByRole('link', { name: 'Maple Lodge' }).click();
  await page.locator('.current-home').getByText('Maple Lodge').waitFor();
  const later = await page.context().newPage();
  await later.goto('/');
  await later.locator('.current-home').getByText('Maple Lodge').waitFor();
});

it('keeps Admin separate and can resume even the operator’s only household', async () => {
  const page = await open();
  await page.goto('/');
  await login(page, EMAIL);
  await page.goto('/account');
  expect(await page.getByText('Invalid invite codes').count()).toBe(0);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('link', { name: 'Admin', exact: true }).click();
  const nav = page.getByRole('navigation', { name: 'Admin', exact: true });
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  await page.getByText('Within limits').waitFor();
  expect(await page.locator('main').evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  expect(await nav.getByRole('link').allTextContents()).toEqual(['Dashboard', 'Spaces', 'People', 'Invites', 'Inventory']);
  await nav.getByRole('link', { name: 'People' }).click();
  await page.getByText(EMAIL, { exact: true }).waitFor();
  expect(await page.locator('.service-roles').innerText()).toContain('#1 · Home');
  expect(await page.locator('.service-roles').innerText()).toContain(EMAIL);
  expect(await page.getByRole('switch').count()).toBe(0);
  await page.goBack();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  await page.getByRole('link', { name: /Claude this month/ }).click();
  await page.waitForURL('**/admin/households');
  expect(await page.locator('.managed-home').innerText()).toContain(EMAIL);
  const question = page.getByRole('dialog');
  const checkHome = async () => {
    expect(await question.innerText()).toContain('#1 · Home');
    expect(await question.innerText()).toContain(EMAIL);
  };
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await checkHome();
  await question.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Pause' }).click();
  await checkHome();
  await page.getByRole('button', { name: 'Pause space' }).click();
  await page.getByText('Paused', { exact: true }).waitFor();
  await page.reload();
  await page.getByRole('button', { name: 'Resume' }).click();
  await page.getByText('Active', { exact: true }).waitFor();
  const premium = page.getByRole('switch', { name: 'Premium for Home' });
  await premium.click();
  await checkHome();
  await question.getByRole('button', { name: 'Cancel' }).click();
  expect(await premium.getAttribute('aria-checked')).toBe('true');
  await premium.click();
  await question.getByRole('button', { name: 'Turn off' }).click();
  await expect.poll(() => premium.getAttribute('aria-checked')).toBe('false');
  await premium.click();
  await checkHome();
  await question.getByRole('button', { name: 'Turn on' }).click();
  await expect.poll(() => premium.getAttribute('aria-checked')).toBe('true');
  await nav.getByRole('link', { name: 'Invites' }).click();
  await page.getByText('No mistyped codes yet.').waitFor();
  expect(await page.evaluate<number>('document.documentElement.scrollWidth')).toBeLessThanOrEqual(382);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator('aside').getByRole('link', { name: 'Spaces' }).waitFor();
  expect(await page.getByRole('searchbox').count()).toBe(0);
  await nav.getByRole('link', { name: 'Inventory' }).click();
  await page.waitForURL(address + '/');
});

it('keeps every label of the Admin bar on one line, with the icons at one height, on a folding phone with its side inset', async () => {
  const page = await open();
  await page.setViewportSize({ width: 466, height: 678 });
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { right: 84, bottom: 34 } });
  await page.goto('/');
  await login(page, EMAIL);
  await page.goto('/admin');
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  const nav = page.getByRole('navigation', { name: 'Admin', exact: true });
  expect(await nav.getByRole('link').allTextContents()).toEqual(['Dashboard', 'Spaces', 'People', 'Invites', 'Inventory']);
  const bar = await nav.getByRole('link').evaluateAll((links) => links.map((link) => {
    const icon = link.querySelector('svg')!.getBoundingClientRect();
    const range = link.ownerDocument.createRange();
    range.selectNodeContents([...link.childNodes].find((node) => node.nodeType === 3)!);
    const label = range.getBoundingClientRect();
    const lines = range.getClientRects().length;
    const box = link.getBoundingClientRect();
    return {
      top: icon.top,
      lines,
      inside: label.left >= box.left && label.right <= box.right,
      offCentre: Math.abs((label.left + label.right) / 2 - (icon.left + icon.right) / 2),
    };
  }));
  const tops = bar.map((item) => item.top);
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(0.5);
  expect(bar.map((item) => item.lines)).toEqual([1, 1, 1, 1, 1]);
  expect(bar.map((item) => item.inside)).toEqual([true, true, true, true, true]);
  expect(Math.max(...bar.map((item) => item.offCentre))).toBeLessThan(1);
});

it.skipIf(!SERVER)('starts an empty household from a shared link, not from its preview', async () => {
  const owner = await open();
  await owner.goto('/');
  await login(owner, EMAIL);
  await owner.getByRole('button', { name: 'More', exact: true }).click();
  await owner.getByRole('link', { name: 'Admin', exact: true }).click();
  await owner.getByRole('link', { name: 'Invites', exact: true }).click();
  await owner.getByRole('button', { name: 'Create invite' }).click();
  const link = await owner.locator('.invite-card span').innerText();
  await owner.reload();
  expect(await owner.locator('.invite-card span').innerText()).toBe(link);
  const page = await open();
  await page.goto(link);
  await page.getByLabel('Space name').fill('Cedar cottage');
  expect(await page.locator('.offer p').count()).toBe(0);
  expect(await page.getByRole('link', { name: 'About binventory' }).getAttribute('href')).toBe('/about');
  await page.getByLabel('Country').fill('Canada');
  expect((await running.db.all('SELECT id FROM households ORDER BY id'))).toHaveLength(1);
  await login(page, STRANGER);
  await page.goto('/account');
  await page.getByRole('heading', { name: 'stranger', exact: true }).waitFor();
  await owner.reload();
  await owner.getByText('Used by stranger').waitFor();
  expect(await owner.getByRole('button', { name: 'Copy code' }).count()).toBe(0);
  expect(await page.getByText('Admin', { exact: true }).count()).toBe(0);
  expect(await running.db.first('SELECT name, country FROM households WHERE id <> 1')).toEqual({ name: 'Cedar cottage', country: 'Canada' });
  expect(await running.db.first("SELECT role FROM members WHERE household_id <> 1")).toEqual({ role: 'owner' });
  expect((await members()).people).toHaveLength(1);
});

it('shares from Account, joins through the test provider, then closes an open page on removal', async () => {
  const owner = await open();
  await owner.addInitScript(`navigator.share = async ({url}) => window.shared = url`);
  await owner.goto('/');
  await login(owner, EMAIL);
  await owner.goto('/account');
  await owner.getByRole('button', { name: 'Create invite' }).click();
  await owner.getByText('Share link').click();
  const link = await owner.evaluate<string>('window.shared');
  const code = link.split('#')[1]!;
  expect(await owner.locator('.invite-card strong').textContent()).toBe(code.toUpperCase().match(/.../g)!.join(' '));
  await owner.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  for (const [button, expected] of [['Copy link', link], ['Copy code', code.toUpperCase()]] as const) {
    await owner.getByText(button, { exact: true }).click();
    await expect.poll(() => owner.evaluate('navigator.clipboard.readText()')).toBe(expected);
  }
  const guest = await open();
  await guest.goto(link);
  await guest.getByText(/demo invited you/).waitFor();
  expect((await members()).invites).toHaveLength(1);
  await login(guest, STRANGER);
  await guest.goto('/account');
  await guest.getByRole('heading', { name: 'stranger' }).waitFor();
  expect(await guest.getByText('Space').count()).toBe(0);
  expect(sent.join(' ').toLowerCase()).not.toContain(code);
  const member = (await members()).people.find((person) => !person.admin)!;
  expect((await running.send('DELETE', `/api/household/people/${member.id}`)).status).toBe(204);
  await guest.getByRole('button', { name: 'Login with Google' }).waitFor();
});

it('lets a member copy an open invite again and fold older ones without owner controls', async () => {
  const used = await issue();
  const guest = await open();
  await guest.goto(`/auth/invite#${used.code}`);
  await login(guest, STRANGER);
  for (let i = 0; i < 3; i++) {
    const { id } = await issue();
    await running.send('DELETE', `/api/household/invites/${id}`);
  }
  const { id, code } = await issue();
  await guest.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await guest.goto('/account/household');
  const rows = guest.locator('.invite-history li');
  const button = (name: string) => guest.getByRole('button', { name, exact: true });
  await button('Copy code').click();
  await expect.poll(() => guest.evaluate('navigator.clipboard.readText()')).toBe(code);
  await guest.reload();
  await button('Copy link').click();
  await expect.poll(() => guest.evaluate('navigator.clipboard.readText()')).toBe(`${address}/auth/invite#${code.toLowerCase()}`);
  expect(await rows.count()).toBe(4);
  for (const name of ['Create invite', 'Cancel']) expect(await button(name).count()).toBe(0);
  await button('Show older invites').click();
  await guest.getByText('Used by stranger').waitFor();
  expect(await rows.count()).toBe(5);
  await button('Show fewer').click();
  await expect.poll(() => rows.count()).toBe(4);
  expect((await running.send('DELETE', `/api/household/invites/${id}`)).status).toBe(204);
  await button('Copy link').waitFor({ state: 'detached' });
  expect(await guest.getByText('Canceled', { exact: true }).count()).toBe(4);
});

it('accepts a pasted link after a quick refusal and keeps the code out of the address', async () => {
  const { code } = await issue();
  const page = await open();
  await page.goto('/');
  await page.getByText('Have an invite code?').click();
  const input = page.getByLabel('Invite code', { exact: true });
  await input.fill('p!Le áse-123456');
  expect(await input.inputValue()).toBe('pLese1234');
  await input.press('Enter');
  await page.getByRole('alert').waitFor();
  await expect.poll(() => page.evaluate('document.activeElement.id')).toBe('code');
  expect(sent.some((url) => url.includes('/idp/'))).toBe(false);
  await input.fill(`${address}/auth/invite#${code}`);
  expect(await input.inputValue()).toBe(code);
  await input.press('Enter');
  await page.getByText(/demo invited you/).waitFor();
  expect(page.url()).toBe(address + '/auth/invite');
});

it('opens links written in any way, also in a tab that shows another invitation', async () => {
  const page = await open();
  const inThrees = (code: string, space: string) => code.match(/.../g)!.join(space);
  for (const write of [
    (code: string) => code.toLowerCase(), (code: string) => code.toUpperCase(),
    (code: string) => inThrees(code, ' '), (code: string) => inThrees(code, '%20'),
  ]) {
    const link = write((await issue()).code);
    await page.goto(`/auth/invite#${link}`);
    await page.locator(`input[type=hidden][value="${link.replace(/ |%20/g, '')}"]`).waitFor({ state: 'attached' });
    await page.getByText(/demo invited you/).waitFor();
    expect(page.url()).toBe(address + '/auth/invite');
  }
});

it('refuses links with a wrong, used or expired code, and takes a good one after them', async () => {
  const [used, expired, good] = [await issue(), await issue(), await issue()];
  await running.db.run('UPDATE invites SET expires_at = 1 WHERE id = ?', expired.id);
  const friend = await open();
  await friend.goto(`/auth/invite#${used.code}`);
  await login(friend, STRANGER);
  const page = await open();
  for (const [code, reason] of [
    ['nope', 'That code didn’t work'],
    ['100%', 'That code didn’t work'],
    [used.code, 'This invite has already been used'],
    [expired.code, 'This invite has expired'],
  ] as const) {
    await page.goto('/');
    await page.goto(`/auth/invite#${code}`);
    await page.getByRole('alert').getByText(reason).waitFor();
  }
  await page.goto(`/auth/invite#${good.code}`);
  await page.getByText(/demo invited you/).waitFor();
});

it('works with the keyboard without JavaScript', async () => {
  const { code } = await issue();
  const page = await open(false);
  await page.goto('/');
  await page.getByText('Have an invite code?').press('Enter');
  const input = page.getByLabel('Invite code', { exact: true });
  await input.fill(`${address}/auth/invite#${code}`);
  await input.press('Enter');
  await page.getByText(/demo invited you/).waitFor();
  await login(page, STRANGER);
  expect((await members()).people).toHaveLength(2);
});

it('opens the invitation again after going back from the sign-in service, and the field after a refusal', async () => {
  const { code } = await issue();
  const page = await open();
  await page.goto(`/auth/invite#${code}`);
  await page.getByRole('button', { name: 'Login with Google' }).click();
  await page.getByText(STRANGER, { exact: true }).waitFor();
  await page.goBack();
  await page.getByText(/demo invited you/).waitFor();
  expect(page.url()).toBe(address + '/auth/invite');
  await login(page, STRANGER);
  expect((await members()).people).toHaveLength(2);

  const guest = await open();
  await guest.goto('/auth/invite');
  await guest.getByLabel('Invite code', { exact: true }).fill('nope');
  await guest.getByRole('button', { name: 'Check code' }).click();
  await guest.getByRole('alert').waitFor();
  await guest.getByText('Back to login').click();
  await guest.getByRole('button', { name: 'Login with Google' }).waitFor();
  await guest.goBack();
  await guest.getByLabel('Invite code', { exact: true }).waitFor();
  expect(await guest.getByRole('alert').count()).toBe(0);
});

it.each([true, false])('takes a code with the spaces it is shown with and a message around the link, with JavaScript: %s', async (javaScript) => {
  const { code } = await issue();
  const link = `${address}/auth/invite#${code}`;
  const page = await open(javaScript);
  const grouped = code.match(/.../g)!.join(' ');
  for (const text of [grouped, `Household inventory ${link} until Sunday`, ` ${link}`, link.replace(code, grouped), link.replace(code, encodeURIComponent(grouped))]) {
    await page.goto('/auth/invite');
    await page.getByLabel('Invite code', { exact: true }).fill(text);
    await page.getByRole('button', { name: 'Check code' }).click();
    await page.getByText(/demo invited you/).waitFor();
  }
});

it('keeps the code of an invite on the page when another one is made', async () => {
  const owner = await open();
  await owner.goto('/');
  await login(owner, EMAIL);
  await owner.goto('/account');
  const codes = owner.locator('.invite-card strong');
  await owner.getByRole('button', { name: 'Create invite' }).click();
  await expect.poll(() => codes.count()).toBe(1);
  const [first] = await codes.allTextContents();
  await owner.getByRole('button', { name: 'Create invite' }).click();
  await expect.poll(() => codes.count()).toBe(2);
  expect((await codes.allTextContents())[1]).toBe(first);
});

it('keeps what is typed in a window when the same person signs in again in another one', async () => {
  const bin = await running.add({ type: 'bin', name: 'Lilac tote' });
  const first = await open();
  await first.goto('/');
  await login(first, EMAIL);
  await first.goto(`/${bin.code}/edit`);
  const description = first.getByLabel('Description', { exact: true });
  await description.fill('Half a sentence');
  const second = await first.context().newPage();
  await second.goto('/auth/sign-in?to=/account');
  await second.getByText(EMAIL, { exact: true }).click();
  await second.waitForURL(/account$/);
  const reconnected = first.waitForEvent('websocket');
  await running.add({ type: 'bin', name: 'Olive tote' });
  await reconnected;
  expect(await description.inputValue()).toBe('Half a sentence');
  await description.fill('A whole sentence');
  await first.getByRole('button', { name: 'Save', exact: true }).click();
  await first.getByText('A whole sentence', { exact: true }).waitFor();
  await first.locator('.history').getByText('Description: — → A whole sentence').waitFor();
});

it('keeps an unfinished receipt and count on the first account across a switch in the same browser', async () => {
  const bin = await running.add({ type: 'bin', name: 'Lilac tote' });
  const response = await running.send('POST', '/api/orders', {
    seller: 'Example surplus', orderNumber: 'PO-108', purchaseDate: null, paymentDate: null, billingAddress: null,
    shippingAddress: null, currency: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [],
    lines: [{ description: 'Network cards', quantity: 4, unitMinor: null, lineMinor: null, productId: null }],
  });
  const { id } = await response.json() as { id: number };
  const page = await open();
  const receive = async () => {
    await page.goto(`/orders/${id}`);
    await page.getByRole('button', { name: 'Receive', exact: true }).click();
  };
  const signOut = async () => {
    await page.goto('/account');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('button', { name: 'Login with Google' }).waitFor();
  };
  await page.goto('/');
  await login(page, EMAIL);
  await receive();
  const pick = page.getByRole('list', { name: 'Places' }).getByRole('button', { name: /Lilac tote/ });
  await pick.click();
  await page.getByRole('button', { name: 'Change bin' }).waitFor();
  await page.evaluate(`localStorage.setItem('count:${bin.code}', '{"seen":["test"]}')`);
  await signOut();
  const { code } = await issue();
  await page.goto(`/auth/invite#${code}`);
  await page.getByText(/demo invited you/).waitFor();
  await login(page, STRANGER);
  await receive();
  await pick.waitFor();
  expect(await page.getByRole('button', { name: 'Change bin' }).count()).toBe(0);
  expect(await page.evaluate('document.documentElement.dataset.user')).toBe(String((await members()).people[1]!.id));
  const wrongAccount = await page.request.post(`${address}/api/things`, {
    headers: { 'x-requested-with': 'XMLHttpRequest', 'x-binventory-user': String((await members()).people[0]!.id) },
    data: { name: 'Stale tab', type: 'bin' },
  });
  expect(wrongAccount.status()).toBe(401);
  await signOut();
  await login(page, EMAIL);
  await receive();
  await page.getByRole('button', { name: 'Change bin' }).waitFor();
  expect(await page.evaluate(`localStorage.getItem('count:${bin.code}')`)).toBe('{"seen":["test"]}');
});

it('shows no invite and no address again after leaving Account without a connection', async () => {
  const { code } = await issue();
  const page = await open();
  await page.goto('/');
  await login(page, EMAIL);
  await page.evaluate("history.pushState(null, '', '/account'); dispatchEvent(new PopStateEvent('popstate'))");
  await page.locator('main').getByText(EMAIL).first().waitFor();
  await page.locator('main').getByText(code).first().waitFor();
  await page.goBack();
  await expect.poll(() => page.locator('main').getByText(EMAIL).count()).toBe(0);
  await page.context().setOffline(true);
  await page.goForward();
  await page.locator('main').getByRole('alert').first().waitFor();
  const shown = await page.locator('main').innerText();
  expect(shown).not.toContain(EMAIL);
  expect(shown).not.toContain(code);
});

it('says that older invites could not be loaded, and keeps the ones it has', async () => {
  for (let made = 0; made < 5; made++) await issue();
  const page = await open();
  await page.goto('/');
  await login(page, EMAIL);
  await page.goto('/account');
  await page.route('**/api/household/invites?*limit=8*', (route) => route.fulfill({ status: 429, json: { error: 'Try later' } }));
  await page.getByRole('button', { name: 'Show older invites' }).click();
  await page.getByRole('alert').getByText('Try later').waitFor();
  expect(await page.locator('.invite-history li').count()).toBe(4);
});
