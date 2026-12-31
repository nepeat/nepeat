import { webkit, type Browser, type Page, type Request, type Route } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, it, vi } from 'vitest';
import { PAGES_HEADER } from '../src/shared/pages.js';
import { launchChromium, serveBrowserApp } from './browser-app.js';
import { newLogin } from './crossing-data.js';
import { readJobs } from './printing.js';

let browser: Browser;
let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let labels: string;
const jobs = '**/api/print/jobs';
const button = (name: string | RegExp, device = page) => device.getByRole('button', { name, exact: true });
const send = () => button(/^Send 2 labels/);
const states = async () => (await readJobs(app.running)).map(({ state }) => state);

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });
beforeAll(async () => {
  browser = await (process.env['BINVENTORY_WEBKIT'] === '1' ? webkit.launch() : launchChromium());
});
afterAll(async () => browser.close());
beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  const one = await app.running.add({ type: 'bin', name: 'Cables' });
  const two = await app.running.add({ type: 'bin', name: 'Fuses' });
  labels = `/labels?codes=${one.code},${two.code}`;
  const context = await browser.newContext({ baseURL: app.address });
  context.setDefaultTimeout(15_000);
  page = await context.newPage();
});
afterEach(async () => {
  await Promise.all(browser.contexts().map((context) => context.close()));
  await app.close();
});

it.each(['reload', 'leave', 'sign out'])('retries only the lost answer, with its original key, after %s', async (way) => {
  const requests: string[] = [];
  await page.route(jobs, async (route) => {
    requests.push(route.request().postDataJSON().request);
    if (requests.length !== 2) return route.continue();
    await route.fetch();
    await route.abort();
  });
  await page.goto(labels);
  await send().click();
  await page.getByText('No connection.').waitFor();
  await page.getByText(/1 label left/).waitFor();
  if (way === 'sign out') {
    await app.running.db.run('UPDATE sessions SET expires_at = 1');
    await page.waitForURL('**/?ended=1');
    await app.running.db.run('UPDATE sessions SET expires_at = ?', Date.now() + 60_000);
    await page.goto(labels);
  } else if (way === 'leave') {
    await page.getByRole('link', { name: 'Manage printers' }).click();
    await page.waitForURL('**/printer');
    await page.goBack();
  } else await page.reload();
  await send().waitFor();
  expect(requests).toHaveLength(2);
  await send().click();
  await send().waitFor();
  expect(requests.slice(2)).toEqual([requests[1]]);
  expect(await states()).toEqual(['waiting', 'waiting']);
  await send().click();
  await page.getByRole('dialog', { name: 'Send another copy?' }).getByText('Cancel').click();
  expect(requests).toHaveLength(3);
});

it('stops after one send even on a double tap and lost reply', async () => {
  const release = Promise.withResolvers<void>();
  const accepted = Promise.withResolvers<void>();
  await page.route(jobs, async (route) => {
    await route.fetch();
    accepted.resolve();
    await release.promise;
    await route.abort();
  });
  await page.goto(labels);
  await send().evaluate((node) => {
    const target = node as unknown as { click(): void };
    target.click();
    target.click();
  });
  await accepted.promise;
  await button('Sending 1 of 2').waitFor();
  await button('Stop').click();
  release.resolve();
  await send().waitFor();
  expect(await states()).toEqual(['cancelled']);
});

it('keeps the original request through a closed tab without giving it to the next account', async () => {
  const requests: string[] = [];
  const context = page.context();
  await context.route(jobs, async (route) => {
    requests.push(route.request().postDataJSON().request);
    await route.fetch();
    await route.abort();
  });
  const submit = async () => {
    await page.goto(labels);
    await send().click();
    await page.getByText('No connection.').waitFor();
    await page.close();
    page = await context.newPage();
  };
  await submit();
  const { running } = app;
  const friend = await newLogin(running, 'Robin');
  await running.db.run("INSERT INTO members (user_id, household_id, role, joined_at) VALUES (?, 1, 'member', 1) ON CONFLICT DO NOTHING", friend.userId);
  await running.db.run('UPDATE sessions SET login_id = ?', friend.loginId);
  await submit();
  await running.db.run('UPDATE sessions SET login_id = ?', running.loginId);
  await submit();
  expect(requests).toHaveLength(3);
  expect(requests[1]).not.toBe(requests[0]);
  expect(requests[2]).toBe(requests[0]);
  expect(await states()).toEqual(['waiting', 'waiting']);
});

