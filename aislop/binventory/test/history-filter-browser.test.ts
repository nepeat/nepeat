import { expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';

it('finds older moves and other people across pages, retaining the filter beside a thing', async () => {
  const app = await serveBrowserApp(inject('site'));
  const page = await (await openChromium()).newPage({ baseURL: app.address });
  try {
    const { add, db, move } = app.running;
    const bin = await add({ name: 'Kit', type: 'bin' });
    const radio = await add({ name: 'Radio' });
    await move(radio.code, bin.id);
    await db.run("INSERT INTO users (name, created_at) VALUES ('Alex', 1)");
    await db.run("UPDATE events SET actor = (SELECT id FROM users WHERE name = 'Alex') WHERE type = 'stowed'");
    for (let i = 0; i < 51; i++) await add({ name: `Cable ${i}` });
    const filter = page.getByLabel('Filter history');
    const rows = page.locator('.history li');
    for (const width of [382, 1104]) {
      await page.setViewportSize({ width, height: 580 });
      await page.goto('/history');
      await rows.nth(49).waitFor();
      expect(await rows.getByText('Radio').count()).toBe(0);
      await filter.selectOption('moves');
      await rows.getByText('Radio').waitFor();
      expect(await rows.count()).toBe(1);
      await rows.locator('a').click();
      await page.waitForURL(`**/${radio.code}?list=history&activity=moves`);
      await page.goBack();
      expect(await filter.inputValue()).toBe('moves');
      await filter.selectOption('mine');
      await page.getByText('Show older').click();
      await rows.nth(52).waitFor();
      expect(await rows.getByText('by Alex').count()).toBe(0);
      await filter.selectOption('others');
      await rows.getByText('by Alex').waitFor();
      expect(await rows.count()).toBe(1);
      await filter.selectOption('counts');
      await page.getByText('No activity here yet.').waitFor();
      expect(await rows.count()).toBe(0);
    }
  } finally {
    await page.close();
    await app.close();
  }
}, 30_000);
