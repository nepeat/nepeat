import { expect, inject, it } from 'vitest';
import type { Order } from '../src/shared/orders.js';
import { openChromium, serveBrowserApp } from './browser-app.js';

it('links a single type edit from History and shows old and new values on each affected page', async () => {
  const app = await serveBrowserApp(inject('site'));
  const page = await (await openChromium()).newPage({ baseURL: app.address });
  try {
    const { add, send } = app.running;
    const unit = await add({ product: { name: 'Meter' } });
    const type = unit.product!.id;
    await send('PUT', `/api/products/${type}`, { name: 'Gauge' });
    const purchase = { seller: 'Example Shop', orderNumber: null, currency: null, purchaseDate: null, paymentDate: null,
      billingAddress: null, shippingAddress: null, taxMinor: null, shippingMinor: null, totalMinor: null, fees: [],
      lines: [{ description: 'Gauge', quantity: 1, lineMinor: null, unitMinor: null, productId: type }] };
    const order = await (await send('POST', '/api/orders', purchase)).json() as Order;
    await send('PUT', `/api/orders/${order.id}`, { ...purchase, seller: 'Market' });
    const rows = page.locator('main .history li');
    for (const width of [382, 669, 1280]) {
      await page.setViewportSize({ width, height: 760 });
      await page.goto('/history');
      const list = page.locator('.history');
      await list.getByText('Edited type', { exact: true }).waitFor();
      expect(await list.getByText(/Renamed through type/).count()).toBe(0);
      await list.locator(`a[href="/types/${type}"]`).click();
      await rows.getByText('Name: Meter → Gauge').waitFor();
      expect(await rows.first().textContent()).toContain('by demo');
      await page.goto(`/${unit.code}`);
      await rows.getByText('Renamed through type · Name: Meter → Gauge').waitFor();
      await page.goto(`/orders/${order.id}`);
      await rows.getByText('Seller: Example Shop → Market').waitFor();
      expect(await page.evaluate('document.body.scrollWidth')).toBeLessThanOrEqual(width);
    }
    await send('DELETE', `/api/orders/${order.id}`);
    await page.goto('/history');
    const deleted = page.locator('.history li').filter({ hasText: 'Deleted order' });
    await deleted.getByText('Market').waitFor();
    expect(await deleted.locator('a').count()).toBe(0);
  } finally {
    await page.close();
    await app.close();
  }
});