it('refuses another tab while the first label is on its way', async () => {
  const second = await page.context().newPage();
  await Promise.all([page.goto(labels), second.goto(labels)]);
  const release = Promise.withResolvers<void>();
  const pending = page.waitForRequest(jobs);
  await page.route(jobs, async (route) => {
    await release.promise;
    await route.continue();
  });
  await send().click();
  await pending;
  await button(/^Send 2 labels/, second).click();
  await second.getByText(/Another tab is sending labels/).waitFor();
  expect(await states()).toEqual([]);
  release.resolve();
  await send().waitFor();
  expect(await states()).toEqual(['waiting', 'waiting']);
});

it('finishes an approved batch after navigating away without leaving the jobs as unfinished', async () => {
  const release = Promise.withResolvers<void>();
  const pending = page.waitForRequest(jobs);
  await page.route(jobs, async (route) => {
    await release.promise;
    await route.continue();
  });
  await page.goto(labels);
  await send().click();
  await pending;
  await page.getByRole('link', { name: 'Manage printers' }).click();
  await page.waitForURL('**/printer');
  release.resolve();
  await button('Sent: 2 waiting').waitFor();
  await page.goBack();
  await send().click();
  await page.getByRole('dialog', { name: 'Send another copy?' }).waitFor();
  expect(await states()).toEqual(['waiting', 'waiting']);
});

it('does not use an old printed job from an unfinished batch for a separate label', async () => {
  let attempts = 0;
  await page.route(jobs, (route) => ++attempts === 2 ? route.abort() : route.continue());
  await page.goto(labels);
  await send().click();
  await page.getByText('No connection.').waitFor();
  await app.running.db.run("UPDATE print_jobs SET state = 'printed'");
  await page.goto(labels.split(',')[0]!);
  await button(/^Send 1 label/).click();
  await button('Sent: 1 waiting').waitFor();
  expect(await states()).toEqual(['waiting', 'printed']);
});

it('keeps accepted labels when correcting a partial batch on the same page', async () => {
  let attempts = 0;
  await page.route(jobs, (route) => ++attempts === 2 ? route.abort() : route.continue());
  await page.goto(labels);
  await send().click();
  await page.getByText('No connection.').waitFor();
  await button(/Do not print the label of Fuses/).click();
  await button(/^Send 1 label/).click();
  await page.getByText('No connection.').waitFor({ state: 'detached' });
  expect(attempts).toBe(2);
  expect(await states()).toEqual(['waiting']);
});

it('refuses a stale retry when a second tab finished the batch', async () => {
  await page.route(jobs, (route) => route.abort(), { times: 1 });
  await page.goto(labels);
  await send().click();
  await page.getByText('No connection.').waitFor();
  const second = await page.context().newPage();
  await second.goto(labels);
  await button(/^Send 2 labels/, second).click();
  await button('Sent: 2 waiting', second).waitFor();
  await send().click();
  await page.getByText(/Another tab finished or stopped this batch/).waitFor();
  expect(await states()).toEqual(['waiting', 'waiting']);
});

it('does not offer a second attempt when two devices retry the same failure', async () => {
  const other = await browser.newPage({ baseURL: app.address });
  await page.goto(labels);
  await send().click();
  await send().waitFor();
  await app.running.db.run("UPDATE print_jobs SET state = 'failed', problem = 'No tape' WHERE id = (SELECT MIN(id) FROM print_jobs)");
  await other.goto('/labels');
  const retry = (device: Page) => button('Print it again', device);
  await Promise.all([retry(page).waitFor(), retry(other).waitFor()]);
  const both = Promise.withResolvers<void>();
  let count = 0;
  for (const device of [page, other]) await device.route('**/api/print/answers', async (route) => {
    if (++count === 2) both.resolve();
    await both.promise;
    await route.continue();
  });
  await Promise.all([retry(page).click(), retry(other).click()]);
  await Promise.all([page, other].map((device) => button('Sent: 2 waiting', device).waitFor()));
  expect((await readJobs(app.running)).map(({ attempt }) => attempt)).toEqual([1, 2]);
});

