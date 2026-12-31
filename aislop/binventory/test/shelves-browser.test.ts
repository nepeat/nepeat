import type { Browser, Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { PrintOverview } from '../src/shared/printing.js';
import { isShelf, isTier, type Overview, type Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { names, shown, tagOf } from './helpers.js';

const CLOSED = { width: 382, height: 580 };
const OPEN_ON_ITS_SIDE = { width: 951, height: 585 };
const OPEN = { width: 669, height: 867 };
const DESKTOP = { width: 1104, height: 800 };
const SIZES = [
  ['a closed phone', CLOSED],
  ['an open phone on its side', OPEN_ON_ITS_SIDE],
  ['a desktop', DESKTOP],
] as const;

const site = inject('site');
let browser: Browser;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let basement: Thing;
let tote: Thing;
let problems: string[];

vi.setConfig({ testTimeout: 40_000, hookTimeout: 60_000 });

beforeAll(async () => {
  browser = await openChromium();
});
beforeEach(async () => {
  app = await serveBrowserApp(site);
  problems = [];
  basement = await app.running.add({ type: 'location', name: 'Basement' });
  tote = await app.running.add({ type: 'bin', name: 'Cable tote', parent: basement.id });
});
afterEach(async () => {
  await page?.context().close();
  await app?.close();
  expect(problems).toEqual([]);
});

async function open(path: string, viewport: { width: number; height: number } = CLOSED) {
  await page?.context().close();
  const context = await browser.newContext({ baseURL: app.address, viewport, hasTouch: true });
  page = await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto(path);
}
/** A shelf with its levels from the lowest up. */
async function addShelf(tiers = 4, name = 'Metal rack'): Promise<[Thing, ...Thing[]]> {
  const response = await app.running.send('POST', '/api/shelves', { name, parent: basement.id, tiers });
  const [shelf, ...levels] = (await response.json()) as [Thing, ...Thing[]];
  return [shelf, ...levels.reverse()];
}
const button = (name: string) => page.getByRole('button', { name, exact: true });
const nameField = () => page.getByRole('textbox', { name: 'Name', exact: true });
const pathOf = async ({ code }: Thing) => names((await app.running.thing(code)).path);
const places = async () => (await app.running.get<Overview>('/api/overview')).places;
const main = () => page.locator('main');
async function find(label: string, code: string) {
  await page.getByLabel(label).fill(code);
  await page.keyboard.press('Enter');
}

describe('adding shelves', () => {
  it('switches away from Pole and adds a built-in shelf with no doors', async () => {
    await open(`/new?in=${basement.code}&as=shelf`);
    await nameField().fill('Alcove');
    const print = page.getByRole('checkbox', { name: /^Print 4 labels/ });
    await print.check();
    const kind = page.getByRole('combobox', { name: 'Label kind', exact: true });
    await kind.selectOption('pole');
    await page.getByText('Built-in', { exact: true }).click();
    expect(await page.getByRole('radio', { name: /^Small/ }).isChecked()).toBe(true);
    await page.getByRole('radio', { name: /^Big/ }).check();
    expect(await kind.count()).toBe(0);
    await page.getByRole('img', { name: 'Label for loc-example', exact: true }).waitFor();
    await print.uncheck();
    await page.getByRole('combobox', { name: 'Doors', exact: true }).selectOption('0');
    await button('Add').click();
    await expect.poll(async () => (await places()).find(({ name }) => name === 'Alcove')).toMatchObject({ look: 'built-in', doors: [], portable: false });
  });

  it('keeps Pole and individual exceptions in Add, and sends the chosen designs with the saved codes', async () => {
    await open(`/new?in=${basement.code}&as=shelf`, OPEN);
    await nameField().fill('Wire stand');
    await button('More levels').click();
    await page.getByRole('checkbox', { name: /^Print 5 labels/ }).check();
    const all = page.getByRole('combobox', { name: 'Label kind', exact: true });
    await all.selectOption('pole');
    await page.getByRole('img', { name: 'Pole label for loc-example' }).waitFor();
    await button('Choose which labels').click();
    const third = page.getByRole('combobox', { name: 'Label kind for Level 3' });
    await third.selectOption('');
    expect(await all.inputValue()).toBe('mixed');
    await page.getByRole('img', { name: 'Label for loc-example', exact: true }).waitFor();
    await page.getByRole('checkbox', { name: 'Level 2' }).uncheck();
    await page.getByRole('link', { name: 'Find', exact: true }).click();
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Add', exact: true }).click();
    expect(await all.inputValue()).toBe('mixed');
    await button('Choose which labels').click();
    expect(await third.inputValue()).toBe('');
    await button('Add').click();
    await page.getByText('The 4 labels wait until a computer').waitFor();
    const { jobs } = await app.running.get<PrintOverview>('/api/print');
    expect(jobs.map(({ thing, pole, length }) => [thing.name, !!pole, length])).toEqual(
      [1, 3, 4, 5].map((level) => [`Wire stand, Level ${level}`, level !== 3, 100]),
    );
  });

  it('offers no Small label beside Pole, and only plain labels on a Zebra', async () => {
    const { id } = await (await app.running.send('POST', '/api/print/daemons', { name: 'Station' })).json() as { id: number };
    await app.running.send('POST', '/api/print/printers', {
      name: 'Cart', kind: 'zebra', connection: 'network', daemonId: id, address: '192.168.1.50', dpi: 203, serialNumber: null,
    });
    await open(`/${basement.code}`);
    await button('New item').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('Shelf', { exact: true }).click();
    await nameField().fill('Round rack');
    await dialog.getByRole('checkbox', { name: /^Print 4 labels/ }).check();
    await button('Choose which labels').click();
    const all = dialog.getByRole('combobox', { name: 'Label kind', exact: true });
    await all.selectOption('pole');
    const small = dialog.getByRole('radio', { name: /^Small/ });
    expect(await small.count()).toBe(0);
    await all.selectOption('');
    await small.check();
    await all.selectOption('pole');
    expect(await small.count()).toBe(0);
    await dialog.getByRole('combobox', { name: 'Printer', exact: true }).selectOption('2');
    expect(await dialog.locator('.share-label').count()).toBe(0);
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await expect.poll(async () => (await app.running.get<PrintOverview>('/api/print')).jobs.map(({ pole, length }) => [!!pole, length]))
      .toEqual(Array(4).fill([false, 25]));
  });

  it('keeps a half-sent batch after leaving Add and retries only the missing answers with their original keys', async () => {
    await open(`/${basement.code}`);
    await button('New item').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('Shelf', { exact: true }).click();
    await nameField().fill('Parts rack');
    await dialog.getByRole('checkbox', { name: /^Print 4 labels/ }).check();
    const requests: string[] = [];
    await page.route('**/api/print/jobs', async (route) => {
      requests.push(route.request().postDataJSON().request);
      if (requests.length !== 2) return route.continue();
      await route.fetch();
      await route.abort();
    });
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByText('Everything is saved, but 3 of 4 labels could not be sent.').waitFor();
    await page.getByRole('link', { name: 'Places', exact: true }).click();
    await page.getByRole('link', { name: '3 labels could not be sent.' }).click();
    await button('Try again').click();
    await page.getByText('The 4 labels wait until a computer').waitFor();
    expect(requests).toHaveLength(5);
    expect(requests[2]).toBe(requests[1]);
    expect(new Set(requests).size).toBe(4);
    const { jobs } = await app.running.get<PrintOverview>('/api/print');
    expect(names(jobs.map(({ thing }) => thing))).toEqual([1, 2, 3, 4].map((level) => `Parts rack, Level ${level}`));
  });

  it.each(['is there', 'is still on its way'])('counts on from the shelves that are there when Shelf is chosen again, and the first answer %s', async (first) => {
    const released = Promise.withResolvers<void>();
    await open(`/${basement.code}`);
    let asked = 0;
    await page.route('**/api/overview', async (route) => {
      const response = await route.fetch();
      if (++asked === 1 && first !== 'is there') await released.promise;
      await route.fulfill({ response }).catch(() => undefined);
    });
    await button('New item').click();
    const form = page.getByRole('dialog');
    await form.getByText('Shelf', { exact: true }).click();
    await nameField().fill('Metal rack');
    await button('More shelves').click();
    await page.getByText('Metal rack 1, Metal rack 2').waitFor();
    await expect.poll(() => asked).toBe(1);
    await form.getByText('Location', { exact: true }).click();
    await addShelf(4, 'Metal rack 1');
    await form.getByText('Shelf', { exact: true }).click();
    await expect.poll(() => asked).toBeGreaterThan(1);
    released.resolve();
    await page.getByText('Metal rack 2, Metal rack 3').waitFor();
  });

  it.each(SIZES)('adds three with all of their levels at once, and a label for each level, on %s', async (_, size) => {
    await open(`/${basement.code}`, size);
    await button('New item').click();
    await page.getByRole('dialog').getByText('Shelf', { exact: true }).click();
    await nameField().fill('Metal rack');
    expect(await page.getByLabel('levels', { exact: true }).inputValue()).toBe('4');
    await button('More levels').click();
    await button('More shelves').click();
    await button('More shelves').click();
    await page.getByText('Metal rack 1, Metal rack 2, Metal rack 3').waitFor();
    await page.getByText('Wire shelf').click();
    await page.getByRole('checkbox', { name: 'Print 15 labels, one for each level' }).check();
    await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();

    await page.getByText('are in here now.').waitFor();
    await page.getByText('The 15 labels wait until a computer').waitFor();
    const shelves = (await app.running.detail(basement.code)).contents.filter(isShelf);
    expect(shelves.map(({ name, look, portable }) => [name, look, portable])).toEqual(
      [1, 2, 3].map((number) => [`Metal rack ${number}`, 'wire', false]),
    );
    expect((await places()).filter(isTier)).toHaveLength(15);
    const { jobs } = await app.running.get<PrintOverview>('/api/print');
    expect(names(jobs.map(({ thing }) => thing)).reverse()).toEqual(
      [1, 2, 3].flatMap((rack) => [5, 4, 3, 2, 1].map((level) => `Metal rack ${rack}, Level ${level}`)),
    );
  });

  it('can leave out the labels of single levels, and print those of the shelves', async () => {
    await open(`/${basement.code}`);
    await button('New item').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('Shelf', { exact: true }).click();
    await nameField().fill('Metal rack');
    await button('More shelves').click();
    await button('More shelves').click();
    await dialog.getByRole('checkbox', { name: 'Print 12 labels, one for each level' }).check();
    await dialog.getByRole('img', { name: 'Label for loc-example' }).waitFor();
    await button('Choose which labels').click();
    for (const part of await dialog.locator('.nests > ul > li > .nest').all()) {
      const [name, whole] = await Promise.all([part.getByText('Metal rack').boundingBox(), part.locator('.nest-levels').boundingBox()]);
      expect(whole!.y).toBeGreaterThanOrEqual(name!.y + name!.height);
    }
    const level = (rack: number, number: number) =>
      dialog.locator('.nests > ul > li').nth(rack - 1).getByRole('checkbox', { name: `Level ${number}` });
    await level(1, 4).uncheck();
    await dialog.getByRole('checkbox', { name: 'All levels of Metal rack 2' }).uncheck();
    await dialog.getByRole('checkbox', { name: 'Metal rack 3', exact: false }).first().check();
    await dialog.getByRole('checkbox', { name: 'Print 8 labels', exact: true }).waitFor();
    await button('Less levels').click();
    await dialog.getByRole('checkbox', { name: 'Print 7 labels', exact: true }).waitFor();
    await button('Add').click();

    await page.getByText('The 7 labels wait until a computer').waitFor();
    const { jobs } = await app.running.get<PrintOverview>('/api/print');
    expect(names(jobs.map(({ thing }) => thing)).reverse()).toEqual([
      ...[3, 2, 1].map((number) => `Metal rack 1, Level ${number}`),
      'Metal rack 3',
      ...[3, 2, 1].map((number) => `Metal rack 3, Level ${number}`),
    ]);
    expect((await places()).filter(isTier)).toHaveLength(9);
  });

  it('sends nothing when no label is ticked', async () => {
    await open(`/new?in=${basement.code}&as=shelf`);
    await nameField().fill('Metal rack');
    await page.getByRole('checkbox', { name: 'Print 4 labels, one for each level' }).check();
    await button('Choose which labels').click();
    await button('None').click();
    await page.getByRole('checkbox', { name: 'Print 0 labels' }).waitFor();
    await button('Add').click();
    await main().getByRole('heading', { name: 'Metal rack', exact: true }).waitFor();
    expect((await app.running.get<PrintOverview>('/api/print')).jobs).toEqual([]);
  });

  it('shows where they are after the page for adding', async () => {
    await open(`/new?in=${basement.code}&as=shelf`);
    await nameField().fill('Metal rack');
    await button('Add').click();
    await main().getByRole('heading', { name: 'Metal rack', exact: true }).waitFor();
    await open(`/new?in=${basement.code}&as=shelf`);
    await nameField().fill('Metal rack');
    await button('More shelves').click();
    await button('Add').click();
    await main().getByRole('heading', { name: 'Basement' }).waitFor();
    expect(names((await places()).filter(isShelf))).toEqual(['Metal rack', 'Metal rack 1', 'Metal rack 2']);
  });

  it('adds nothing twice when the answer is lost', async () => {
    await open(`/new?in=${basement.code}&as=shelf`);
    await nameField().fill('Metal rack');
    await button('More shelves').click();
    await page.route('**/api/shelves', async (route) => {
      await route.fetch();
      await route.abort();
    });
    await button('Add').click();
    await page.getByText('No connection. Try this save again').waitFor();
    await page.unroute('**/api/shelves');
    await button('Add').click();
    await main().getByRole('heading', { name: 'Basement' }).waitFor();
    expect(names((await places()).filter(isShelf))).toEqual(['Metal rack 1', 'Metal rack 2']);
  });

  it('takes a number that is typed after the old one was deleted', async () => {
    await open(`/new?in=${basement.code}&as=shelf`);
    const levels = page.getByLabel('levels', { exact: true });
    await levels.press('ControlOrMeta+a');
    await levels.press('Backspace');
    await levels.pressSequentially('7');
    await nameField().fill('Tall rack');
    expect(await levels.inputValue()).toBe('7');
    await button('Add').click();
    await main().getByRole('heading', { name: 'Tall rack' }).waitFor();
    expect((await places()).filter(isTier)).toHaveLength(7);
  });
});

describe('stowing on a shelf', () => {
  it.each(SIZES)('offers its levels when the shelf itself is scanned, on %s', async (_, size) => {
    const [shelf, first, second] = await addShelf();
    await open('/stow', size);
    await find('Code or name of the bin', shelf.code);
    await page.getByText(`Choose a level of ${shown(shelf)}.`).waitFor();
    const rows = page.locator('.matches .row');
    expect(await rows.count()).toBe(4);
    expect(await rows.first().innerText()).toContain('Level 4');
    await rows.filter({ hasText: tagOf(second!) }).click();
    await page.waitForURL(`**/stow/${second!.code}`);
    await find('What are you putting in?', tote.code);
    await button(`Put it in Metal rack, ${shown(second!)}`).click();
    await expect.poll(() => pathOf(tote)).toEqual(['Basement', 'Metal rack', 'Level 2']);

    await page.goto('/stow');
    await find('Code or name of the bin', first!.code);
    await page.waitForURL(`**/stow/${first!.code}`);
  });

  it('offers them on the page of the shelf, for stowing, adding and counting', async () => {
    const [shelf, , , third] = await addShelf();
    await app.running.add({ name: 'Drill', parent: third!.id });
    await open(`/${shelf.code}`);
    await page.getByRole('link', { name: 'Stow here' }).click();
    await page.getByRole('heading', { name: 'Which level?' }).waitFor();
    await page.locator('.row').filter({ hasText: tagOf(third!) }).click();
    await page.waitForURL(`**/stow/${third!.code}`);

    await page.goto(`/${shelf.code}`);
    await page.getByRole('link', { name: 'Count' }).click();
    await page.locator('.row').filter({ hasText: tagOf(third!) }).click();
    await main().getByRole('heading', { name: 'Metal rack, Level 3' }).waitFor();
    await page.getByRole('checkbox', { name: /Drill/ }).check();
    await button('Compare (1 ticked)').click();
    await button('Save count').click();
    await page.getByText(`Metal rack, ${shown(third!)} is counted`).waitFor();

    await page.goto(`/${shelf.code}`);
    await button('New item').click();
    await page.getByRole('dialog').locator('.row').filter({ hasText: tagOf(third!) }).click();
    await nameField().fill('Hammer');
    await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    expect(names((await app.running.detail(third!.code)).contents)).toEqual(['Drill', 'Hammer']);
  });
});

it('lists the levels in their order, whatever they and other places are called', async () => {
  const [, ...levels] = await addShelf(8);
  for (const [index, { code, id }] of levels.entries()) {
    await app.running.send('PATCH', `/api/things/${code}`, { name: 'MBXDRAZK'[index]! });
    for (const name of ['C', 'L', 'S', 'Y']) await app.running.add({ type: 'bin', name, parent: id });
  }
  const downwards = levels.map(({ id }) => id).reverse();
  await open('/places', DESKTOP);
  await page.locator(`.branch[data-place="${levels[0]!.id}"]`).waitFor();
  const listed = await page.locator('.branch[data-place]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-place')!));
  expect(listed.filter((id) => downwards.includes(id))).toEqual(downwards);
  await page.goto(`/labels?in=${basement.code}`);
  const queued = page.locator('.labels').getByRole('img', { name: /^Label for/ });
  await queued.nth(7).waitFor();
  expect(await queued.evaluateAll((labels) => labels.map((label) => label.getAttribute('aria-label')!.replace('Label for ', '')))).toEqual(
    levels.map(({ code }) => code).reverse(),
  );
});

