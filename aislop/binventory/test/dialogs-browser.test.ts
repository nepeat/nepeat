import type { Browser, Locator, Page } from 'playwright-core';
import { afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { shown } from './helpers.js';

const OPEN_ON_ITS_SIDE = { width: 951, height: 585 };
const OPEN = { width: 669, height: 867 };
const CLOSED = { width: 382, height: 580 };
const DESKTOP = { width: 1104, height: 800 };
const SIZES = [
  ['an open phone on its side', OPEN_ON_ITS_SIDE],
  ['an open phone', OPEN],
  ['a closed phone', CLOSED],
  ['a desktop', DESKTOP],
] as const;
const POINTERS = ['tap', 'click'] as const;
const EVERYWHERE = SIZES.flatMap(([name, size]) => POINTERS.map((how) => [how, name, size] as const));

/** Longer than a double tap, whose second half does not count. */
const A_MOMENT = 400;

const site = inject('site');
let browser: Browser;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let hall: Thing;
let shelf: Thing;
let tote: Thing;
let lamp: Thing;
let problems: string[];

vi.setConfig({ testTimeout: 40_000, hookTimeout: 60_000 });

beforeAll(async () => {
  browser = await openChromium();
});
beforeEach(async () => {
  app = await serveBrowserApp(site);
  problems = [];
  hall = await app.running.add({ type: 'location', name: 'Hall' });
  shelf = await app.running.add({ type: 'bin', name: 'Shelf', parent: hall.id });
  tote = await app.running.add({ type: 'bin', name: 'Tote', parent: shelf.id, portable: true });
  lamp = await app.running.add({ type: 'asset', name: 'Lamp', parent: tote.id, serialNumber: 'EX-1' });
  for (let number = 1; number <= 12; number++) await app.running.add({ type: 'consumable', name: `Jar ${number}`, parent: tote.id });
});
afterEach(async () => {
  await page?.context().close();
  await app?.close();
  expect(problems).toEqual([]);
});

/** Opens /scan first, so that there is a page to go back to. */
async function open(path: string, viewport: { width: number; height: number } = CLOSED) {
  const context = await browser.newContext({ baseURL: app.address, viewport, hasTouch: true });
  page = await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('dialog', (dialog) => {
    problems.push(`The browser asked: ${dialog.message()}`);
    void dialog.dismiss();
  });
  await page.goto('/scan');
  await page.goto(path);
}
const dialog = (name: string) => page.getByRole('dialog', { name });
const button = (name: string, within: Page | Locator = page) => within.getByRole('button', { name, exact: true });
const isGone = (part: Locator) => part.waitFor({ state: 'detached' });
const focused = () => page.evaluate('document.activeElement.textContent.trim()');
const address = () => new URL(page.url()).pathname;
/** One step back leads to the page before, so the dialog has left nothing in the history. */
async function goBackToScan() {
  await expect.poll(() => page.evaluate('history.state')).toBe(null);
  await page.goBack();
  await page.waitForURL('**/scan');
}
const press = (how: 'tap' | 'click', x: number, y: number) => (how === 'tap' ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));