it('never says a whole shelf printed just because the last label did', async () => {
  const room = await app.running.add({ type: 'location', name: 'Workshop' });
  await page.goto(`/${room.code}`);
  await button('New item').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Shelf', { exact: true }).click();
  await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Parts rack');
  await dialog.getByRole('checkbox', { name: 'Print 4 labels, one for each level' }).check();
  await dialog.getByRole('img', { name: 'Label for loc-example' }).waitFor();
  await button('Add').click();
  await page.getByText('The 4 labels wait until a computer').waitFor();
  await app.running.db.run("UPDATE print_jobs SET state = CASE WHEN id = (SELECT MAX(id) FROM print_jobs) THEN 'printed' ELSE 'unclear' END, problem = 'No answer'");
  await page.getByText(/Unclear.*No answer/).first().waitFor();
  await page.waitForResponse('**/api/print');
  await page.waitForResponse('**/api/print');
  expect(await page.getByText(/The 4 labels: Printed/).count()).toBe(0);
  await app.running.db.run("UPDATE print_jobs SET state = 'printed'");
  await page.getByText('The 4 labels: Printed.').waitFor();
});

async function holdQueueRefresh(count: number) {
  const next = Promise.withResolvers<Request>();
  const release = Promise.withResolvers<void>();
  let held = false;
  await page.route('**/api/print', async (route) => {
    if (held || !route.request().headers()[PAGES_HEADER]) return route.continue();
    const response = await route.fetch();
    const { jobs } = await response.json() as { jobs: unknown[] };
    if (held || jobs.length !== count) return route.fulfill({ response });
    held = true;
    next.resolve(route.request());
    await release.promise;
    await route.fulfill({ response });
  });
  return async (whileHeld: () => Promise<void>) => {
    try {
      const request = await next.promise;
      await whileHeld();
      const old = page.waitForResponse((reply) => reply.request() === request);
      release.resolve();
      await old;
    } finally {
      release.resolve();
      await page.unrouteAll({ behavior: 'wait' });
    }
  };
}

it('can still stop the whole batch until the last label appears in the queue', async () => {
  const third = await app.running.add({ type: 'bin', name: 'Plugs' });
  await page.goto(`${labels},${third.code}`);
  const last = Promise.withResolvers<Route>();
  let sent = 0;
  await page.route(jobs, (route) => ++sent === 3 ? last.resolve(route) : route.continue());
  await button(/^Send 3 labels/).click();
  const pending = await last.promise;
  const cancel = button('Cancel all 2 that wait');
  await cancel.waitFor();
  const refresh = await holdQueueRefresh(3);
  await pending.continue();
  await refresh(async () => {
    await cancel.click();
    await expect.poll(states).toEqual(['cancelled', 'cancelled', 'cancelled']);
  });
  await button('Sent: 0 of 3 printed').waitFor();
});

it('does not let an old poll undo a cancellation', async () => {
  await page.goto(labels);
  await send().click();
  await button('Sent: 2 waiting').waitFor();
  const poll = await holdQueueRefresh(2);
  await poll(async () => {
    await button('Cancel all 2 that wait').click();
    await button('Sent: 0 of 2 printed').waitFor();
  });
  await page.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))');
  expect(await page.locator('.job').allInnerTexts()).toEqual([expect.stringContaining('Cancelled'), expect.stringContaining('Cancelled')]);
});

it('retries a lost Stop without sending the rest', async () => {
  await page.goto(labels);
  const accepted = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(jobs, async (route) => {
    const response = await route.fetch();
    accepted.resolve();
    await release.promise;
    await route.fulfill({ response });
  });
  await page.route('**/api/print/answers', async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await send().click();
  await accepted.promise;
  await button('Stop').click();
  release.resolve();
  await page.getByText(/No connection/).waitFor();
  await page.reload();
  await button('Retry stop').click();
  await send().waitFor();
  expect(await states()).toEqual(['cancelled']);
});
