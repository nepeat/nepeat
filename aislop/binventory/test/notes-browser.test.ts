import { expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';

it.each([{ width: 382, height: 580 }, { width: 1280, height: 800 }])('shows a critical note above the details at $width px', async (viewport) => {
  const app = await serveBrowserApp(inject('site'));
  const page = await (await openChromium()).newPage({ baseURL: app.address, viewport, hasTouch: viewport.width < 500 });
  try {
    const drive = await app.running.add({ name: 'Spare drive', description: 'Blue cover' });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    await page.goto(`/${drive.code}`);
    await button('Add note').click();
    await dialog.getByLabel('Note', { exact: true }).fill('Inspect before use');
    await dialog.getByLabel('Critical').check();
    await dialog.getByLabel('AI').check();
    expect(await button('Save note').isDisabled()).toBe(true);
    await dialog.getByLabel('Model').fill('example/inspector-2');
    await button('Save note').click();
    const warning = page.getByRole('alert').filter({ hasText: 'Inspect before use' });
    await warning.getByText('AI · example/inspector-2').waitFor();
    await page.reload();
    await warning.waitFor();
    const box = (await warning.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThan(viewport.height);
    expect(box.y).toBeLessThan((await page.getByText('Blue cover').boundingBox())!.y);
    await button('Edit note').click();
    await dialog.getByLabel('Critical').uncheck();
    await dialog.getByLabel('AI').uncheck();
    await dialog.getByLabel('Note', { exact: true }).fill('Inspection complete');
    await button('Save note').click();
    await page.getByText('Inspection complete').waitFor();
    expect(await warning.count()).toBe(0);
    expect(await page.getByText('AI · example/inspector-2').count()).toBe(0);
    await button('Edit note').click();
    await button('Remove note').click();
    await page.getByRole('dialog', { name: 'Remove this note?' }).getByRole('button', { name: 'Remove note' }).click();
    await button('Undo note removal').waitFor();
    expect(await page.getByText('Inspection complete').count()).toBe(0);
    await button('Undo note removal').click();
    await page.getByText('Inspection complete').waitFor();
    await button('Add note').click();
    await dialog.waitFor();
    await expect.poll(async () => {
      if (await dialog.isVisible()) {
        if (viewport.width < 500) await page.touchscreen.tap(2, 2);
        else await page.mouse.click(2, 2);
      }
      return dialog.isVisible();
    }).toBe(false);
  } finally {
    await page.close();
    await app.close();
  }
});
