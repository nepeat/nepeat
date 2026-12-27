import { expect, inject, it } from 'vitest';
import type { Thing } from '../src/shared/types.js';
import { openChromium, serveBrowserApp } from './browser-app.js';

it('previews one borrower for the gathered batch, then lends and undoes the whole finish', async () => {
  const app = await serveBrowserApp(inject('site'));
  const page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 }, hasTouch: true });
  try {
    const { add, get, send, thing } = app.running;
    const bag = await add({ type: 'bin', name: 'Olive bag' });
    const lens = await add({ parent: bag.id, name: 'Portrait lens' });
    const cells = await add({ type: 'consumable', name: 'Studio cells', quantity: 7 });
    const items = [{ id: bag.id, quantity: 1 }, { id: cells.id, quantity: 3 }];
    const list = await send('POST', '/api/picks', { target: { name: 'Photo kit' }, items });
    expect(list.ok).toBe(true);
    for (const item of items) {
      expect((await send('POST', '/api/picks/1', { kind: 'mark', revision: 1, ...item })).ok).toBe(true);
    }
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await page.goto('/picks/1');
    await button('Finish (2)').tap();
    await button('Lend to a friend').tap();
    await page.getByLabel('Lend to', { exact: true }).fill('Ali');
    await page.getByLabel(/What goes along/).fill('Two caps');
    await button('Review loan').tap();
    await page.getByText(/everything inside to Ali/).waitFor();
    await page.getByText(/Lend 3 × Studio cells/).waitFor();
    expect(await get('/api/loans')).toEqual([]);
    await button('Confirm finish').tap();
    await button('Undo finish').waitFor();
    expect(await get<Thing[]>('/api/loans')).toHaveLength(2);
    expect(await thing(lens.id)).toMatchObject({ loan: { borrower: 'Ali', note: 'Two caps', root: { id: bag.id } } });
    expect(await thing(cells.id)).toMatchObject({ quantity: 4, loan: { remaining: 3 } });
    await button('Undo finish').tap();
    await button('Finish (2)').waitFor();
    expect(await get('/api/loans')).toEqual([]);
    expect(await thing(cells.id)).toEqual(cells);
    expect(await thing(lens.id)).toEqual(lens);
  } finally {
    await page.close();
    await app.close();
  }
});
