import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ProductDetail } from '../src/shared/types.js';
import { NOTHING, startApp, type TestApp } from './helpers.js';

let app: TestApp;
beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

const link = (manual: string, target: { thing: string } | { product: number }, linked = true) =>
  app.send('POST', '/api/manuals', { manual, target, linked });

it('shares a one-off by type and by unit independently, following moves, renames and changes of type', async () => {
  const room = await app.add({ name: 'Study', type: 'location' });
  const box = await app.add({ name: 'Binders', type: 'bin', parent: room.id });
  const first = await app.add({ name: 'Workshop meter', product: { name: 'Meter' } });
  const product = first.product!.id;
  const guide = await app.add({ name: 'Calibration', oneOffKind: 'Booklet' });
  const slip = await app.add({ name: 'Repairs', oneOffKind: 'Paper' });
  expect((await app.detail(first.code)).manuals).toBeUndefined();
  expect((await link(guide.id, { product })).status).toBe(204);
  const second = await app.add({ product: { id: product } });
  for (const paper of [guide, slip, slip]) expect((await link(paper.id, { thing: first.id })).status).toBe(204);
  await app.move(guide.code, box.id);
  await app.send('PATCH', `/api/things/${guide.code}`, { name: 'Adjustments' });
  const type = () => app.get<ProductDetail>(`/api/products/${product}`);
  expect((await type()).manuals).toMatchObject([{ name: 'Adjustments', path: [{ name: 'Study' }, { name: 'Binders' }] }]);
  expect((await app.detail(first.id)).manuals?.map((paper) => paper.id)).toEqual([guide.id, slip.id]);
  expect(await app.detail(second.id)).toMatchObject({ typeManuals: (await type()).manuals });
  expect((await app.detail(second.id)).manuals).toBeUndefined();
  expect((await app.detail(guide.id)).belongsTo).toMatchObject({ products: [{ id: product }], things: [{ id: first.id }] });
  await app.send('PATCH', `/api/things/${first.code}`, { product: null });
  expect((await app.detail(first.code)).typeManuals).toBeUndefined();
  expect((await app.detail(first.code)).manuals).toHaveLength(2);
  await link(guide.id, { thing: first.id }, false);
  expect((await app.detail(guide.id)).belongsTo).toMatchObject({ products: [{ id: product }], things: [] });
  await link(guide.id, { product }, false);
  expect((await type()).manuals).toBeUndefined();
  expect((await app.detail(guide.code)).belongsTo).toBeUndefined();
});

it('rejects bad links and does not recreate an unlinked manual on replay', async () => {
  const unit = await app.add({ name: 'Radio' });
  const paper = await app.add({ name: 'Wiring', oneOffKind: 'Paper' });
  expect((await link(unit.id, { thing: paper.id })).status).toBe(409);
  expect((await link(paper.id, { thing: paper.id })).status).toBe(409);
  expect((await link(paper.id, { thing: NOTHING })).status).toBe(404);
  expect((await link(paper.id, { product: 123 })).status).toBe(404);
  expect((await link(paper.id, { thing: unit.id, product: 1 })).status).toBe(400);
  const key = randomUUID();
  const repeat = () => app.request('/api/manuals', {
    method: 'POST', headers: { 'idempotency-key': key },
    body: JSON.stringify({ manual: paper.id, target: { thing: unit.id }, linked: true }),
  });
  expect((await repeat()).status).toBe(204);
  const convert = () => app.send('PATCH', `/api/things/${paper.id}`, { oneOffKind: null });
  expect((await convert()).status).toBe(409);
  await link(paper.id, { thing: unit.id }, false);
  expect((await repeat()).status).toBe(204);
  expect((await app.detail(unit.id)).manuals).toBeUndefined();
  expect((await convert()).ok).toBe(true);
});

it('leaves the manual and its links alone on disposal, and drops only the links of deleted things', async () => {
  const paper = await app.add({ name: 'Field guide', oneOffKind: 'Manual' });
  for (const state of ['sold', 'given_away', 'thrown_out']) {
    const unit = await app.add({ name: 'Meter' });
    await link(paper.id, { thing: unit.id });
    await app.act(unit.code, 'liquidate', { state });
    expect(await app.thing(paper.code)).toEqual(paper);
    expect((await app.detail(unit.id)).manuals).toEqual([paper]);
    await app.send('DELETE', `/api/things/${unit.id}`);
    expect((await app.detail(paper.id)).belongsTo).toBeUndefined();
  }
  const unit = await app.add({ name: 'Compass' });
  await link(paper.id, { thing: unit.id });
  await app.send('DELETE', `/api/things/${paper.id}`);
  expect((await app.detail(unit.id)).manuals).toBeUndefined();
  expect((await link(paper.id, { thing: unit.id })).status).toBe(404);
});
