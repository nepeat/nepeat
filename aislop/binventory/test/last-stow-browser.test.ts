import { expect, inject, it } from 'vitest';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { shown } from './helpers.js';

it('offers the last successful stow first, even on a level, without guessing or changing a search', async () => {
  const app = await serveBrowserApp(inject('site'));
  const page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
  try {
    const { add, send } = app.running;
    const room = await add({ type: 'location', name: 'Basement' });
    const rack = await send('POST', '/api/shelves', { parent: room.id, name: 'Metal rack', tiers: 4 });
    const [, level] = await rack.json() as Thing[];
    const box = await add({ type: 'bin', name: 'Yellow box', parent: room.id });
    const radio = await add({ name: 'Radio', parent: box.id });
    const places = page.getByRole('list', { name: 'Places' }).locator('.row');
    await page.goto(`/stow/${level!.code}`);
    const field = page.getByLabel('What are you putting in?');
    await field.fill(radio.code);
    await field.press('Enter');
    await page.getByText('Stowed just now (1)').waitFor();
    await page.getByText('Change bin').tap();
    await places.first().getByText('Last stow').waitFor();
    expect(await places.first().textContent()).toContain(shown(level!));
    await page.getByLabel('Code or name of the bin').fill(box.name);
    await page.getByRole('list', { name: 'Matches' }).getByText(box.name).tap();
    await field.waitFor();
    await page.getByText('Change bin').tap();
    await places.first().getByText('Last stow').waitFor();
    await places.first().tap();
    await page.waitForURL(`**/stow/${level!.code}`);
    await page.goto(`/stow/${box.code}`);
    await field.fill(radio.code);
    await field.press('Enter');
    await page.getByText('Stowed just now (1)').waitFor();
    await page.goto('/stow');
    await places.first().getByText('Last stow').waitFor();
    expect(await places.filter({ hasText: box.name }).count()).toBe(1);
    expect(await places.first().textContent()).toContain(shown(box));
  } finally {
    await page.close();
    await app.close();
  }
});
