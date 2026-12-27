import { expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';

it('rechecks a missed item in place before saving a count and keeps the same ticks on return', async () => {
  const app = await serveBrowserApp(inject('site'));
  const page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
  try {
    const bin = await app.running.add({ type: 'bin', name: 'Spares' });
    const first = await app.running.add({ name: 'Switch', serialNumber: 'SW-014', parent: bin.id });
    const other = await app.running.add({ name: 'Switch', serialNumber: 'SW-015', parent: bin.id });
    await page.goto(`/count/${bin.code}`);
    const compare = page.getByRole('button', { name: /^Compare/ });
    const tick = page.getByRole('checkbox', { name: /SW-014/ });
    await compare.tap();
    await page.getByText('Not seen (2)').waitFor();
    await tick.tap();
    await page.getByText('1 confirmed here.').waitFor();
    expect(await page.locator('.changes li').count()).toBe(2);
    expect(await page.getByText('Will be marked unverified').count()).toBe(1);
    await tick.press('Space');
    await page.getByText('Not seen (2)').waitFor();
    await tick.press('Space');
    await page.getByRole('button', { name: 'Keep counting' }).tap();
    expect(await tick.isChecked()).toBe(true);
    await compare.tap();
    await page.getByText('Not seen (1)').waitFor();
    expect((await app.running.thing(bin.code)).lastCountedAt).toBeNull();
    await page.getByRole('button', { name: 'Save count' }).tap();
    await page.getByText('1 confirmed, 0 moved here, 1 not seen.').waitFor();
    expect((await app.running.thing(first.code)).sighting).toBe('seen');
    expect((await app.running.thing(other.code)).sighting).toBe('unverified');
  } finally {
    await page.close();
    await app.close();
  }
});