describe('moving', () => {
  it('goes to a level through the shelf, and never moves a level', async () => {
    const [shelf, first] = await addShelf();
    await open(`/move?from=${first!.code}`);
    await page.getByText(`${shown(first!)} is a part of ${shown(shelf)}. Move the shelf instead.`).waitFor();
    await find('Code or name to move', tote.code);
    await page.getByText('Move something else').waitFor();
    await page.getByLabel('Code or name of the new place').fill('metal rack');
    await page.locator('.matches .row').filter({ hasText: tagOf(shelf) }).click();
    await page.getByText(`Choose a level of ${shown(shelf)}.`).waitFor();
    await page.locator('.matches .row').filter({ hasText: tagOf(first!) }).click();
    await page.getByText('is now here:').waitFor();
    expect(await pathOf(tote)).toEqual(['Basement', 'Metal rack', 'Level 1']);
  });

  it('drags a tote onto a level, but not onto the shelf, and leaves a level where it is', async () => {
    const [shelf, , , , fourth] = await addShelf();
    await open('/places', OPEN_ON_ITS_SIDE);
    const row = ({ id }: Thing) => page.locator(`.branch[data-place="${id}"]`);
    const middle = async (thing: Thing): Promise<[number, number]> => {
      const { x, y, width, height } = (await row(thing).boundingBox())!;
      return [x + width / 2, y + height / 2];
    };
    await row(tote).waitFor();
    await page.mouse.move(...(await middle(tote)));
    await page.mouse.down();
    await page.mouse.move(...(await middle(shelf)), { steps: 8 });
    await page.locator('.carried').getByText(`Choose a level of ${shown(shelf)}.`).waitFor();
    await row(fourth!).waitFor();
    await page.mouse.move(...(await middle(fourth!)), { steps: 8 });
    await page.locator('.carried').getByText('Onto Metal rack, Level 4').waitFor();
    await page.mouse.up();
    await page.getByText(`${shown(tote)} moved from ${shown(basement)} to Metal rack, ${shown(fourth!)}.`).waitFor();
    expect(await pathOf(tote)).toEqual(['Basement', 'Metal rack', 'Level 4']);

    await page.mouse.move(...(await middle(fourth!)));
    await page.mouse.down();
    await page.mouse.move(...(await middle(basement)), { steps: 8 });
    await page.mouse.up();
    await page.getByText(`${shown(fourth!)} is a part of ${shown(shelf)}. Move the shelf instead.`).waitFor();
    expect(await pathOf(fourth!)).toEqual(['Basement', 'Metal rack']);
  });
});

