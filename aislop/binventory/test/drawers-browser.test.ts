import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { typeLikeScanner } from './scanner.js';

const site = inject('site');
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;

beforeEach(async () => {
  app = await serveBrowserApp(site);
  const browser = await openChromium();
  page = await browser.newPage({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
});

afterEach(async () => {
  await page.context().close();
  await app.close();
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const dialog = () => page.getByRole('dialog');
const face = (place: string) => page.locator(`.drawer-panel button[aria-label^="${place}:"]`);

it('builds a tall three-drawer organizer on a phone, names each drawer and stows inside it', async () => {
  await page.goto('/new');
  await page.getByText('Organizer', { exact: true }).tap();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Paper tower');
  await button('3 drawers').tap();
  expect(await page.locator('.row-preview .drawer-face').count()).toBe(3);
  await button('Add').tap();
  await face('C1').waitFor();
  const owner = new URL(page.url()).pathname.slice(1);
  const front = await page.locator('.drawer-panel > .drawer-front').boundingBox();
  expect(front!.height).toBeGreaterThan(front!.width);
  const names = ['Envelopes', 'Card stock', 'Tracing paper'];
  await face('A1').tap();
  for (const [i, name] of names.entries()) {
    await dialog().getByRole('heading', { name: `Drawer ${'ABC'[i]}1`, exact: true }).waitFor();
    await dialog().getByRole('textbox', { name: 'Name' }).fill(name);
    await button(['Add & next · B1', 'Add & next · C1', 'New drawer'][i]!).tap();
  }
  await dialog().waitFor({ state: 'detached' });
  const { thing, contents } = await app.running.detail(owner);
  expect(contents.map(({ name }) => name)).toEqual(names);
  const sheet = await app.running.add({ name: 'Vellum' });
  await page.goto(`/move?from=${sheet.code}`);
  await page.getByLabel('Code or name of the new place').waitFor();
  await typeLikeScanner(page, `${contents[1]!.code}\n`);
  await page.getByRole('link', { name: 'Stow more here' }).waitFor();
  expect((await app.running.thing(sheet.code)).parent).toBe(contents[1]!.id);
  const result = await app.running.send('POST', '/api/shelves', { name: 'Craft shelf', tiers: 2 });
  const [shelf, level] = await result.json() as { code: string; id: string }[];
  await app.running.act(thing.id, 'move', { to: level!.id, moveStationary: true });
  await page.goto(`/${shelf!.code}`);
  const tower = await page.locator('.rack-full .box:has(.drawer-tower)').boundingBox();
  expect(tower!.height).toBeGreaterThan(tower!.width);
});

it('offers an opening on a scan of the organizer and stows directly on a scan of the drawer', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Parts', organizer: [{ columns: 4, height: 1 }] });
  const drawer = await app.running.add({ type: 'bin', name: 'Nuts' });
  const item = await app.running.add({ name: 'Acorn' });
  await page.goto(`/move?from=${drawer.code}`);
  await page.getByLabel('Code or name of the new place').waitFor();
  await typeLikeScanner(page, `${bin.code}\n`);
  await dialog().getByRole('button', { name: 'A4: no drawer' }).tap();
  await button('Move to A4').tap();
  await button('Undo move').waitFor();
  expect((await app.running.thing(drawer.code)).drawer).toBe('A4');
  await page.goto(`/move?from=${item.code}`);
  await page.getByLabel('Code or name of the new place').waitFor();
  await typeLikeScanner(page, `${drawer.code}\n`);
  await page.getByRole('link', { name: 'Stow more here' }).waitFor();
  expect((await app.running.thing(item.code)).parent).toBe(drawer.id);
});

it('builds 60 places on a closed phone and goes from drawer to drawer without creating the rest', async () => {
  await page.goto('/new');
  await page.getByText('Organizer', { exact: true }).tap();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Sewing');
  await button('60 drawers').tap();
  expect(await page.locator('.row-preview .drawer-face').count()).toBe(60);
  await button('Add').tap();
  await face('J6').waitFor();
  const owner = new URL(page.url()).pathname.slice(1);
  expect((await app.running.detail(owner)).contents).toHaveLength(0);
  expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(382);
  await face('J5').tap();
  await dialog().getByRole('textbox', { name: 'Name' }).fill('Buttons');
  await button('Add & next · J6').tap();
  await dialog().getByRole('heading', { name: 'Drawer J6' }).waitFor();
  await dialog().getByRole('textbox', { name: 'Name' }).fill('Snaps');
  await button('New drawer').tap();
  await dialog().waitFor({ state: 'detached' });
  expect((await app.running.detail(owner)).contents).toMatchObject([{ drawer: 'J5', name: 'Buttons' }, { drawer: 'J6', name: 'Snaps' }]);
  await face('J5').tap();
  await button('Move or trade').tap();
  await dialog().getByRole('button', { name: /J6: Snaps/ }).tap();
  await button('Trade J5 and J6').tap();
  await dialog().waitFor({ state: 'detached' });
  await button('Undo').waitFor();
  expect(await face('J6').innerText()).toContain('Buttons');
  await button('Undo').tap();
  await page.locator('.drawer-panel button[aria-label^="J5: Buttons"]').waitFor();
  await button('Change rows').tap();
  await button('36 drawers').tap();
  await dialog().getByText(/will be loose.*Buttons.*Snaps/).waitFor();
  await button('Save rows').tap();
  await page.getByRole('heading', { name: 'Loose in the bin' }).waitFor();
});

it('places a loose bin, opens it with its code, marks the drawer and offers a flat 30 mm label', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Fasteners' });
  const loose = await app.running.add({ type: 'bin', parent: bin.id, name: 'Washers' });
  await page.goto(`/${bin.code}`);
  await button('More').tap();
  await button('Make an organizer').tap();
  await button('Save rows').tap();
  await face('B2').tap();
  await button('Put a bin here').tap();
  await dialog().getByText('Washers', { exact: true }).first().tap();
  await button('Put at B2').tap();
  await page.locator('button[aria-label="B2: Washers, empty drawer"]').waitFor();
  expect(await face('D4').getAttribute('aria-label')).toBe('D4: no drawer');
  await face('B2').tap();
  await dialog().getByRole('link', { name: 'Open drawer' }).tap();
  await page.getByRole('heading', { name: 'B2: Washers' }).waitFor();
  expect(new URL(page.url()).pathname).toBe(`/${loose.code}`);
  await page.locator('.drawer-reach .drawer-mark').waitFor();
  await button('More').tap();
  await button('Print').tap();
  await dialog().getByRole('radio', { name: 'Small', checked: true }).waitFor();
  expect(await dialog().locator('.fold-preview').count()).toBe(0);
});

it('puts a drawer back after its row was corrected, and names the positions in a count', async () => {
  const bin = await app.running.add({ type: 'bin', name: 'Parts', organizer: [{ columns: 8, height: 1 }] });
  await app.running.add({ type: 'bin', name: 'Nuts', parent: bin.id, drawer: 'A1' });
  await app.running.add({ type: 'bin', name: 'Bolts', parent: bin.id });
  await page.goto(`/${bin.code}`);
  await button('Change rows').tap();
  await page.getByRole('combobox', { name: 'Drawers across A' }).selectOption('9');
  await button('Save rows').tap();
  await dialog().waitFor({ state: 'detached' });
  await face('A1').tap();
  await button('Put a bin here').tap();
  await dialog().getByText('Nuts', { exact: true }).first().tap();
  await button('Put at A1').tap();
  await page.locator('.drawer-panel button[aria-label^="A1: Nuts"]').waitFor();
  await expect.poll(() => page.evaluate('history.state')).toBe(null);
  await page.goto(`/count/${bin.code}`);
  const listed = page.locator('.ticks .row-title');
  await listed.first().waitFor();
  expect(await listed.allInnerTexts()).toEqual(['A1: Nuts', 'Bolts']);
  await button('Compare (0 ticked)').tap();
  await page.getByRole('heading', { name: /^Not seen/ }).waitFor();
  expect(await page.locator('.changes b').first().innerText()).toBe('A1: Nuts');
  await button('Save count').tap();
  await page.getByRole('link', { name: 'A1: Nuts' }).waitFor();
});
