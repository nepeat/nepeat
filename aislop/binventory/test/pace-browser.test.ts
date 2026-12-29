import { expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';

it('opens pace from History, compares sessions and returns on a phone and desktop', async () => {
  const app = await serveBrowserApp(inject('site'));
  const page = await (await openChromium()).newPage({ baseURL: app.address, timezoneId: 'America/Los_Angeles' });
  try {
    const { add, db } = app.running;
    for (const minutes of [85, 70, 55, 10, 4, 0]) {
      const { id } = await add({ name: `Spool ${minutes}` });
      await db.run('UPDATE events SET at = ? WHERE thing_id = ?', Date.now() - 60_000 * minutes, id);
    }
    for (const width of [382, 669, 1104]) {
      await page.setViewportSize({ width, height: 580 });
      await page.goto('/history');
      await page.getByRole('link', { name: 'Pace' }).waitFor();
      expect(await page.evaluate('document.querySelector("h1").offsetHeight')).toBeLessThan(45);
      await page.getByRole('link', { name: 'Pace' }).click();
      await page.getByText('In progress').waitFor();
      expect(await page.locator('.pace-rate b').textContent()).toBe('18');
      expect(await page.locator('.pace-best b').textContent()).toBe('6 / hr');
      await page.locator('.pace-bars button').first().click();
      await page.getByText('Past session').waitFor();
      expect(await page.locator('.pace-rate b').textContent()).toBe('6');
      expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(width);
      await page.locator('main a[href="/history"]').click();
      await page.getByLabel('Filter history').waitFor();
    }
  } finally {
    await page.close();
    await app.close();
  }
}, 30_000);