describe('editing', () => {
  it('turns the locations inside into ordered levels after confirmation and opens their original addresses', async () => {
    const shelf = await app.running.add({ type: 'location', name: 'Hutch', parent: basement.id });
    const high = await app.running.add({ type: 'location', name: 'Art', parent: shelf.id });
    const low = await app.running.add({ type: 'location', name: 'Tools', parent: shelf.id });
    await app.running.move(tote.code, low.id);
    await open(`/${shelf.code}/edit`);
    await page.getByRole('radio', { name: 'Shelf', exact: true }).check();
    expect(await page.getByRole('radio', { name: 'Built-in' }).isChecked()).toBe(true);
    await page.getByRole('combobox', { name: 'Level 1 (bottom)' }).selectOption(low.code);
    expect(await page.getByRole('combobox', { name: 'Level 2', exact: true }).inputValue()).toBe(high.code);
    await button('Save').click();
    await button('Cancel').click();
    expect((await app.running.thing(shelf.code)).type).toBe('location');
    await button('Save').click();
    await button('Make shelf').click();
    await page.locator('.rack-built-in.rack-full').waitFor();
    await page.goto(`/${low.code}`);
    await page.locator('.reach').getByText('Lower door').waitFor();
    expect(await pathOf(tote)).toEqual(['Basement', 'Hutch', 'Tools']);
    await button('Print').click();
    await expect.poll(() => page.getByRole('radio', { name: /^Small/ }).isChecked()).toBe(true);
  });

  it('starts with the levels in the order of their heights, and goes back to locations', async () => {
    const shelf = await app.running.add({ type: 'location', name: 'Hutch', parent: basement.id });
    const places = [];
    for (const [name, elevation] of [['Tools', 'Shelf 1'], ['Paint', 'Shelf 2'], ['Art', 'Shelf 3']] as const) {
      places.push(await app.running.add({ type: 'location', name, elevation, parent: shelf.id }));
    }
    await open(`/${shelf.code}/edit`);
    await page.getByRole('radio', { name: 'Shelf', exact: true }).check();
    for (const [index, { code }] of places.entries()) {
      const level = page.getByRole('combobox', { name: index ? `Level ${index + 1}` : 'Level 1 (bottom)', exact: true });
      expect(await level.inputValue()).toBe(code);
    }
    await button('Save').click();
    await button('Make shelf').click();
    await page.locator('.rack-built-in.rack-full').waitFor();
    expect((await app.running.detail(shelf.code)).contents.map(({ name, tier }) => [name, tier])).toEqual([['Art', 3], ['Paint', 2], ['Tools', 1]]);

    await page.goto(`/${shelf.code}/edit`);
    await page.getByRole('radio', { name: 'Location', exact: true }).check();
    await button('Save').click();
    await page.getByText('Its doors are not kept.').waitFor();
    await button('Make location').click();
    await page.waitForURL(`/${shelf.code}`);
    expect((await app.running.detail(shelf.code)).contents.map(({ type }) => type)).toEqual(['location', 'location', 'location']);
  });

  it('keeps built-in levels on QR labels when the room uses Pole for its other shelves', async () => {
    const [inset, bottom, top] = await addShelf(2, 'Inset');
    await addShelf(2, 'Stand');
    await app.running.send('PATCH', `/api/things/${inset.code}`, { look: 'built-in' });
    await open(`/labels?in=${basement.code}`, OPEN);
    await page.getByRole('combobox', { name: 'Label kind inside Basement' }).selectOption('pole');
    await expect.poll(() => page.getByRole('img', { name: /^Pole label for/ }).count()).toBe(2);
    for (const level of [bottom!, top!]) await page.getByRole('img', { name: `Label for ${level.code}`, exact: true }).waitFor();
  });

  it('fits two doors with one tap and keeps them on their levels when resized', async () => {
    const [shelf] = await addShelf(5);
    await open(`/${shelf.code}/edit`);
    await page.getByText('Built-in', { exact: true }).click();
    expect(await page.getByText('Is it on wheels?').count()).toBe(0);
    expect(await page.getByLabel('Upper door, from level').inputValue()).toBe('3');
    expect(await page.getByLabel('Lower door, to level').inputValue()).toBe('2');
    await button('Save').click();
    await page.locator('.rack-built-in.rack-full').waitFor();
    expect((await app.running.thing(shelf.code)).doors).toEqual([{ from: 1, to: 2 }, { from: 3, to: 5 }]);
    await page.goto(`/${shelf.code}/edit`);
    await page.getByLabel('Lower door, to level').selectOption('1');
    await button('Less levels').click();
    await button('Save').click();
    await page.locator('.rack-built-in.rack-full').waitFor();
    expect((await app.running.thing(shelf.code)).doors).toEqual([{ from: 1, to: 1 }, { from: 3, to: 4 }]);
  });

  it('changes how many levels there are, and says which one is not empty', async () => {
    const [shelf, , , , fourth] = await addShelf();
    await app.running.move(tote.code, fourth!.id);
    await open(`/${shelf.code}/edit`);
    await button('Less levels').click();
    await button('Save').click();
    await page.getByText(`Move everything off ${shown(fourth!)} first.`).waitFor();
    await button('More levels').click();
    await button('More levels').click();
    await page.getByText('Wire shelf').click();
    await page.getByText('Yes', { exact: true }).click();
    await button('Save').click();
    await main().getByRole('heading', { name: 'Metal rack', exact: true }).waitFor();
    expect(await app.running.thing(shelf.code)).toMatchObject({ look: 'wire', portable: true });
    expect(names((await app.running.detail(shelf.code)).contents)).toEqual(['Level 5', 'Level 4', 'Level 3', 'Level 2', 'Level 1']);
  });

  it('leaves a level in its shelf', async () => {
    const [shelf, first] = await addShelf();
    await open(`/${first!.code}`);
    await page.getByRole('link', { name: 'Edit' }).waitFor();
    expect(await page.getByRole('link', { name: 'Move', exact: true }).and(page.locator('main a')).count()).toBe(0);
    await page.goto(`/${first!.code}/edit`);
    await nameField().fill('Heavy things');
    expect(await button('Move it').count()).toBe(0);
    expect(await page.getByRole('button', { name: /Delete/ }).count()).toBe(0);
    await button('Save').click();
    await main().getByRole('heading', { name: 'Heavy things' }).waitFor();
    expect(await app.running.thing(first!.code)).toMatchObject({ name: 'Heavy things', tier: 1, parent: shelf.id });
  });

  it('deletes an empty shelf with its levels', async () => {
    const [shelf] = await addShelf();
    await open(`/${shelf.code}/edit`);
    await main().getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByText('Its levels are deleted too.').waitFor();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await main().getByRole('heading', { name: 'Basement' }).waitFor();
    expect(names(await places())).toEqual(['Basement', 'Cable tote']);
  });
});

