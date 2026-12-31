import { expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';

it.each([false, true])('recovers a saved count after losing the reply (reload: %s)', async (reload) => {
  const app = await serveBrowserApp(inject('site'));
  const page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 } });
  try {
    const bin = await app.running.add({ type: 'bin', name: 'Spares' });
    for (const name of ['Cable', 'Switch']) await app.running.add({ name, parent: bin.id });
    const path = `**/api/things/${bin.id}/count`;
    await page.goto(`/count/${bin.code}`);
    await page.getByRole('checkbox', { name: 'Cable' }).check();
    await page.getByRole('checkbox', { name: 'Switch' }).check();
    await page.getByRole('button', { name: 'Compare (2 ticked)' }).click();
    const save = page.getByRole('button', { name: 'Save count' });
    await page.route(path, async (route) => {
      await route.fetch();
      await route.abort();
    }, { times: 1 });
    const [first] = await Promise.all([page.waitForRequest(path), save.click()]);
    await page.getByText(/^No connection/).waitFor();
    expect((await app.running.thing(bin.code)).lastCountedAt).not.toBeNull();
    if (reload) {
      await page.reload();
      await page.getByText('2 ticked, 0 not seen.').waitFor();
    }
    const [retry] = await Promise.all([page.waitForResponse(path), save.click()]);
    expect(retry.status(), await retry.text()).toBe(200);
    expect(first.headers()['idempotency-key']).toBeTruthy();
    expect(retry.request().headers()['idempotency-key']).toBe(first.headers()['idempotency-key']);
    expect(retry.request().postData()).toBe(first.postData());
    await page.getByText('2 confirmed, 0 moved here, 0 not seen.').waitFor();
    expect((await app.running.detail(bin.code)).history.filter(({ type }) => type === 'counted')).toHaveLength(1);
    await page.reload();
    await page.getByRole('button', { name: 'Compare (0 ticked)' }).waitFor();
  } finally {
    await page.close();
    await app.close();
  }
});

it('starts a different request when the ticks change after a failed save', async () => {
  const app = await serveBrowserApp(inject('site'));
  const page = await (await openChromium()).newPage({ baseURL: app.address });
  try {
    const bin = await app.running.add({ type: 'bin', name: 'Spares' });
    await app.running.add({ name: 'Cable', parent: bin.id });
    const path = `**/api/things/${bin.id}/count`;
    await page.goto(`/count/${bin.code}`);
    await page.getByRole('button', { name: 'Compare (0 ticked)' }).click();
    const save = page.getByRole('button', { name: 'Save count' });
    await page.route(path, (route) => route.abort(), { times: 1 });
    const [first] = await Promise.all([page.waitForRequest(path), save.click()]);
    await page.getByText(/^No connection/).waitFor();
    await page.getByRole('checkbox', { name: /Cable/ }).check();
    const [updated] = await Promise.all([page.waitForRequest(path), save.click()]);
    expect(first.headers()['idempotency-key']).toBeTruthy();
    expect(updated.headers()['idempotency-key']).toBeTruthy();
    expect(updated.headers()['idempotency-key']).not.toBe(first.headers()['idempotency-key']);
    await page.getByText('1 confirmed, 0 moved here, 0 not seen.').waitFor();
  } finally {
    await page.close();
    await app.close();
  }
});
