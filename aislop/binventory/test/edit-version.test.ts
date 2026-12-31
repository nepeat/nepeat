import { afterEach, beforeEach, expect, it } from 'vitest';
import { editVersion } from '../src/server/things.js';
import { startApp, type TestApp } from './helpers.js';

let app: TestApp;
beforeEach(async () => { app = await startApp(); });
afterEach(async () => { await app.close(); });

it('accepts a version issued before the edit refactor and updates the corresponding fields', async () => {
  const item = await app.add({
    name: 'Meter', description: 'Small', elevation: 'Top', serialNumber: 'Unknown', identifiers: ['M-7'],
    assetTag: 'T-3', purchaseDate: '2026-01-02', priceCents: 1200, currency: 'EUR', seller: 'Market', holdsThings: true,
  });
  const { version } = await app.detail(item.id);
  expect(version).toMatchInlineSnapshot(`"ff2a83b79a02f110fc2cf0c53c82df217ff82d2a960abd9495e56dabf5a2486d"`);
  const changes = {
    description: 'Large', elevation: 'Low', serialNumber: 'M-8', identifiers: ['M-9'], assetTag: 'T-4',
    purchaseDate: '2026-03-04', priceCents: 2400, currency: 'USD', seller: 'Shop', holdsThings: false,
  };
  expect((await app.send('PATCH', `/api/things/${item.id}`, { version, ...changes })).status).toBe(200);
  const saved = await app.detail(item.id);
  expect(saved.thing).toMatchObject(changes);
  expect(saved.version).toMatchInlineSnapshot(`"3c436eca1ea9e3a79120f2d021fd91071cf59c5c97c5038fdf64a16c50115701"`);
});

it('keeps the ordering and omissions of conditional fields in outstanding versions', async () => {
  const bin = await app.add({ name: 'Parts', type: 'bin', binColor: 'blue', binLook: 'ammo', hideWhenEmpty: true });
  const child = { ...bin, type: 'location' as const, id: 'child' };
  const shelf = { ...bin, tier: 0, look: 'built-in' as const, doors: [{ from: 1, to: 1 }] };
  const item = await app.add({ name: 'Rice', type: 'consumable', quantity: 2 });
  expect({
    bin: editVersion(bin, [], []),
    location: editVersion({ ...child, name: 'Room' }, [child], []),
    shelf: editVersion(shelf, [{ ...bin, tier: 1 }], []),
    lots: editVersion({ ...item, tags: ['Dry'], food: true, lots: [{ quantity: 2, number: 'A', kind: 'best_by', date: '' }] }, [], []),
    estimate: editVersion({ ...item, quantity: null, level: 'plenty', estimate: 'About half' }, [], []),
    asset: editVersion({ ...item, type: 'asset', quantity: null, oneOffKind: 'Sample' }, [],
      [{ id: 4, name: 'Size', type: 'text', value: 'Small' }], 'revision'),
  }).toMatchInlineSnapshot(`
    {
      "asset": "8fc1d3672c4ed3ac76571584dc0cafd9637090cc81b5f81b2b0f8952fdd8b017",
      "bin": "d05669b765823d45c7ab196c7e2b3a9933c85b7b1c1bdd10dc628eb855429cfd",
      "estimate": "64feca38ab06ba634a3d24fbe3ead27bcef5a6a96be72acc992b46c743634035",
      "location": "31b8c123099156c6bfc13d6e7148234abb49c45048427722aacc5e14df083575",
      "lots": "4852bfa5458fcb20f5d95a2d7ff3ac72225c290a4561c224658f959daea18e26",
      "shelf": "7d8837a8314cd1bff4284d5107dba77304bdff5f32715aa797adbfd9ed7692dc",
    }
  `);
});
