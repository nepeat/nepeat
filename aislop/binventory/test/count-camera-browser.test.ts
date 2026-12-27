import { expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { fakeCamera } from './scan-browser-fixture.js';

it('opens the camera from the first screen of a long count and returns to it without restarting', async () => {
  const app = await serveBrowserApp(inject('site'));
  const browser = await openChromium([fakeCamera, '--use-fake-ui-for-media-stream']);
  const page = await browser.newPage({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
  try {
    const bin = await app.running.add({ type: 'bin', name: 'Cable tote' });
    for (let i = 0; i < 24; i++) await app.running.add({ name: `Cable ${i}`, parent: bin.id });
    await page.goto(`/count/${bin.code}`);
    const button = page.getByRole('button', { name: 'Open camera' });
    await button.waitFor();
    const box = (await button.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual((await page.locator('.tabs').boundingBox())!.y);
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    expect(await page.locator('video').count()).toBe(0);
    await button.tap();
    const close = page.getByRole('button', { name: 'Close the camera' });
    await expect.poll(() => close.evaluate((node) => node === node.ownerDocument.activeElement)).toBe(true);
    const video = await page.locator('video').elementHandle();
    await page.evaluate('scrollTo(0, 0)');
    await button.press('Enter');
    expect(await video!.evaluate((node) => {
      const { top, bottom } = node.getBoundingClientRect();
      return node.isConnected && top >= 0 && bottom <= node.ownerDocument.documentElement.clientHeight;
    })).toBe(true);
    await close.tap();
    await page.locator('video').waitFor({ state: 'detached' });
  } finally {
    await page.close();
    await app.close();
  }
});
