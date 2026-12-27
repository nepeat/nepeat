import { expect, inject, it } from 'vitest';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';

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