describe('the drawing of a shelf', () => {
  it.each([...SIZES, ['an open phone', OPEN] as const])('marks a built-in level, its door and a bin on %s', async (_, size) => {
    const [shelf, first, , third] = await addShelf(5);
    await app.running.move(tote.code, third!.id);
    await app.running.send('PATCH', `/api/things/${shelf.code}`, { look: 'built-in', doors: [{ from: 1, to: 2 }, { from: 3, to: 5 }] });
    await open(`/${shelf.code}`, size);
    const rack = page.locator('.rack-built-in.rack-full').first();
    await rack.locator('.rack-door').first().waitFor();
    expect(await rack.locator('.door-top').count()).toBe(2);
    expect(await rack.locator('.door-bottom').count()).toBe(2);
    expect(await rack.locator('.rack-divider').innerText()).toContain('Level 3');
    expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
    await rack.locator('.box').click();
    const reach = page.locator('.reach').first();
    await reach.getByText('Upper door').waitFor();
    expect(await reach.locator('.rack-built-in .rack-marked .box-marked').count()).toBe(1);
    await page.goto(`/${first!.code}`);
    await reach.getByText('Lower door').waitFor();
    await page.goto(`/labels?in=${shelf.code}`);
    const small = page.getByRole('radio', { name: /^Small/ });
    await expect.poll(() => small.isChecked()).toBe(true);
    await page.getByRole('radio', { name: /^Big/ }).check();
    expect(await page.getByRole('combobox', { name: /Label kind for Level/ }).count()).toBe(0);
  });

  it.each([...SIZES, ['an open phone', OPEN] as const])('never covers the name of a level, whatever stands above and below it, on %s', async (_, size) => {
    const doors = [{ from: 1, to: 1 }, { from: 2, to: 3 }];
    for (const more of [{}, { look: 'wire', portable: true }, { look: 'built-in', doors }]) {
      const [shelf, first, second, third] = await addShelf(3);
      await app.running.send('PATCH', `/api/things/${shelf.code}`, more);
      for (const level of [first!, second!, third!]) {
        await app.running.add({ type: 'bin', name: 'Winter clothes of everybody', parent: level.id, binColor: 'blue' });
        await app.running.add({ type: 'bin', name: 'Extension cords', parent: level.id, portable: true });
        await app.running.add({ name: 'Marble', parent: level.id });
        await app.running.add({ name: 'Needle', parent: level.id });
      }
      await open(`/${shelf.code}`, size);
      await page.locator('.rack-full .box').first().waitFor();
      const covered = await page.evaluate<string[]>(`(() => {
        const sizeOf = (item) => {
          const { left, top, right, bottom } = item.getBoundingClientRect();
          return { left, top, right, bottom };
        };
        const boxes = [...document.querySelectorAll('.rack-full .box')].map(sizeOf);
        return [...document.querySelectorAll('.rack-full .rack-plate')].filter((plate) => {
          const { left, top, right, bottom } = sizeOf(plate);
          return boxes.some((box) => box.left < right && box.right > left && box.top < bottom && box.bottom > top);
        }).map((plate) => plate.textContent);
      })()`);
      expect(covered).toEqual([]);
    }
  });

  it('hangs each door in one piece beside its levels', async () => {
    const [shelf] = await addShelf(5);
    await app.running.send('PATCH', `/api/things/${shelf.code}`, { look: 'built-in', doors: [{ from: 1, to: 2 }, { from: 3, to: 5 }] });
    await open(`/${shelf.code}`);
    const levels = page.locator('.rack-full > .rack-level');
    const doors = page.locator('.rack-full > .rack-door');
    await doors.first().waitFor();
    expect(await doors.count()).toBe(2);
    const [lower, upper] = [(await doors.first().boundingBox())!, (await doors.last().boundingBox())!];
    const [highest, , third, second, lowest] = await Promise.all((await levels.all()).map(async (level) => (await level.boundingBox())!));
    expect(upper.y).toBeCloseTo(highest!.y, 0);
    expect(upper.y + upper.height).toBeLessThan(third!.y + third!.height);
    expect(upper.y + upper.height).toBeGreaterThan(third!.y + third!.height / 2);
    expect(lower.y).toBeCloseTo(second!.y, 0);
    expect(lower.y + lower.height).toBeCloseTo(lowest!.y + lowest!.height, 0);
    for (const door of [lower, upper]) expect(door.x).toBeCloseTo(highest!.x + highest!.width, 0);
    expect(await page.locator('.rack-full').getByRole('listitem').count()).toBe(5);
  });

  const drawing = () => page.locator('.rack-full');
  const box = (thing: Thing) => drawing().locator('.box').filter({ hasText: tagOf(thing) });
  const fill = async (level: Thing, count: number, type: 'bin' | 'consumable' = 'bin') => {
    const added: Thing[] = [];
    for (let number = 1; number <= count; number++) added.push(await app.running.add({ type, name: `Thing ${number}`, parent: level.id }));
    return added;
  };

  it.each([...SIZES, ['an open phone', OPEN] as const])('has the levels in their order with the things on them, on %s', async (_, size) => {
    const [shelf, first, second, , fourth] = await addShelf();
    await app.running.move(tote.code, fourth!.id);
    await fill(second!, 14);
    const [jar] = await fill(first!, 1, 'consumable');
    await open(`/${shelf.code}`, size);
    await drawing().waitFor();
    expect(await drawing().locator('.rack-plate').allInnerTexts()).toEqual(
      [4, 3, 2, 1].map((number) => expect.stringContaining(`Level ${number}`)),
    );
    const top = async (thing: Thing) => (await box(thing).boundingBox())!;
    expect((await top(tote)).y).toBeLessThan((await top(jar!)).y);
    const drawn = await drawing().locator('.rack-level').nth(2).locator('.box').count();
    expect(drawn).toBeGreaterThan(1);
    await drawing().getByText(`+${14 - drawn}`, { exact: true }).waitFor();
    const within = await page.evaluate<boolean>(`(() => {
      const { left, right } = document.querySelector('.rack-full').getBoundingClientRect();
      return [...document.querySelectorAll('.rack-full .rack-things > li')].every((item) => {
        const box = item.getBoundingClientRect();
        return box.left >= left && box.right <= right;
      }) && document.documentElement.scrollWidth <= innerWidth;
    })()`);
    expect(within).toBe(true);

    await box(tote).click();
    await page.waitForURL(`**/${tote.code}?in=${fourth!.code}`);
  });

  it('opens a level from its free part, and stows from an empty one', async () => {
    const [shelf, first, second] = await addShelf();
    await app.running.move(tote.code, first!.id);
    await open(`/${shelf.code}`);
    const level = drawing().locator('.rack-level').filter({ hasText: tagOf(first!) });
    await level.scrollIntoViewIfNeeded();
    const { width } = (await level.boundingBox())!;
    await level.click({ position: { x: width - 40, y: 40 } });
    await page.waitForURL(`**/${first!.code}`);
    await page.goto(`/${shelf.code}`);
    await page.getByRole('link', { name: 'Stow on Level 2' }).click();
    await page.waitForURL(`**/stow/${second!.code}`);
  });

  it('works with the keyboard', async () => {
    const [shelf, , , , fourth] = await addShelf();
    await app.running.move(tote.code, fourth!.id);
    await open(`/${shelf.code}`);
    await drawing().getByRole('link', { name: `${shown(fourth!)}, 1 thing` }).focus();
    await page.keyboard.press('Tab');
    expect(await page.evaluate('document.activeElement.textContent')).toContain(tagOf(tote));
    await page.keyboard.press('Enter');
    await page.waitForURL(`**/${tote.code}?in=${fourth!.code}`);
  });

  it.each([1, 10])('draws %i levels', async (tiers) => {
    const [shelf] = await addShelf(tiers);
    await open(`/${shelf.code}`);
    await drawing().waitFor();
    expect(await drawing().locator('.rack-level').count()).toBe(tiers);
  });

  it('stands on wheels only when it is portable', async () => {
    const [shelf] = await addShelf();
    await open(`/${shelf.code}`);
    await drawing().waitFor();
    expect(await page.locator('.rack-full.rack-rolling').count()).toBe(0);
    await app.running.send('PATCH', `/api/things/${shelf.code}`, { portable: true, look: 'wire' });
    await page.reload();
    await page.locator('.rack-full.rack-rolling.rack-wire').waitFor();
  });

  it.each(SIZES)('shows the shelves of a place beside each other on one floor, on %s', async (_, size) => {
    const [short] = await addShelf(4, 'Short rack');
    const [tall, , second] = await addShelf(5, 'Tall rack');
    await fill(second!, 30);
    await open(`/${basement.code}`, size);
    const racks = page.locator('.racks > li');
    await expect.poll(() => racks.count()).toBe(2);
    const floors = await racks.locator('.rack').evaluateAll((each) => each.map((rack) => Math.round(rack.getBoundingClientRect().bottom)));
    expect(floors[0]).toBe(floors[1]);
    const inside = await racks.nth(1).evaluate((item) => {
      const rack = item.querySelector('.rack')!.getBoundingClientRect();
      return [...item.querySelectorAll('.box, .rack-more')].every((box) => box.getBoundingClientRect().right <= rack.right);
    });
    expect(inside).toBe(true);
    const row = (thing: Thing) => page.locator('a.row').filter({ hasText: tagOf(thing) });
    await row(tote).waitFor();
    for (const rack of [short, tall]) expect(await row(rack).count()).toBe(0);
    await page.getByRole('link', { name: 'Tall rack' }).and(racks.locator('a')).click();
    await page.waitForURL(`**/${tall.code}`);
    await drawing().waitFor();
  });

  it('shows where to reach for something that was searched, also inside a tote', async () => {
    const [shelf, , second] = await addShelf(5);
    await app.running.move(tote.code, second!.id);
    const cable = await app.running.add({ name: 'HDMI cable', parent: tote.id });
    await open('/?q=hdmi');
    await page.getByRole('link', { name: /HDMI cable/ }).click();
    const reach = page.locator('.reach');
    await reach.waitFor();
    expect(await reach.innerText()).toMatch(/Level 2#\w+\s+Metal rack/);
    expect(await reach.locator('.rack-level').evaluateAll((levels) => levels.map((level) => level.classList.contains('rack-marked')))).toEqual(
      [false, false, false, true, false],
    );
    expect((await app.running.thing(cable.code)).parent).toBe(tote.id);
    await reach.click();
    await page.waitForURL(`**/${shelf.code}?at=${tote.code}`);
    await page.locator('.rack-full .box-marked').waitFor();
    await expect
      .poll(async () => {
        const { y, height } = (await box(tote).boundingBox())!;
        return y >= 0 && y + height <= (await page.locator('.tabs').boundingBox())!.y;
      })
      .toBe(true);
  });
});
