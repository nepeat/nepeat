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
  question,
  row,
  shelf,
  shownIn,
  testDragging,
  testEdges,
  tote,
  undo,
  type Pointer,
} from './drag-browser-fixture.js';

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
    await carried().getByText('Let go to leave it where it is').waitFor();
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
    await notice().getByText('Tote moved from Garage to Kitchen.').waitFor();
    expect(await row(crate).count()).toBe(0);

    await lift(pointer, tote);
    await over(pointer, shelf);
    await pointer.up();
    await notice().getByText('Tote moved from Kitchen to Shelf.').waitFor();
    expect(await shownIn(tote)).toEqual(['House', 'Garage', 'Shelf']);
  });

  it('scrolls the tree near its edges', () => testEdges(mouse, kitchenPage(), DESKTOP));

  it('does not take a location into a bin, and asks nothing', async () => {
    await open('/places', DESKTOP);
    const pointer = await mouse();
    await lift(pointer, kitchen);
    expect(await row(garage).getAttribute('data-drop')).toBeNull();
    await over(pointer, tote);
    await carried().getByText('Kitchen is a location and cannot go into a bin.').waitFor();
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
    const asked = question('Garage is stationary. Move it to the top level?');
    await asked.waitFor();
    // As from a scanner that types. Nothing has the focus, so this is no answer.
    await page.keyboard.press('Enter');
    expect(await asked.count()).toBe(1);
    await page.keyboard.press('Escape');
    await asked.waitFor({ state: 'detached' });
    expect([await notice().count(), await pathOf(garage), address()]).toEqual([0, ['House'], kitchenPage()]);
  });

  it('asks the same on the Move page, which a stationary place links to', async () => {
    await open(`/${shelf.code}`, DESKTOP);
    await page.locator('main').getByRole('link', { name: 'Move', exact: true }).click();
    await page.getByRole('button', { name: 'Move something else' }).waitFor();
    const field = page.getByRole('textbox', { name: 'Code or name of the new place' });
    const asked = question('Shelf is stationary. Move it to Kitchen?');
    for (const answer of ['Cancel', 'Move']) {
      await field.fill(kitchen.code);
      await field.press('Enter');
      await asked.waitFor();
      expect(await pathOf(shelf)).toEqual(['House', 'Garage']);
      await asked.getByRole('button', { name: answer, exact: true }).click();
      await asked.waitFor({ state: 'detached' });
    }
    await page.getByText('is now here:').waitFor();
    expect(await pathOf(shelf)).toEqual(['House', 'Kitchen']);
  });

  it('leaves an asset that holds something to the Move page', async () => {
    const server = await app.running.add({ name: 'Server', parent: garage.code });
    await app.running.db.run('UPDATE things SET parent = ? WHERE code = ?', server.code, tote.code);
    await open('/places', DESKTOP);
    const pointer = await mouse();
    await pointer.down(...(await middle(server)));
    await notice().getByText('Server is an asset. Only locations and bins can be dragged.').waitFor();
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
    await notice().getByText(`Tote was not moved. ${kitchen.code} does not exist`).waitFor();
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
    await notice().getByText('Tote was not moved. No connection.').waitFor();
    expect(await shownIn(tote)).toEqual(['House', 'Garage']);
  });

  it('keeps Undo on the next page, and refuses it when the place was moved again', async () => {
    await open('/places', DESKTOP);
    const pointer = await mouse();
    await lift(pointer, tote);
    await over(pointer, kitchen);
    await pointer.up();
    await notice().getByText('Tote moved from Garage to Kitchen.').waitFor();
    await page.getByRole('link', { name: 'History' }).click();
    await app.running.move(tote.code, car.code);
    await undo().click();
    await notice().getByText('Tote was not put back. Tote was moved or counted again since then.').waitFor();
    expect(await pathOf(tote)).toEqual(['Car']);
  });
});
