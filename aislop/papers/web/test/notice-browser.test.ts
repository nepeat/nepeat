import { expect, test } from 'vitest';
import { browserTests, failure, type Home } from './browser.js';

const open = browserTests();
/** Playwright does not hand over the files that WebKit sends. */
const sending = test.skipIf(process.env['BROWSER'] === 'webkit');
const box = ({ page }: Home) => page.locator('.undo');

async function rename({ page, button }: Home, title: string) {
  await page.locator('.paper h1 button').click();
  await button('Other').click();
  await page.locator('.writing input').last().fill(title);
  await button('Save').click();
  await page.locator('.paper h1').filter({ hasText: title }).waitFor();
  await page.locator('.undo').waitFor();
}
/** An opened paper, with a clock that only the test moves on, apart from the real time that passes. */
async function start() {
  const home = await open({ width: 1280, height: 800 });
  await home.page.clock.install();
  await home.open('warranty');
  return home;
}
const background = ({ page }: Home, hidden: boolean) => page.evaluate(hidden => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
}, hidden);

test('a saved decision is confirmed for some seconds, and a new one starts its own time', async () => {
  const home = await start();
  const { page } = home;
  await rename(home, 'First');
  await page.clock.runFor(4000);
  expect(await box(home).count()).toBe(1);
  await rename(home, 'Second');
  await page.clock.runFor(4000);
  expect(await box(home).count()).toBe(1);
  await page.clock.runFor(2500);
  expect(await box(home).count()).toBe(0);
  expect((await home.paper('warranty')).title).toBe('Second');
});

test('the time stands still under the pointer, with the keyboard focus and in the background', async () => {
  const home = await start();
  const { page, button } = home;
  await rename(home, 'Renamed');
  await box(home).hover();
  await page.clock.runFor(20_000);
  expect(await box(home).count()).toBe(1);
  await page.mouse.move(5, 5);
  await button('Undo').focus();
  await page.keyboard.press('Tab');
  expect(await button('Dismiss').evaluate(node => node === document.activeElement)).toBe(true);
  await page.clock.runFor(20_000);
  expect(await box(home).count()).toBe(1);
  await button('Dismiss').blur();
  await background(home, true);
  await page.clock.runFor(20_000);
  expect(await box(home).count()).toBe(1);
  await background(home, false);
  await page.clock.runFor(6500);
  expect(await box(home).count()).toBe(0);
});

test('Undo that is still being sent keeps its notice, and an error stays', async () => {
  const home = await start();
  const { page, button } = home;
  await rename(home, 'Renamed');
  let answer!: () => void;
  const wait = new Promise<void>(resolve => { answer = resolve; });
  home.between = async (_, path) => {
    if (!path.startsWith('/undo/')) return;
    await wait;
    return failure(503);
  };
  await button('Undo').click();
  await page.mouse.move(5, 5);
  await page.clock.runFor(20_000);
  expect(await box(home).count()).toBe(1);
  answer();
  const error = page.locator('.corner [role=alert]');
  await error.waitFor();
  await page.clock.runFor(6500);
  expect(await box(home).count()).toBe(0);
  await page.clock.runFor(20_000);
  expect(await error.count()).toBe(1);
});

test('in Unsure, Undo is no notice and stays', async () => {
  const home = await open();
  const { page, button } = home;
  await page.clock.install();
  await home.visit('Unsure');
  await button('Skip').waitFor();
  await page.clock.runFor(1000);
  await button('Skip').click();
  await button('Undo').waitFor();
  // A request that is still out would give up after these 20 seconds.
  await page.locator('.asking h2').filter({ hasText: 'Glasses' }).waitFor();
  await page.clock.runFor(20_000);
  await expect.poll(() => button('Undo').count()).toBe(1);
});

test.each([[382, 580], [594, 368]])('a finished upload leaves room for its title in Unsure (%i × %i)', async (width, height) => {
  const { page, visit, button } = await open({ width, height, between: (_, path) => path === '/papers/glasses' ? 'none' : undefined });
  await page.clock.install();
  await visit('Unsure');
  await page.locator('.asking').waitFor();
  const title = 'Oil change and filter service';
  await page.route('**/api/v1/uploads', route => route.fulfill({ json: {
    job: 'oil', state: 'done', papers: [{ id: 'oil', title, pages: 1, ready: 1 }],
  } }));
  await button('Add').click();
  await page.locator('dialog input[multiple]').setInputFiles({ name: 'service.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7') });
  await page.locator('.upload .main').click();
  const corner = page.locator('.corner');
  const lines = await corner.getByText(title).evaluate(el => Math.round(el.scrollHeight / parseFloat(getComputedStyle(el).lineHeight)));
  expect(lines).toBeLessThanOrEqual(2);
  for (const name of ['Open', 'Dismiss']) {
    const action = corner.getByRole('button', { name });
    const box = (await action.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    await action.click({ trial: true });
  }
  const yes = page.locator('.decide .main');
  const previous = (await yes.boundingBox())!;
  await page.clock.runFor(500);
  await yes.click();
  await page.locator('.check').getByText('Loading…').waitFor();
  const loading = (await corner.boundingBox())!;
  expect(loading.y + loading.height).toBeLessThan(previous.y);
});

sending('a finished upload is confirmed for some seconds, and a running one stays', async () => {
  let ready = false;
  const home = await open({ between: async (_, path, next) => {
    if (!/^\/uploads\/./.test(path) || ready) return;
    const job = await (await next()).json();
    return Response.json({ ...job, state: 'reading' });
  } });
  const { page, button } = home;
  await page.clock.install();
  await button('Add').click();
  await page.locator('dialog input[multiple]').setInputFiles({ name: 'manual.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7') });
  await page.locator('.upload .main').click();
  await page.locator('.uploading').waitFor();
  await home.open('warranty');
  await page.clock.runFor(20_000);
  expect(await page.locator('.uploading').count()).toBe(1);
  ready = true;
  const done = page.locator('.corner').getByRole('button', { name: 'Open' });
  await expect.poll(async () => {
    await page.clock.runFor(500);
    return done.count();
  }).toBe(1);
  await page.clock.runFor(6500);
  expect(await done.count()).toBe(0);
});

test.each(['done', 'failed'])('a paper read again elsewhere: %s', async state => {
  let result: object | undefined;
  const home = await open({ width: 1280, height: 800, between: async (_, path, next) => {
    if (path !== '/papers/vet' || !result) return;
    return Response.json({ ...await (await next()).json(), reread: result });
  } });
  const { page } = home;
  await page.clock.install();
  await home.open('vet');
  result = { state: 'running' };
  await home.reparse();
  await page.getByRole('progressbar', { name: 'Reparsing' }).waitFor();
  await page.goBack();
  await home.open('warranty');
  result = { state, day: '2026-12-28', used: true, error: state === 'failed' ? 'Broken on purpose' : undefined };
  const notice = page.locator('.reread-notice');
  await expect.poll(async () => {
    await page.clock.runFor(500);
    return notice.count();
  }).toBe(1);
  await page.clock.runFor(6500);
  expect(await notice.count()).toBe(state === 'failed' ? 1 : 0);
});

test('the dashboard confirms an action for some seconds', async () => {
  const { page } = await open({ width: 1280, height: 800 });
  await page.goto(new URL('/admin', page.url()).href);
  await page.clock.install();
  await page.getByRole('button', { name: /^End catbot/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End connection' }).click();
  const notice = page.locator('.corner [role=status]');
  await notice.waitFor();
  await page.mouse.move(5, 5);
  await page.clock.runFor(6500);
  expect(await notice.count()).toBe(0);
});
