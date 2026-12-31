import { expect, inject, it } from 'vitest';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';

it('retries an offline Take once with the same request ID when the connection returns', async () => {
  const app = await serveBrowserApp(inject('site'));
  const page = await (await openChromium()).newPage({ baseURL: app.address });
  try {
    const tape = await app.running.add({ type: 'consumable', name: 'Tape', quantity: 5 });
    const keys: string[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/pick')) keys.push(request.headers()['idempotency-key']!);
    });
    await page.goto(`/${tape.code}`);
    const take = page.getByRole('button', { name: 'Take 1', exact: true });
    await take.waitFor();
    await page.context().setOffline(true);
    await page.getByText(/Offline ·/).waitFor();
    await take.click();
    await page.getByRole('button', { name: 'Try again: Take 1' }).waitFor();
    await page.context().setOffline(false);
    await page.locator('.title-line').getByText('4 left', { exact: true }).waitFor();
    await take.waitFor();
    expect(keys[0]).toBeTruthy();
    expect(keys).toEqual([keys[0], keys[0]]);
    expect((await app.running.thing(tape.id)).quantity).toBe(4);
  } finally {
    await page.close();
    await app.close();
  }
});

it('offers a count correction instead of taking too many, without limiting Add', async ({ onTestFinished }) => {
  const app = await serveBrowserApp(inject('site'));
  const page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 } });
  onTestFinished(async () => { await page.close(); await app.close(); });
  const item = await app.running.add({ name: 'Tape', type: 'consumable', quantity: 1 });
  await page.goto(`/${item.code}`);
  await page.getByLabel('amount', { exact: true }).fill('5');
  expect(await page.getByRole('button', { name: 'Take 5' }).isDisabled()).toBe(true);
  expect(await page.getByRole('link', { name: 'Correct count' }).getAttribute('href')).toBe(`/${item.code}/edit`);
  await page.getByRole('button', { name: 'Add 5' }).click();
  await page.getByText('6 left', { exact: true }).first().waitFor();
  await page.getByRole('button', { name: 'Take 5' }).click();
  await page.getByText('1 left', { exact: true }).first().waitFor();
  expect((await app.running.detail(item.id)).history[0]?.detail).toEqual({ take: 5, left: 1 });
});

it('shows the old and new count in History and can undo the correction', async ({ onTestFinished }) => {
  const app = await serveBrowserApp(inject('site'));
  const page = await (await openChromium()).newPage({ baseURL: app.address });
  onTestFinished(async () => { await page.close(); await app.close(); });
  const item = await app.running.add({ name: 'Screws', type: 'consumable', quantity: 140 });
  await page.goto(`/${item.code}/edit`);
  await page.getByLabel('Quantity', { exact: true }).fill('90');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('90 left', { exact: true }).first().waitFor();
  expect(await page.locator('.history').innerText()).toContain('Corrected count from 140 to 90');
  await page.getByRole('button', { name: 'Undo count correction' }).click();
  await page.getByText('140 left', { exact: true }).first().waitFor();
  await page.getByText('Undid count correction from 90 to 140').waitFor();
  expect(await page.getByRole('button', { name: 'Undo count correction' }).count()).toBe(0);
});

it.each(['quantity', 'level'])('can retry the same %s change even when the item now shows Out', async (kind) => {
  const app = await serveBrowserApp(inject('site'));
  const page = await (await openChromium()).newPage({ baseURL: app.address });
  try {
    const counted = kind === 'quantity';
    const item = await app.running.add({ name: 'Clips', type: 'consumable', ...(counted && { quantity: 10 }) });
    await page.goto(`/${item.code}`);
    await page.route('**/pick', async (route) => {
      await route.fetch();
      await route.abort();
    }, { times: 1 });
    if (counted) {
      await page.getByLabel('amount', { exact: true }).fill('10');
      await page.getByRole('button', { name: 'Take 10' }).click();
    } else {
      await page.getByText('Out', { exact: true }).click();
    }
    await page.getByText(/^No connection/).waitFor();
    await page.evaluate('dispatchEvent(new Event("online"))');
    await page.locator('.title-line').getByText('Out', { exact: true }).waitFor();
    const retry = page.getByRole('button', { name: counted ? 'Try again: Take 10' : 'Try again: Out' });
    expect(await retry.isVisible()).toBe(true);
    await retry.click();
    if (counted) await page.getByRole('button', { name: 'Add 10' }).click();
    else await page.getByText('Low', { exact: true }).click();
    await expect.poll(async () => (await app.running.detail(item.id)).history.map((event) => event.type))
      .toEqual(['restocked', 'picked', 'added']);
    expect(await app.running.thing(item.id)).toMatchObject(counted ? { quantity: 10 } : { level: 'low' });
  } finally {
    await page.close();
    await app.close();
  }
});

it('can take stock from the first screen of a label deep inside a rack', async () => {
  const app = await serveBrowserApp(inject('site'));
  const page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
  try {
    const house = await app.running.add({ type: 'location', name: 'House' });
    const room = await app.running.add({ type: 'location', name: 'Basement', parent: house.id });
    const rack = await app.running.send('POST', '/api/shelves', { parent: room.id, name: 'Steel rack', tiers: 5 });
    const [, level] = await rack.json() as Thing[];
    const tote = await app.running.add({ type: 'bin', name: 'Network spares', parent: level!.id });
    const ties = await app.running.add({ type: 'consumable', name: 'Reusable hook and loop ties, 20 cm', parent: tote.id, quantity: 6 });
    await page.goto(`/${ties.code}`);
    const take = page.getByRole('button', { name: 'Take 1' });
    await take.waitFor();
    const box = (await take.boundingBox())!;
    expect(box.y + box.height).toBeLessThan((await page.locator('.tabs').boundingBox())!.y);
    await take.tap();
    await page.getByText('5 left', { exact: true }).waitFor();
    expect(await page.evaluate('scrollY')).toBe(0);
    expect((await app.running.thing(ties.id)).quantity).toBe(5);
  } finally {
    await page.close();
    await app.close();
  }
});
