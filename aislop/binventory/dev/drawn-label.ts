import type { Page } from 'playwright-core';

export async function drawnLabel(page: Page): Promise<string> {
  await page.locator('canvas.label-preview').first().waitFor();
  return page.evaluate<string>(`(async () => {
    const deadline = performance.now() + 10000;
    do {
      const canvas = document.querySelector('canvas.label-preview');
      if (canvas) {
        const { width, height } = canvas;
        const empty = Object.assign(document.createElement('canvas'), { width, height });
        const picture = canvas.toDataURL();
        if (picture !== empty.toDataURL()) return picture;
      }
      await new Promise(requestAnimationFrame);
    } while (performance.now() < deadline);
    throw new Error('The label is not drawn');
  })()`);
}
