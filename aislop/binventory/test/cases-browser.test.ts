import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { DEFAULT_GRID } from '../src/shared/cases.js';
import type { Thing } from '../src/shared/types.js';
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
const cell = (name: string) => page.locator(`.drawer-panel .cell[aria-label^="${name}:"]`);
const contents = async (thing: Pick<Thing, 'code'>) => (await app.running.detail(thing.code)).contents;
const toolbox = async () => {
  const box = await app.running.add({ type: 'bin', name: 'Fasteners', binColor: 'yellow', toolbox: { slots: 4, cases: [{ name: 'Screws' }, null, { name: 'Fuses' }] } });
  const [screws, fuses] = await contents(box);
  return { box, screws: screws!, fuses: fuses! };
};

it('adds an ammo case on a phone and changes it back without losing its color or code', async () => {
  await page.goto('/new');
  await page.getByText('Bin', { exact: true }).tap();
  await page.getByText('Ammo case', { exact: true }).tap();
  await page.getByText('Blue', { exact: true }).tap();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Field kit');
  await button('Add').tap();
  await page.locator('.ammo-case[data-bin-color="blue"]').waitFor();
  const code = new URL(page.url()).pathname.slice(1);
  expect(await app.running.thing(code)).toMatchObject({ binLook: 'ammo', binColor: 'blue' });
  await page.goto(`/${code}/edit`);
  expect(await page.getByRole('radio', { name: 'Ammo case' }).isChecked()).toBe(true);
  await page.getByText('Plain bin', { exact: true }).tap();
  await button('Save').tap();
  await page.locator('.kind').waitFor();
  expect(await page.locator('.ammo-case').count()).toBe(0);
  const plain = await app.running.thing(code);
  expect(plain.binLook).toBeUndefined();
  expect(plain.binColor).toBe('blue');
});

it('keeps the name and code on the front of the case on a shelf', async () => {
  const response = await app.running.send('POST', '/api/shelves', { name: 'Parts', tiers: 2 });
  const [shelf, level] = await response.json() as Thing[];
  const bin = await app.running.add({ type: 'bin', parent: level!.id, binLook: 'ammo', name: 'Power adapters', binColor: 'black' });
  await page.goto(`/${shelf!.code}`);
  const box = page.locator('.rack-full .box:has(> .ammo)');
  await box.waitFor();
  expect(await box.locator('.words').innerText()).toBe(bin.name);
  const face = (await box.locator('.ammo').boundingBox())!;
  const tag = (await box.locator('.name-tag').boundingBox())!;
  expect(tag.y + tag.height).toBeLessThanOrEqual(face.y + face.height);
  await box.tap();
  await page.locator('.ammo-case[data-bin-color="black"]').waitFor();
});

it('adds a toolbox with four named cases, all in sight on a closed phone, and opens one with a tap', async () => {
  await page.goto('/new');
  await page.getByText('Organizer', { exact: true }).tap();
  await page.getByText('Toolbox', { exact: true }).tap();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Fasteners');
  await page.getByRole('textbox', { name: 'Name of case 3' }).fill('Fuses');
  await button('Divider between A1 and A2').tap();
  await button('Add').tap();
  await page.getByRole('link', { name: 'Case 3: Fuses, Empty' }).waitFor();
  expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(382);
  const last = (await page.getByRole('link', { name: 'Case 4: Case, Empty' }).boundingBox())!;
  const tabs = (await page.locator('.tabs').boundingBox())!;
  expect(last.y + last.height).toBeLessThanOrEqual(tabs.y);
  await page.getByRole('link', { name: 'Case 3: Fuses, Empty' }).tap();
  await page.getByRole('heading', { name: 'Case 3: Fuses' }).waitFor();
  await cell('A1').waitFor();
  expect(await page.locator('.drawer-panel .cell').count()).toBe(17);
  await page.locator('.drawer-reach .toolbox-mark').waitFor();
});

it('fills one compartment after the other with a thumb, and shows what is in one', async () => {
  const { fuses } = await toolbox();
  await page.goto(`/${fuses.code}`);
  await cell('B5').waitFor();
  const { width, height } = (await cell('B5').boundingBox())!;
  expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
  await cell('B5').tap();
  await dialog().getByRole('textbox', { name: 'Name' }).fill('Glass 5 A');
  await dialog().getByRole('textbox', { name: 'Quantity' }).fill('8');
  await button('Add & next · B6').tap();
  await dialog().getByRole('heading', { name: 'Compartment B6' }).waitFor();
  await dialog().getByRole('textbox', { name: 'Name' }).fill('Blade 10 A');
  await dialog().getByRole('button', { name: 'Add', exact: true }).tap();
  await dialog().waitFor({ state: 'detached' });
  expect(await contents(fuses)).toMatchObject([{ name: 'Glass 5 A', compartment: 'B5', quantity: 8 }, { name: 'Blade 10 A', compartment: 'B6', level: 'plenty' }]);
  await cell('B5').tap();
  await dialog().getByText('Glass 5 A').waitFor();
  await button('Move it').tap();
  await dialog().getByRole('button', { name: 'C1: empty' }).tap();
  await button('Move to C1').tap();
  await dialog().waitFor({ state: 'detached' });
  expect(await cell('C1').innerText()).toContain('Glass 5 A');
});

