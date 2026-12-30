import { join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { expect, inject, it } from 'vitest';
import { rackScene } from '../dev/rack-scene.js';
import type { Thing } from '../src/shared/types.js';
import { launchChromium, serveBrowserApp } from './browser-app.js';
import { writeFeed } from './camera-feed.js';

const site = inject('site');

it('lights a bin behind a covered label using its neighbours, and stops the camera on close', async () => {
  const app = await serveBrowserApp(site);
  const { running } = app;
  try {
    const [rack, level] = await (await running.send('POST', '/api/shelves', { name: 'Bench', tiers: 1 })).json() as [Thing, Thing];
    const bins = [];
    for (const name of ['Wires', 'Glass', 'Straps']) bins.push(await running.add({ type: 'bin', name, parent: level.id }));
    const { input, buffer } = rackScene(bins, [level]);
    const body = new FormData();
    body.set('input', JSON.stringify(input));
    body.set('photo', new Blob([new Uint8Array(buffer)], { type: 'image/jpeg' }));
    const save = await running.request(`/api/things/${rack.code}/rack-photo`, {
      method: 'POST', body, headers: { 'Idempotency-Key': crypto.randomUUID() },
    });
    expect(save.status).toBe(200);
    const pen = createCanvas(1280, 896).getContext('2d');
    pen.drawImage(await loadImage(buffer), 0, 0, 1280, 896);
    pen.fillStyle = '#caa672';
    pen.fillRect(520, 170, 200, 150);
    const feed = join(running.directory, 'rack.y4m');
    const data = new Uint8ClampedArray(pen.getImageData(0, 0, 1280, 896).data);
    writeFeed(feed, [{ seconds: 1, picture: { data, width: 1280, height: 896 } }]);
    const camera = await launchChromium([
      '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${feed}`,
    ]);
    try {
      const page = await camera.newPage({ baseURL: app.address, viewport: { width: 1280, height: 800 } });
      await page.goto(`/${bins[1]!.code}`);
      await page.locator('.rack-tools').getByRole('button', { name: 'Find', exact: true }).click();
      const dialog = page.locator('.rack-photo-dialog');
      await dialog.getByText(/Estimated from/).waitFor();
      const lit = dialog.locator('polygon.lit');
      expect(await lit.getAttribute('aria-label')).toContain('Glass');
      const video = (await dialog.locator('video').boundingBox())!;
      const found = (await lit.boundingBox())!;
      expect(Math.abs((found.x + found.width / 2 - video.x) / video.width - .5)).toBeLessThan(.06);
      const track = await page.evaluateHandle<{ readyState: string }>("document.querySelector('.live-rack video').srcObject.getVideoTracks()[0]");
      const renamed = await running.send('PATCH', `/api/things/${bins[1]!.id}`, { name: 'Tempered glass' });
      expect(renamed.ok).toBe(true);
      await expect.poll(() => page.locator('main h1').allInnerTexts()).toContain('Tempered glass');
      expect(await track.evaluate((t) => t.readyState)).toBe('live');
      expect(await page.evaluate('document.querySelector(".live-rack video").srcObject.getVideoTracks()[0].readyState')).toBe('live');
      expect(await lit.getAttribute('aria-label')).toContain('Glass');
      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect.poll(() => track.evaluate((t) => t.readyState)).toBe('ended');
    } finally {
      await camera.close();
    }
  } finally {
    await app.close();
  }
});
