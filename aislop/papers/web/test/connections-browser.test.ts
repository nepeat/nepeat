import { expect, test } from 'vitest';
import { browserTests } from './browser.js';

const open = browserTests();

test('a connection can be ended beside Sign out, and one that did not end stays', async () => {
  for (const [width, height] of [[382, 580], [1280, 800]] as const) {
    const home = await open({ width, height });
    const { page, button } = home;
    let list = [
      { id: '2', name: 'catbot', made: '2026-12-28T09:00:00Z', used: '2026-12-28T18:00:00Z' },
      { id: '1', name: 'Laptop', made: '2026-11-03T09:00:00Z', used: '2026-11-20T18:00:00Z' },
    ];
    let works = false;
    await page.route('**/auth/connections', route => route.fulfill({ json: list }));
    await page.route('**/auth/connections/*/end', route => {
      expect(route.request().method()).toBe('POST');
      if (!works) return route.fulfill({ status: 503, json: { error: 'papers is not available right now' } });
      list = list.filter(one => !route.request().url().endsWith(`/${one.id}/end`));
      return route.fulfill({ status: 204 });
    });
    if (width < 1104) await home.visit('Library');
    await button('Connections').click();
    await button('End catbot').click();
    await page.getByRole('alert').getByText('papers is not available right now').waitFor();
    expect(await button('End catbot').count()).toBe(1);
    works = true;
    await button('End catbot').click();
    await button('End catbot').waitFor({ state: 'detached' });
    await button('End Laptop').click();
    await page.getByRole('dialog').getByText('None').waitFor();
    await button('Close').click();
  }
});
