import { expect, test } from 'vitest';
import { browserTests, failure } from './browser.js';

const open = browserTests();

test('Admin follows Connections in the sidebar and in More on a phone. The dashboard never loads the catalog.', async () => {
  for (const [width, height] of [[382, 580], [669, 867], [1280, 800]] as const) {
    const home = await open({ width, height });
    const { page, button } = home;
    if (width < 1104) await home.visit('More');
    const link = page.getByRole('link', { name: 'Admin' });
    expect(await link.evaluate(el => el.previousElementSibling?.textContent)).toBe('Connections');
    await link.click();
    await button('Retry').waitFor();
    expect(new URL(page.url()).pathname).toBe('/admin');
    home.log.length = 0;
    await page.reload();
    await button('Retry').waitFor();
    expect(home.log).toEqual(['GET /admin']);
    await page.getByText('$0.20 earlier').waitFor();
    await page.getByText('Size unknown for 3 files').waitFor();
    await page.getByText('Daily use').click();
    await page.getByText('$0.83 tagging').waitFor();
    await page.getByText('Reader & tagger accuracy').click();
    await page.getByText('41 / 45').waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.getByRole('link', { name: 'papers' }).click();
    await page.locator('.today').waitFor();
  }
});

test('a missing admin flag hides the link, and a denied refresh removes the dashboard', async () => {
  const home = await open({
    between: async (_, path, next) => {
      if (path === '/catalog') {
        const catalog = await (await next()).json();
        delete catalog.admin;
        return Response.json(catalog);
      }
    },
  });
  const { page, button } = home;
  await home.visit('More');
  await button('Connections').waitFor();
  expect(await page.getByRole('link', { name: 'Admin' }).count()).toBe(0);
  await page.goto(new URL('/admin', page.url()).href);
  await button('Retry').waitFor();
  home.between = () => failure(404, 'Not found');
  await button('Refresh').click();
  await page.getByRole('alert').getByText('Not found').waitFor();
  expect(await page.locator('.admin-grid').count()).toBe(0);
});

test('a retry previews before queuing, can be cancelled and disappears only after success', async () => {
  const home = await open();
  const { page, button } = home;
  const sent: unknown[] = [];
  const dialog = page.getByRole('dialog');
  home.between = (method, path, _, body) => {
    if (path === '/admin/action' && method === 'POST') sent.push(JSON.parse(String(body)));
  };
  await page.goto(new URL('/admin', page.url()).href);
  await button('Retry').click();
  await dialog.getByText('1 paper · Up to $0.02').waitFor();
  await button('Close').click();
  const retry = { action: 'retry', id: 'warranty' };
  expect(sent).toEqual([retry]);
  await button('Retry').click();
  await dialog.getByRole('button', { name: 'Retry' }).click();
  await page.getByRole('status').getByText('Retry · 1 paper queued').waitFor();
  await button('Retry').waitFor({ state: 'detached' });
  expect(sent).toEqual([retry, retry, { ...retry, expected: 1 }]);
});

test('a single paper link never becomes a bulk job, and a stale estimate is not reused', async () => {
  const home = await open();
  const { page, button } = home;
  const sent: unknown[] = [];
  const dialog = page.getByRole('dialog');
  home.between = (_, path, next, body) => {
    if (path !== '/admin/action') return;
    const job = JSON.parse(String(body));
    sent.push(job);
    return job.expected === 138 ? failure(409, 'Paper count changed') : next();
  };
  await page.goto(new URL('/admin', page.url()).href);
  const field = page.getByLabel('Paper link or ID');
  await field.fill('   ');
  expect(await button('Read again').isDisabled()).toBe(true);
  await field.fill('https://papers.invalid/papers/vet?page=2');
  await button('Read again').click();
  await dialog.getByRole('button', { name: 'Read again' }).click();
  await page.getByRole('status').getByText('Read again · 1 paper queued').waitFor();
  await button('Dismiss').click();
  await button('All papers').click();
  await button('Tag again').click();
  await dialog.getByText('138 papers · Up to $1.67 per attempt').waitFor();
  await dialog.getByRole('button', { name: 'Tag again' }).click();
  await dialog.getByRole('alert').getByText('Paper count changed').waitFor();
  expect(await dialog.getByRole('button', { name: 'Tag again' }).count()).toBe(0);
  expect(sent).toEqual([
    { action: 'read', id: 'vet' }, { action: 'read', id: 'vet', expected: 1 },
    { action: 'tag' }, { action: 'tag', expected: 138 },
  ]);
});

