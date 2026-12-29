import { describe, expect, it } from 'vitest';
import {
  address,
  app,
  carried,
  context,
  house,
  kitchen,
  lift,
  middle,
  notice,
  open,
  OPEN_PHONE_ON_ITS_SIDE,
  over,
  page,
  pathOf,
  PHONE,
  PHONE_ON_ITS_SIDE,
  row,
  shelf,
  testDragging,
  testEdges,
  tote,
  undo,
  type Pointer,
} from './drag-browser-fixture.js';
import { shown } from './helpers.js';

/** The browser takes these for a finger, so it also scrolls and opens the menu of a held link. */
async function finger(): Promise<Pointer> {
  const session = await context.newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: { x: number; y: number }[]) =>
    session.send('Input.dispatchTouchEvent', { type, touchPoints });
  let from = { x: 0, y: 0 };
  return {
    down: (x, y) => {
      from = { x, y };
      return send('touchStart', [from]);
    },
    move: async (x, y) => {
      const steps = 6;
      for (let step = 1; step <= steps; step++) {
        await send('touchMove', [{ x: from.x + ((x - from.x) * step) / steps, y: from.y + ((y - from.y) * step) / steps }]);
        await page.waitForTimeout(16);
      }
      from = { x, y };
    },
    up: () => send('touchEnd', []),
  };
}

describe('dragging with a finger', () => {
  testDragging(finger, [
    ['a phone', () => '/places', PHONE],
    ['a phone on its side', () => '/places', PHONE_ON_ITS_SIDE],
    ['an open phone on its side', () => '/places', OPEN_PHONE_ON_ITS_SIDE],
    ['the tree next to the page of an open phone', () => `/${kitchen.code}`, OPEN_PHONE_ON_ITS_SIDE],
  ]);

  it('scrolls the page near its edges', () => testEdges(finger, '/places', PHONE));

  it('only moves the box held and pulled after scrolling back from a previous move', async () => {
    const first = await app.running.add({ type: 'bin', name: 'Box 1' });
    const next = await app.running.add({ type: 'bin', name: 'Box 2' });
    for (let n = 1; n <= 20; n++) await app.running.add({ type: 'bin', name: `Spare ${n}`, parent: house.id });
    await open('/places', { width: 951, height: 669 });
    const pointer = await finger();
    await lift(pointer, first);
    await over(pointer, house);
    await pointer.up();
    await expect.poll(() => pathOf(first)).toEqual(['House']);

    await page.clock.install();
    await page.evaluate('scrollTo(0, 0)');
    const [x, y] = await middle(next);
    const offset = (await middle(shelf))[1] - y;
    const back = () => page.evaluate('scrollTo(0, 0)');
    const down = async () => {
      await page.evaluate(`scrollTo(0, ${offset})`);
      await pointer.down(x, y);
    };
    await down();
    await back();
    await page.clock.runFor(500);
    expect(await carried().count()).toBe(0);
    await pointer.up();

    await down();
    await carried().getByText(shown(shelf)).waitFor();
    await back();
    await pointer.up();
    await carried().waitFor({ state: 'detached' });
    await lift(pointer, next);
    expect(await carried().locator('b').textContent()).toContain(next.name);
    await over(pointer, house);
    await pointer.up();
    await expect.poll(() => pathOf(next)).toEqual(['House']);
    expect(await pathOf(shelf)).toEqual(['House', 'Garage']);
  });

  it('replaces a stale press when a new finger comes down', async () => {
    await open('/places', PHONE);
    const [clientX, clientY] = await middle(tote);
    await row(kitchen).getByRole('link').dispatchEvent('pointerdown', { pointerType: 'touch', pointerId: 123, isPrimary: true, clientX, clientY });
    await carried().getByText(shown(tote)).waitFor();
    const pointer = await finger();
    await lift(pointer, shelf);
    await carried().getByText(shown(shelf)).waitFor();
    await pointer.up();
    await carried().waitFor({ state: 'detached' });
    expect(await pathOf(tote)).toEqual(['House', 'Garage']);
  });

  it('does not open a place that is only held for a while', async () => {
    await open('/places', PHONE);
    const pointer = await finger();
    await lift(pointer, shelf);
    await pointer.up();
    await carried().waitFor({ state: 'detached' });
    await page.waitForTimeout(100);
    expect([address(), await notice().count(), await page.getByRole('dialog').count()]).toEqual(['/places', 0, 0]);
  });

  it('opens a place with a tap', async () => {
    await open('/places', PHONE);
    await row(tote).getByRole('link').tap();
    await page.waitForURL(`**/${tote.code}`);
  });

  it('opens the place that was moved with a tap on its name, and offers Undo there until its time is up', async () => {
    await open('/places', PHONE);
    await page.clock.install();
    await page.reload();
    await row(house).waitFor();
    const pointer = await finger();
    await lift(pointer, tote);
    await over(pointer, kitchen);
    await pointer.up();
    await notice().getByRole('link', { name: shown(tote) }).tap();
    await page.waitForURL(`**/${tote.code}`);
    expect(await undo().count()).toBe(1);
    await page.clock.runFor(21_000);
    await notice().waitFor({ state: 'detached' });
  });

  it('scrolls without picking anything up', async () => {
    for (let number = 1; number <= 20; number++) await app.running.add({ type: 'bin', name: `Box ${number}`, parent: house.id });
    await open('/places', PHONE);
    const pointer = await finger();
    await pointer.down(180, 400);
    await pointer.move(180, 150);
    expect(await page.evaluate<number>('scrollY')).toBeGreaterThan(150);
    await page.waitForTimeout(500);
    expect(await carried().count()).toBe(0);
    await pointer.up();
    expect([await notice().count(), address()]).toEqual([0, '/places']);
  });
});