/** Somewhere next to the dialog, on something that does something when it is pressed, if there is any. */
async function outside(part: Locator): Promise<[number, number]> {
  await part.waitFor();
  await page.waitForTimeout(A_MOMENT);
  const { width: right, height: bottom } = page.viewportSize()!;
  const over = (await part.boundingBox())!;
  const isFree = ([x, y]: [number, number]) =>
    x > 0 && y > 0 && x < right && y < bottom && (x < over.x - 1 || x > over.x + over.width + 1 || y < over.y - 1 || y > over.y + over.height + 1);
  for (const each of await page.locator('#app a, #app button').all()) {
    const { x, y, width, height } = (await each.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
    const spots: [number, number][] = [x + width / 2, x + 3, x + width - 3].map((at) => [at, y + height / 2]);
    const spot = width > 0 && spots.find(isFree);
    if (spot) return spot;
  }
  return [over.x / 2, bottom / 2];
}
const pressOutside = async (part: Locator, how: 'tap' | 'click' = 'tap') => press(how, ...(await outside(part)));

async function checkEdges(part: Locator) {
  const gaps: Record<string, number> = await part.evaluate(async (panel) => {
    await panel.ownerDocument.fonts.ready;
    panel.scrollTop = 0;
    const frame = panel.getBoundingClientRect();
    const sticky = panel.querySelector('.sticky');
    const first = panel.querySelector('header')!.getBoundingClientRect();
    const pinned = sticky?.lastElementChild?.getBoundingClientRect();
    panel.scrollTop = panel.scrollHeight;
    const controls = [...panel.querySelectorAll('button, a, input, select, textarea, p, h2, img')]
      .map((part) => part.getBoundingClientRect())
      .filter(({ width, height }) => width > 1 && height > 1);
    return {
      ...(panel.scrollTop > 0 && { scrolledTop: panel.clientTop }),
      top: first.top - frame.top,
      left: Math.min(first.left, ...controls.map(({ left }) => left)) - frame.left,
      right: frame.right - Math.max(first.right, ...controls.map(({ right }) => right)),
      bottom: frame.bottom - Math.max(...controls.map(({ bottom }) => bottom)),
      ...(pinned && { pinned: frame.bottom - pinned.bottom }),
    };
  });
  for (const [edge, gap] of Object.entries(gaps)) {
    expect(Math.abs(gap - 20), `${part} ${edge}: ${gap}px`).toBeLessThan(1);
  }
}

it.each([...SIZES, ['a closed phone on its side', { width: 594, height: 368 }] as const])(
  'keeps room around the title, fields and last buttons on %s',
  async (_, size) => {
    await app.running.send('POST', '/api/print/daemons', { name: 'Workshop' });
    await open('/labels', size);
    await button('Scan or enter IP').click();
    const printer = dialog('Choose a printer');
    await checkEdges(printer);
    await printer.getByLabel('Printer code or IP address').fill('192.0.2.18');
    await button('Choose', printer).click();
    await printer.getByLabel('Printer name').waitFor();
    await checkEdges(printer);

    await page.goto('/picks');
    await button('New list').click();
    await checkEdges(dialog('New pick list'));

    await page.goto(`/${tote.code}`);
    await button('New item').click();
    const form = dialog('New item');
    await form.getByRole('textbox', { name: 'Name', exact: true }).waitFor();
    await checkEdges(form);
    const upright = size.width < size.height;
    const top = upright ? 59 : 0;
    const side = upright ? 0 : 54;
    const bottom = upright ? 34 : 21;
    await page.addStyleTag({ content: `:root { --inset-top: ${top}px; --inset-left: ${side}px; --inset-right: ${side}px; --inset-bottom: ${bottom}px }` });
    await checkEdges(form);
    const visible = Math.round(size.height * 0.58);
    await page.evaluate(`Object.defineProperty(visualViewport, 'height', { value: ${visible} });
      visualViewport.dispatchEvent(new Event('resize'))`);
    await checkEdges(form);
    const box = (await form.boundingBox())!;
    expect(box.y).toBeGreaterThan(top);
    expect(box.y + box.height).toBeLessThan(visible);
    expect(box.x).toBeGreaterThan(side);
    expect(box.x + box.width).toBeLessThan(size.width - side);
  },
);

describe.each(EVERYWHERE)('a %s outside, on %s', (how, _, size) => {
  it('closes the print dialog as its button does, and presses nothing below', async () => {
    await open(`/${lamp.code}`, size);
    const print = dialog('Print the label');
    const after: unknown[] = [];
    for (const close of [() => button('Close', print).click(), () => pressOutside(print, how)]) {
      await button('Print').click();
      await print.getByText('No computer online.').waitFor();
      await close();
      await isGone(print);
      await expect.poll(() => page.evaluate('history.state')).toBe(null);
      after.push([address(), await focused(), await page.evaluate('scrollY')]);
    }
    expect(after[1]).toEqual(after[0]);
    expect(after[0]).toEqual([`/${lamp.code}`, 'Print', 0]);
    await goBackToScan();
  });

  it('means no to a question', async () => {
    await open(`/${lamp.code}/edit`, size);
    const question = dialog(`Delete ${shown(lamp)}?`);
    await button(`Delete ${shown(lamp)}`).click();
    await pressOutside(question, how);
    await isGone(question);
    expect([address(), await focused()]).toEqual([`/${lamp.code}/edit`, `Delete ${shown(lamp)}`]);
    expect((await app.running.thing(lamp.code)).name).toBe('Lamp');
  });

  it('asks before typed text is thrown away, and closes only what is on top', async () => {
    await open(`/${tote.code}`, size);
    const form = dialog('New item');
    const question = dialog('Discard what you filled in?');
    const name = form.getByRole('textbox', { name: 'Name', exact: true });
    await button('New item').click();
    await name.fill('Half finished');
    await pressOutside(form, how);
    await pressOutside(question, how);
    await isGone(question);
    expect(await name.inputValue()).toBe('Half finished');
    await pressOutside(form, how);
    await button('Discard', question).click();
    await isGone(form);
    await expect.poll(focused).toBe('New item');
    expect([address(), (await app.running.detail(tote.code)).contents.length]).toEqual([`/${tote.code}`, 13]);
    await goBackToScan();
  });
});

describe('a press outside', () => {
  it('counts only where it begins and ends outside', async () => {
    await open(`/${tote.code}`, DESKTOP);
    await button('New item').click();
    const form = dialog('New item');
    const [x, y] = await outside(form);
    const field = (await form.getByRole('textbox', { name: 'Name', exact: true }).boundingBox())!;
    const inside = [field.x + field.width / 2, field.y + field.height / 2] as const;
    const beside = [x, y] as const;
    for (const [from, to] of [[inside, beside], [beside, inside]] as const) {
      await page.mouse.move(...from);
      await page.mouse.down();
      await page.mouse.move(...to, { steps: 5 });
      await page.mouse.up();
      await page.waitForTimeout(100);
      expect(await form.count()).toBe(1);
    }
    await page.mouse.click(x, y, { button: 'right' });
    expect(await form.count()).toBe(1);
    await page.mouse.click(x, y);
    await isGone(form);
  });

  it('is not the end of a scroll that leaves the dialog', async () => {
    await open(`/${tote.code}`, OPEN_ON_ITS_SIDE);
    await button('New item').click();
    const form = dialog('New item');
    await outside(form);
    const session = await page.context().newCDPSession(page);
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: { x: number; y: number }[]) =>
      session.send('Input.dispatchTouchEvent', { type, touchPoints });
    const { x, y, width, height } = (await form.boundingBox())!;
    const from = { x: x + 40, y: y + height * 0.6 };
    await send('touchStart', [from]);
    for (let step = 1; step <= 8; step++) await send('touchMove', [{ x: from.x - (step * (from.x - 5)) / 8, y: from.y - step * 25 }]);
    await send('touchEnd', []);
    await page.waitForTimeout(200);
    expect([await form.count(), width < OPEN_ON_ITS_SIDE.width]).toEqual([1, true]);
    expect(await form.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  });

  it('is not the second half of a double click on the button that opened it, or of one outside', async () => {
    await open(`/${tote.code}`, OPEN_ON_ITS_SIDE);
    await button('New item').dblclick();
    const form = dialog('New item');
    await page.waitForTimeout(200);
    expect(await form.count()).toBe(1);
    await form.getByRole('textbox', { name: 'Name', exact: true }).fill('Half finished');
    const [x, y] = await outside(form);
    await page.mouse.dblclick(x, y, { delay: 20 });
    await page.waitForTimeout(200);
    expect([await form.count(), await dialog('Discard what you filled in?').count()]).toEqual([1, 1]);
  });

  it('closes the menu of pages and gives the focus back', async () => {
    await open('/scan');
    await button('More').click();
    const menu = page.locator('.more-pages');
    await menu.waitFor();
    await page.touchscreen.tap(40, 200);
    await isGone(menu);
    expect([address(), await focused()]).toEqual(['/scan', 'More']);
  });
});

describe('leaving the form for something new', () => {
  const form = () => dialog('New item');
  const question = () => dialog('Discard what you filled in?');
  const name = () => form().getByRole('textbox', { name: 'Name', exact: true });
  const WAYS: [string, () => Promise<unknown>][] = [
    ['Cancel', () => button('Cancel', form()).click()],
    ['Escape', () => page.keyboard.press('Escape')],
    ['Back', () => page.goBack()],
    ['a tap outside', () => pressOutside(form())],
  ];

  it.each(WAYS)('with %s closes it at once when nothing is filled in', async (_, leave) => {
    await open(`/${tote.code}`, OPEN);
    await button('New item').click();
    await name().waitFor();
    await form().getByText('Consumable').click();
    await leave();
    await isGone(form());
    expect([address(), await question().count()]).toEqual([`/${tote.code}`, 0]);
    await goBackToScan();
  });

  it.each(WAYS)('with %s asks before typed text is lost, however often it is tried', async (_, leave) => {
    await open(`/${tote.code}`, OPEN);
    await button('New item').click();
    await name().fill('Half finished');
    for (const keep of [() => button('Keep it', question()).click(), () => page.keyboard.press('Escape'), () => page.goBack(), () => pressOutside(question())]) {
      await leave();
      await question().waitFor();
      await keep();
      await isGone(question());
      expect([address(), await name().inputValue()]).toEqual([`/${tote.code}`, 'Half finished']);
    }
    await leave();
    await button('Discard', question()).click();
    await isGone(form());
    await goBackToScan();
    expect((await app.running.detail(tote.code)).contents).toHaveLength(13);
  });

  it('keeps typed text however often Escape is pressed in a row', async () => {
    await open(`/${tote.code}`, OPEN);
    await button('New item').click();
    await name().fill('Half finished');
    for (let times = 1; times <= 8; times++) {
      await page.keyboard.press('Escape');
      await expect.poll(() => page.locator('dialog[open]').count()).toBe(times % 2 ? 2 : 1);
    }
    expect(await name().inputValue()).toBe('Half finished');
  });

  it('hears a key that follows at once after the question was answered', async () => {
    await open(`/${tote.code}`, OPEN);
    await button('New item').click();
    await name().fill('Half finished');
    await page.keyboard.press('Escape');
    await question().waitFor();
    // Faster than any person, but a slow device also needs a while to tell that a dialog was closed.
    await page.evaluate(`(async () => {
      const press = () => [...document.querySelectorAll('dialog[open]')].at(-1)
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      press();
      for (let turn = 0; turn < 10; turn++) await null;
      press();
    })()`);
    await question().waitFor({ timeout: 3000 });
    expect(await name().inputValue()).toBe('Half finished');
  });

  it('asks about a photo, and not when none was chosen', async () => {
    await open(`/${tote.code}`, OPEN);
    await button('New item').click();
    const file = form().locator('input[type=file]');
    await file.evaluate((input) => input.dispatchEvent(new Event('cancel', { bubbles: true })));
    await page.waitForTimeout(100);
    expect([await form().count(), await question().count()]).toEqual([1, 0]);
    await file.setInputFiles({ name: 'box.png', mimeType: 'image/png', buffer: await page.screenshot() });
    await form().getByText('Keep this photo').waitFor();
    await pressOutside(form());
    await button('Keep it', question()).click();
    expect(await form().getByText('Keep this photo').count()).toBe(1);
  });

  it('asks about text that was kept through a reload', async () => {
    await open(`/${tote.code}`, OPEN);
    await button('New item').click();
    await name().fill('Half finished');
    await page.evaluate("dispatchEvent(new Event('binventory:reloading'))");
    await page.reload();
    await expect.poll(() => name().inputValue()).toBe('Half finished');
    await pressOutside(form());
    await button('Discard', question()).click();
    await isGone(form());
    await goBackToScan();
  });

  it('takes a tap outside for a no when it asks about a number that is taken', async () => {
    await open(`/${tote.code}`, OPEN);
    await button('New item').click();
    await form().getByRole('textbox', { name: 'Serial number', exact: true }).fill('EX-1');
    const asked = dialog('Add another thing with the same number?');
    await button('Add', form()).click();
    await asked.getByText(`${shown(lamp)} already has the number EX-1.`).waitFor();
    await pressOutside(asked);
    await isGone(asked);
    expect([await form().count(), (await app.running.detail(tote.code)).contents.length]).toEqual([1, 13]);
    await button('Add', form()).click();
    await button('Add another', asked).click();
    await isGone(form());
    expect((await app.running.detail(tote.code)).contents).toHaveLength(14);
  });

  it('leaves no page to go back through when a link in it was followed', async () => {
    await open(`/${lamp.code}`, OPEN);
    await button('Print').click();
    await dialog('Print the label').getByRole('link', { name: 'Print several' }).click();
    await page.waitForURL('**/labels?codes=*');
    await page.goBack();
    await page.waitForURL(`**/${lamp.code}`);
    await button('Print').waitFor();
    await goBackToScan();
  });
});

describe('while something is sent', () => {
  it.each([
    ['the print dialog', () => `/${lamp.code}`, 'Print', 'Print the label', 'Send, to print later', 'Close', '**/api/print/jobs'],
    ['the form for something new', () => `/${tote.code}`, 'New item', 'New item', 'Add', 'Cancel', '**/api/things'],
  ])('%s stays until it is known whether it worked', async (_, path, opener, title, send, close, request) => {
    await open(path(), OPEN);
    const answered = Promise.withResolvers<void>();
    await page.route(request, async (route) => {
      await answered.promise;
      await route.abort();
    });
    await button(opener).click();
    const sending = dialog(title);
    const at = await outside(sending);
    await button(send, sending).click();
    await expect.poll(() => button(close, sending).isDisabled()).toBe(true);
    await page.touchscreen.tap(...at);
    await page.keyboard.press('Escape');
    await page.goBack();
    await page.waitForTimeout(100);
    expect([address(), await sending.count(), await page.getByRole('dialog').count()]).toEqual([path(), 1, 1]);
    answered.resolve();
    await sending.getByText('No connection.').waitFor();
    await page.touchscreen.tap(...at);
    await isGone(sending);
    await goBackToScan();
  });
});

it('takes a tap outside for a no when a stationary location would be moved', async () => {
  const garage = await app.running.add({ type: 'location', name: 'Garage' });
  await open(`/move?from=${garage.code}`, OPEN);
  const field = page.getByRole('textbox', { name: 'Code or name of the new place' });
  await field.fill(hall.code);
  await field.press('Enter');
  const question = dialog(`${shown(garage)} is stationary.`);
  await pressOutside(question);
  await isGone(question);
  expect((await app.running.thing(garage.code)).parent).toBe(null);
  await field.waitFor();
});