it('takes a divider out and puts it back, and nothing in the case gets lost', async () => {
  const { fuses } = await toolbox();
  for (const [name, compartment] of [['Glass', 'A1'], ['Blade', 'A2']]) await app.running.add({ name, parent: fuses.id, compartment });
  await page.goto(`/${fuses.code}`);
  await button('Dividers').tap();
  await button('Divider between A1 and A2').tap();
  await button('Save').tap();
  await dialog().waitFor({ state: 'detached' });
  await expect.poll(() => cell('A1').getAttribute('aria-label')).toMatch(/Blade.*Glass/);
  expect(await cell('A2').count()).toBe(0);
  await button('Dividers').tap();
  await button('Divider between A1 and A2').tap();
  await button('Save').tap();
  await cell('A2').waitFor();
  expect(await cell('A2').innerText()).toContain('Blade');
});

it('trades two cases, and leaves an empty slot behind that takes a case again', async () => {
  const { box, fuses } = await toolbox();
  await page.goto(`/${box.code}`);
  await button('Move or count case 3').tap();
  await button('Move or trade').tap();
  await dialog().getByRole('button', { name: /^Case 1/ }).tap();
  await button('Trade 3 and 1').tap();
  await page.getByRole('link', { name: 'Case 1: Fuses, Empty' }).waitFor();
  await button('Undo').tap();
  await page.getByRole('link', { name: 'Case 3: Fuses, Empty' }).waitFor();
  await app.running.act(fuses.id, 'move', { to: null });
  await button('Slot 3: no case').tap();
  await button('Put a case here').tap();
  await dialog().getByLabel('Code or name of the case').fill('Fuses');
  await dialog().getByRole('button', { name: /^Fuses/ }).tap();
  await button('Put in slot 3').tap();
  await page.getByRole('link', { name: 'Case 3: Fuses, Empty' }).waitFor();
  await button('Slot 2: no case').tap();
  await button('New case').tap();
  await page.getByRole('link', { name: 'Case 2: Case, Empty' }).waitFor();
  expect((await contents(box)).map(({ drawer }) => drawer)).toEqual(['1', '2', '3']);
});

it('finds a thing down to its compartment, and lights up the case and the compartment', async () => {
  const { box, fuses } = await toolbox();
  const glass = await app.running.add({ name: 'Glass', parent: fuses.id, compartment: 'B4' });
  await page.goto('/?q=glass');
  const row = page.locator('.rows-search .row').first();
  await row.waitFor();
  expect((await row.locator('.path').innerText()).replace(/\s+/g, ' ')).toMatch(/Fasteners.*Case 3: Fuses.*B4/);
  await row.tap();
  await page.locator('.drawer-reach .case-sketch .cell-mark').waitFor();
  expect(await page.locator('.drawer-reach .toolbox-mark').count()).toBe(1);
  await page.locator('.drawer-reach').tap();
  await page.locator('.drawer-panel .cell-mark').waitFor();
  expect(new URL(page.url()).search).toBe(`?at=${glass.code}`);
  expect(await cell('B4').getAttribute('aria-current')).toBe('location');
  await page.goto(`/${box.code}?at=${fuses.code}`);
  await page.locator('.toolbox .toolbox-mark').waitFor();
});

it('asks for the compartment when a case is scanned as the place, and stows into the one that is chosen', async () => {
  const spare = await app.running.add({ type: 'bin', name: 'Loose case', grid: DEFAULT_GRID });
  const tester = await app.running.add({ name: 'Tester' });
  await page.goto(`/move?from=${tester.code}`);
  await page.getByLabel('Code or name of the new place').waitFor();
  await typeLikeScanner(page, `${spare.code}\n`);
  await dialog().getByRole('button', { name: 'C6: empty' }).tap();
  await button('Put in C6').tap();
  await page.getByText('is now here:').waitFor();
  expect((await app.running.thing(tester.code)).compartment).toBe('C6');
  const probe = await app.running.add({ name: 'Probe' });
  await page.goto(`/stow/${spare.code}`);
  await page.getByRole('button', { name: 'A2: empty' }).tap();
  await page.locator('.stow-spot').getByText('A2').waitFor();
  await typeLikeScanner(page, `${probe.code}\n`);
  await page.getByRole('heading', { name: 'Stowed just now (1)' }).waitFor();
  expect((await app.running.thing(probe.code)).compartment).toBe('A2');
});
