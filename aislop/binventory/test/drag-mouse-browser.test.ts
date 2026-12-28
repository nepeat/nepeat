import { describe, expect, it } from 'vitest';
import {
  address,
  app,
  car,
  carried,
  crate,
  DESKTOP,
  garage,
  kitchen,
  lift,
  middle,
  notice,
  open,
  OPEN_PHONE,
  over,
  overTopLevel,
  page,
  pathOf,
  pouch,
  question,
  row,
  shelf,
  shownIn,
  testDragging,
  testEdges,
  tote,
  undo,
  withTags,
  type Pointer,
} from './drag-browser-fixture.js';
import { shown, tagOf } from './helpers.js';

const mouse = async (): Promise<Pointer> => ({
  down: async (x, y) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 8, y, { steps: 2 });
  },
  move: (x, y) => page.mouse.move(x, y, { steps: 6 }),
  up: () => page.mouse.up(),
});
const kitchenPage = () => `/${kitchen.code}`;

describe('dragging with the mouse', () => {
  testDragging(mouse, [
    ['an open phone', () => '/places', OPEN_PHONE],
    ['a desktop', () => '/places', DESKTOP],
    ['a desktop with an open place', kitchenPage, DESKTOP],
  ]);

  it('keeps the floating label inside the safe area near the screen edges', async () => {
    await open('/places', OPEN_PHONE);
    await page.addStyleTag({ content: ':root { --inset-right: 54px; --inset-bottom: 34px }' });
    const pointer = await mouse();
    await lift(pointer, tote);
    await pointer.move(OPEN_PHONE.width - 1, OPEN_PHONE.height - 1);
    const label = (await carried().boundingBox())!;
    expect(label.x + label.width).toBeLessThan(OPEN_PHONE.width - 54);
    expect(label.y + label.height).toBeLessThan(OPEN_PHONE.height - 34);
    await page.keyboard.press('Escape');
    await pointer.up();
  });

  it('stops at Escape, which closes nothing, and outside of the tree', async () => {
    await open(kitchenPage(), DESKTOP);
    const pointer = await mouse();
    await lift(pointer, tote);
    await over(pointer, kitchen);
    await page.keyboard.press('Escape');
    await carried().waitFor({ state: 'detached' });
    await pointer.up();

    await lift(pointer, tote);
    await pointer.move(1300, 500);
    await carried().getByText(withTags('Let go to leave it where it is')).waitFor();
    await pointer.up();
    await carried().waitFor({ state: 'detached' });
    expect([await notice().count(), await pathOf(tote), address()]).toEqual([0, ['House', 'Garage'], kitchenPage()]);
    await row(garage).getByRole('link').click();
    await page.waitForURL(`**/${garage.code}`);
  });

  it('folds a place again if nothing was dropped in it, and shows what is in one that was dropped on', async () => {
    await open('/places', DESKTOP);
    const pointer = await mouse();
    await lift(pointer, tote);
    await over(pointer, shelf);
    await row(crate).waitFor();
    await over(pointer, kitchen);
    await pointer.up();
    await notice().getByText(withTags('Tote moved from Garage to Kitchen.')).waitFor();
    expect(await row(crate).count()).toBe(0);

    await lift(pointer, tote);
    await over(pointer, shelf);
    await pointer.up();
    await notice().getByText(withTags('Tote moved from Kitchen to Shelf.')).waitFor();
    expect(await shownIn(tote)).toEqual(['House', 'Garage', 'Shelf']);
  });

  it('scrolls the tree near its edges', () => testEdges(mouse, kitchenPage(), DESKTOP));

  it('does not take a location into a bin, and asks nothing', async () => {
    await open('/places', DESKTOP);
    const pointer = await mouse();
    await lift(pointer, kitchen);
    expect(await row(garage).getAttribute('data-drop')).toBeNull();
    await over(pointer, tote);
    await carried().getByText(withTags('Kitchen is a location and cannot go into a bin.')).waitFor();
    expect(await row(tote).getAttribute('data-drop')).toBe('refused');
    await pointer.up();
    await carried().waitFor({ state: 'detached' });
    expect([await page.getByRole('dialog').count(), await notice().count(), await pathOf(kitchen)]).toEqual([0, 0, ['House']]);
  });

  it('takes Escape for a no when it asks about a stationary place', async () => {
    await open(kitchenPage(), DESKTOP);
    const pointer = await mouse();
    await lift(pointer, garage);
    await overTopLevel(pointer);
    await pointer.up();
    const asked = question(withTags('Garage is stationary. Move it out of House?'));
    await asked.waitFor();
    // As from a scanner that types. Nothing has the focus, so this is no answer.
    await page.keyboard.press('Enter');
    expect(await asked.count()).toBe(1);
    await page.keyboard.press('Escape');
    await asked.waitFor({ state: 'detached' });
    expect([await notice().count(), await pathOf(garage), address()]).toEqual([0, ['House'], kitchenPage()]);
  });

  it('asks the same on the Move page, which a stationary place links to', async () => {
    await open(`/${garage.code}`, DESKTOP);
    await page.locator('main').getByRole('link', { name: 'Move', exact: true }).click();
    await page.getByRole('button', { name: 'Move something else' }).waitFor();
    const field = page.getByRole('textbox', { name: 'Code or name of the new place' });
    const asked = question(withTags('Garage is stationary. Move it to Kitchen?'));
    for (const answer of ['Cancel', 'Move']) {
      await field.fill(kitchen.code);
      await field.press('Enter');
      await asked.waitFor();
      expect(await pathOf(garage)).toEqual(['House']);
      await asked.getByRole('button', { name: answer, exact: true }).click();
      await asked.waitFor({ state: 'detached' });
    }
    await page.getByText('is now here:').waitFor();
    expect(await pathOf(garage)).toEqual(['House', 'Kitchen']);
  });

  it('moves a stationary bin directly on the Move page', async () => {
    await open(`/${shelf.code}`, DESKTOP);
    await page.locator('main').getByRole('link', { name: 'Move', exact: true }).click();
    const field = page.getByRole('textbox', { name: 'Code or name of the new place' });
    await field.fill(kitchen.code);
    await field.press('Enter');
    await page.getByText('is now here:').waitFor();
    expect(await page.getByRole('dialog').count()).toBe(0);
    expect(await pathOf(shelf)).toEqual(['House', 'Kitchen']);
  });

  it('uses the same destinations and question when moving a stationary place from Edit', async () => {
    const box = await app.running.add({ name: 'Toolbox', holdsThings: true });
    for (const [source, target] of [[kitchen, car], [shelf, car], [shelf, box]] as const) {
      await open(`/${source.code}/edit`, DESKTOP);
      const before = await pathOf(source);
      await page.getByRole('button', { name: 'Move it' }).click();
      if (source.type === 'location') {
        await page.getByRole('button', { name: 'Let it stand on its own' }).click();
        await question(withTags(`${source.name} is stationary. Move it out of House?`)).getByText('Cancel').click();
        expect(await pathOf(source)).toEqual(before);
      }

      const field = page.getByLabel('Code or name of the place');
      await field.fill(target.code);
      await field.press('Enter');
      if (source.type === 'location') {
        const asked = question(withTags(`${source.name} is stationary. Move it to ${target.name}?`));
        await asked.waitFor();
        expect(await pathOf(source)).toEqual(before);
        await asked.getByRole('button', { name: 'Move', exact: true }).click();
      }
      await page.waitForURL(`**/${source.code}`);
      expect(await app.running.thing(source.code)).toMatchObject({ parent: target.id, portable: false });
    }
  });

  it('does not move a place from a different parent while the question is open', async () => {
    await open('/places', DESKTOP);
    const pointer = await mouse();
    await lift(pointer, garage);
    await over(pointer, kitchen);
    await pointer.up();
    const asked = question(withTags('Garage is stationary. Move it to Kitchen?'));
    await asked.waitFor();
    await app.running.move(garage.code, car.id, { moveStationary: true });
    await expect.poll(() => shownIn(garage)).toEqual(['Car']);
    await asked.getByRole('button', { name: 'Move', exact: true }).click();
    await notice().getByText(withTags('Garage has moved since then')).waitFor();
    expect(await pathOf(garage)).toEqual(['Car']);
  });

  it('leaves an asset that holds something to the Move page', async () => {
    const server = await app.running.add({ name: 'Server', parent: garage.id });
    await app.running.db.run('UPDATE things SET parent_id = ? WHERE id = ?', server.id, tote.id);
    await open('/places', DESKTOP);
    const pointer = await mouse();
    await pointer.down(...(await middle(server)));
    await notice().getByText(`${shown(server)} is an asset. Only locations and bins can be dragged.`).waitFor();
    await pointer.up();
    await notice().getByRole('link', { name: 'Move it' }).click();
    await page.getByRole('button', { name: 'Move something else' }).waitFor();
  });

  it('goes back and says why when the server refuses', async () => {
    await open('/places', DESKTOP);
    const pointer = await mouse();
    await lift(pointer, tote);
    await over(pointer, kitchen);
    await app.running.request(`/api/things/${kitchen.code}`, { method: 'DELETE' });
    await pointer.up();
    await notice().getByText(`${shown(tote)} was not moved. ${tagOf(kitchen)} does not exist`).waitFor();
    await expect.poll(() => row(kitchen).count()).toBe(0);
    expect(await shownIn(tote)).toEqual(['House', 'Garage']);
  });

  it('shows the move before the server has answered, and goes back without a connection', async () => {
    await open('/places', DESKTOP);
    let fail = () => {};
    await page.route('**/move', async (route) => {
      await new Promise<void>((resolve) => (fail = resolve));
      await route.abort();
    });
    const pointer = await mouse();
    await lift(pointer, tote);
    await over(pointer, kitchen);
    await pointer.up();
    await expect.poll(() => shownIn(tote)).toEqual(['House', 'Kitchen']);
    expect([await notice().count(), await pathOf(tote)]).toEqual([0, ['House', 'Garage']]);
    fail();
    await notice().getByText(withTags('Tote was not moved. No connection.')).waitFor();
    expect(await shownIn(tote)).toEqual(['House', 'Garage']);
  });

  it('keeps Undo on the next page, and refuses it when the place was moved again', async () => {
    await open('/places', DESKTOP);
    const pointer = await mouse();
    await lift(pointer, tote);
    await over(pointer, kitchen);
    await pointer.up();
    await notice().getByText(withTags('Tote moved from Garage to Kitchen.')).waitFor();
    await page.getByRole('link', { name: 'History' }).click();
    await app.running.move(tote.code, car.id);
    await undo().click();
    await notice().getByText(withTags('Tote was not put back. Tote was moved or counted again since then.')).waitFor();
    expect(await pathOf(tote)).toEqual(['Car']);
  });
});

