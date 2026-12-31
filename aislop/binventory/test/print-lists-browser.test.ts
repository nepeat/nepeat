import type { Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it, vi } from 'vitest';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let bin: Thing;
let tape: Thing;

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'));
  page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 } });
  // Nothing says that something was changed elsewhere, as when the connection is lost.
  await page.routeWebSocket(/api\/changes/, () => {});
  bin = await app.running.add({ type: 'bin', name: 'Tool chest' });
  tape = await app.running.add({ type: 'consumable', name: 'Tape refill', parent: bin.id });
});
afterEach(async () => {
  await page.close();
  await app.close();
});

const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true }).last();
const send = () => button(/^Send \d+ label/);
const pictures = () => page.getByRole('img', { name: /^Label for/ });

it('sends nothing from a list that was open before until that is loaded again, and shows none of it when that fails', async () => {
  await page.goto(`/labels?codes=${bin.code},${tape.code}`);
  await send().waitFor();
  await button('Clear').click();
  await page.getByText('Choose what to label.').waitFor();
  const field = page.getByPlaceholder('Code or name to label');
  await field.fill(bin.code);
  await field.press('Enter');
  await send().waitFor();
  const released = Promise.withResolvers<void>();
  await page.route(`**/api/scan?code=${bin.code}`, async (route) => {
    await released.promise;
    await route.fulfill({ status: 429, json: { error: 'Try later' } });
  });
  const asked = page.waitForRequest(`**/api/scan?code=${bin.code}`);
  await field.fill(tape.code);
  await field.press('Enter');
  await asked;
  expect(await pictures().count()).toBe(1);
  expect(await send().isDisabled()).toBe(true);
  released.resolve();
  await page.getByText('Try later').waitFor();
  expect(await pictures().count()).toBe(0);
  expect(await send().count()).toBe(0);
});

it('does not take the list that was still loading when it was cleared', async () => {
  await page.goto(`/labels?codes=${bin.code}`);
  await send().waitFor();
  await page.waitForLoadState('networkidle');
  const released = Promise.withResolvers<void>();
  let asked = 0;
  await page.route(`**/api/scan?code=${tape.code}`, async (route) => {
    const response = await route.fetch();
    if (++asked <= 2) await released.promise;
    await route.fulfill({ response }).catch(() => undefined);
  });
  const field = page.getByPlaceholder('Code or name to label');
  const add = async (code: string) => {
    await field.fill(code);
    await field.press('Enter');
  };
  await page.evaluate(`history.replaceState(history.state, '', '/labels?codes=${bin.code},${tape.code}'); dispatchEvent(new PopStateEvent('popstate'))`);
  await expect.poll(() => asked).toBe(1);
  await button('Clear').click();
  await page.getByText('Choose what to label.').waitFor();
  asked = 2;
  await app.running.send('PATCH', `/api/things/${tape.id}`, { name: 'Tape, wide' });
  await add(bin.code);
  await send().waitFor();
  await add(tape.code);
  await page.getByRole('checkbox', { name: /Tape, wide/ }).waitFor();
  released.resolve();
  await page.waitForTimeout(200);
  expect(await page.getByText('Tape refill').count()).toBe(0);
});

it('asks again whether a pair is still together when its label is chosen again', async () => {
  const other = await app.running.add({ type: 'bin', name: 'Other box' });
  await page.goto(`/labels?codes=${bin.code}`);
  await page.getByRole('combobox', { name: 'Label kind' }).first().selectOption(tape.id);
  await page.getByRole('img', { name: `Label for ${bin.code} and ${tape.code}` }).waitFor();
  const tick = page.locator('.nest').first().getByRole('checkbox').first();
  await tick.uncheck();
  await page.getByText('Nothing is chosen.').waitFor();
  expect((await app.running.move(tape.code, other.id)).status).toBeLessThan(300);
  await tick.check();
  await page.getByText('These are no longer together.').waitFor();
  expect(await send().isDisabled()).toBe(true);
});

it('shows what was printed by the time of Refresh, also when an older answer is still on its way', async () => {
  const released = Promise.withResolvers<void>();
  const answers: string[] = [];
  let heading = 'Before';
  await page.route('**/api/print/recent', async (route) => {
    const now = heading;
    answers.push(now);
    if (now === 'Before') await released.promise;
    await route.fulfill({ json: [{ id: 1, custom: { heading: now, text: 'Demo' }, length: 75, printedAt: 1 }] }).catch(() => undefined);
  });
  await page.goto('/labels');
  // A connection that comes up late loads everything once more, which must not be what answers here.
  await page.waitForLoadState('networkidle');
  await page.getByText('Reprint', { exact: true }).first().click();
  await expect.poll(() => answers).toContain('Before');
  heading = 'After';
  await button('Refresh').click();
  await page.getByText('After · Demo').waitFor();
  released.resolve();
  await page.waitForTimeout(200);
  expect(await page.locator('.reprint-row').allInnerTexts()).toEqual([expect.stringContaining('After')]);
});