test('ending a session or connection asks once and reports the result', async () => {
  const { page, button } = await open();
  await page.goto(new URL('/admin', page.url()).href);
  for (const [target, action] of [['End session from', 'session'], ['End catbot', 'connection']] as const) {
    const row = page.getByRole('button', { name: new RegExp(`^${target}`) });
    await row.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText(/sam@example.invalid/).waitFor();
    await dialog.getByRole('button', { name: `End ${action}` }).click();
    await page.getByRole('status').getByText(new RegExp(`${action} ended`, 'i')).waitFor();
    await row.waitFor({ state: 'detached' });
    await button('Dismiss').click();
  }
});

test('ending this session leaves the dashboard', async () => {
  const { page, button } = await open();
  await page.route('**/auth/signed-out?*', route => route.fulfill({ contentType: 'text/html', body: 'Signed out' }));
  await page.goto(new URL('/admin', page.url()).href);
  await button('End this session').click();
  await page.getByRole('dialog').getByRole('button', { name: 'End this session' }).click();
  await page.getByText('Signed out').waitFor();
  expect(new URL(page.url()).searchParams.get('to')).toBe('/admin');
});

test('installed phone keeps the paper field above the keyboard and the estimate inside the safe area', async () => {
  const { page, button } = await open({ width: 466, height: 678 });
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
  await page.goto(new URL('/admin', page.url()).href);
  const input = page.getByLabel('Paper link or ID');
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--inset-right', '84px');
    document.documentElement.style.setProperty('--inset-bottom', '34px');
  });
  await page.locator('[data-duo=right]').waitFor();
  await input.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await input.fill('vet');
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, 'height', { value: 340 });
    visualViewport!.dispatchEvent(new Event('resize'));
  });
  await expect.poll(() => page.locator('.writing').evaluate(el => Math.round(el.getBoundingClientRect().bottom))).toBeLessThanOrEqual(328);
  await button('Read again').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText(/Up to/).waitFor();
  const padding = await dialog.evaluate(el => {
    const box = el.getBoundingClientRect();
    const first = el.firstElementChild!.getBoundingClientRect();
    const last = el.lastElementChild!.getBoundingClientRect();
    return [box.left, 382 - box.right, first.top - box.top, box.bottom - last.bottom, last.left - box.left, box.right - last.right];
  });
  expect(padding).toEqual([12, 12, 16, 16, 16, 16]);
});

test('after a count that was refused, the next confirmation waits for a new one', async () => {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  let asked = 0;
  const { page, button } = await open({ between: async (_, path, next, body) => {
    if (path !== '/admin/action') return;
    if (JSON.parse(String(body)).expected) return failure(409, 'Paper count changed');
    if (asked++) await wait;
    return next();
  } });
  await page.goto(new URL('/admin', page.url()).href);
  const start = page.getByRole('dialog').getByRole('button', { name: 'Tag again' });
  await button('All papers').click();
  await button('Tag again').click();
  await start.click();
  await page.getByRole('alert').getByText('Paper count changed').waitFor();
  await button('Close').click();
  await button('Tag again').click();
  await expect.poll(() => asked).toBe(2);
  await page.getByRole('dialog').getByText('Estimating…').waitFor();
  expect(await start.count()).toBe(0);
  release();
  await start.waitFor();
});