it('keeps a move made after a count was reviewed, and lets the person start over', async () => {
  await open(`/${tote.code}`, DESKTOP);
  await page.locator('main').getByRole('link', { name: 'Count' }).click();
  await page.getByRole('checkbox', { name: /Pouch/ }).check();
  await page.getByRole('button', { name: 'Compare (1 ticked)' }).click();
  await app.running.move(pouch.code, car.id);
  await page.getByRole('button', { name: 'Save count' }).click();
  await page.getByText(/What is recorded has changed/).waitFor();
  expect(await pathOf(pouch)).toEqual(['Car']);
  await page.getByRole('button', { name: 'Start over' }).click();
  await question('Discard the ticks in this count and start over?').getByRole('button', { name: 'Start over' }).click();
  await page.getByRole('button', { name: 'Compare (0 ticked)' }).waitFor();
});

it('treats a Move link reached via Back as a source, not as a destination', async () => {
  await open(kitchenPage(), DESKTOP);
  await page.locator('main').getByRole('link', { name: 'Move', exact: true }).click();
  await page.locator('.moving').getByText('Kitchen').waitFor();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Move' }).click();
  const field = page.getByRole('textbox', { name: 'Code or name to move' });
  await field.fill(tote.code);
  await field.press('Enter');
  await page.locator('.moving').getByText('Tote').waitFor();
  await page.goBack();
  await page.locator('.moving').getByText('Kitchen').waitFor();
  expect(await pathOf(tote)).toEqual(['House', 'Garage']);
});
