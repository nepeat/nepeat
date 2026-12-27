import { afterEach, beforeEach, expect, it } from 'vitest';
import { SEARCH_LIMIT } from '../src/shared/match.js';
import type { Thing } from '../src/shared/types.js';
import { NOTHING, startApp, type TestApp } from './helpers.js';

let app: TestApp;
beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

const set = (manual: string, owner: object, method = 'PUT') => app.send(method, '/api/manuals', { manual, ...owner });
const product = { name: 'Orbit', model: 'O-22' };

it('shares a manual with every copy, keeps individual links separate and follows a move', async () => {
  const first = await app.add({ name: 'First', product });
  const type = { product: first.product!.id };
  const book = await app.add({ name: 'Operating guide', oneOffKind: 'Book' });
  const slip = await app.add({ name: 'Repair slip', oneOffKind: 'Paper' });
  expect((await set(book.id, type)).status).toBe(204);
  const other = await app.add({ name: 'Second', product });
  for (const manual of [book, slip]) {
    expect((await set(manual.id, { thing: first.id })).status).toBe(204);
  }
  expect((await set(slip.id, { thing: other.id })).ok).toBe(true);
  expect(await app.detail(first.code)).toMatchObject({ manuals: [book, slip], typeManuals: [book] });
  expect(await app.detail(other.code)).toMatchObject({ manuals: [slip], typeManuals: [book] });
  expect(await app.detail(book.code)).toMatchObject({ forThings: [first], forTypes: [first.product] });
  expect((await app.detail(slip.code)).forThings).toEqual([first, other]);
  const bin = await app.add({ name: 'Binder', type: 'bin' });
  await app.move(book.code, bin.id);
  const moved = await app.thing(book.code);
  expect((await app.detail(first.code)).typeManuals).toEqual([moved]);
  expect(await app.get(`/api/products/${type.product}/manuals`)).toEqual([moved]);
  await set(book.id, { thing: first.id }, 'DELETE');
  expect((await app.detail(first.code)).manuals).toEqual([slip]);
  expect((await app.detail(first.code)).typeManuals).toEqual([moved]);
  await app.send('PATCH', `/api/things/${other.code}`, { product: null });
  expect((await app.detail(other.code)).typeManuals).toBeUndefined();
  expect((await app.detail(other.code)).manuals).toEqual([slip]);
  await set(book.id, type, 'DELETE');
  expect((await app.detail(first.code)).typeManuals).toBeUndefined();
  expect((await app.detail(book.code)).forTypes).toBeUndefined();
});

it('does not move, dispose of, unlink or write history on the paper when a machine goes away', async () => {
  const box = await app.add({ name: 'Drawer', type: 'bin' });
  const guide = await app.add({ name: 'Guide', oneOffKind: 'Manual', parent: box.id });
  const history = (await app.detail(guide.code)).history;
  for (const state of ['sold', 'given_away', 'thrown_out']) {
    const machine = await app.add({ name: 'Plotter' });
    await set(guide.id, { thing: machine.id });
    const gone = await app.act(machine.code, 'liquidate', { state });
    expect((await app.detail(guide.code)).forThings).toContainEqual(gone);
    expect((await app.detail(machine.code)).manuals).toEqual([guide]);
  }
  expect(await app.detail(guide.code)).toMatchObject({ thing: guide, history });
});

it('refuses broken links and does not orphan a paper when its kind changes', async () => {
  const item = await app.add({ name: 'Plotter' });
  const book = await app.add({ name: 'Atlas', oneOffKind: 'Map' });
  const owner = { thing: item.id };
  expect((await set(item.id, { thing: book.id })).status).toBe(409);
  expect((await set(book.id, { thing: book.id })).status).toBe(400);
  expect((await set(book.id, { thing: item.code })).status).toBe(400);
  expect((await set(book.id, { ...owner, product: 1 })).status).toBe(400);
  expect((await set(book.id, { product: 999 })).status).toBe(404);
  expect((await set(book.id, { thing: NOTHING })).status).toBe(404);
  expect((await set(NOTHING, owner)).status).toBe(404);
  const retype = () => app.send('PATCH', `/api/things/${book.code}`, { oneOffKind: null });
  await set(book.id, owner);
  expect((await retype()).status).toBe(409);
  await app.send('DELETE', `/api/things/${item.code}`);
  expect((await set(book.id, owner)).status).toBe(404);
  expect((await app.detail(book.code)).forThings).toBeUndefined();
  expect((await retype()).ok).toBe(true);
});

it('drops a deleted type or paper without hiding the other links', async () => {
  const item = await app.add({ name: 'Plotter', product });
  const guide = await app.add({ name: 'Chart', oneOffKind: 'Paper' });
  const id = item.product!.id;
  await set(guide.id, { product: id });
  await set(guide.id, { thing: item.id });
  await app.send('PATCH', `/api/things/${item.code}`, { product: null });
  expect((await app.send('DELETE', `/api/products/${id}`)).ok).toBe(true);
  expect((await app.detail(guide.code)).forTypes).toBeUndefined();
  expect((await app.detail(item.code)).manuals).toEqual([guide]);
  await app.send('DELETE', `/api/things/${guide.code}`);
  expect((await app.detail(item.code)).manuals).toBeUndefined();
});

it('saves each pair only once and a late retry cannot restore an unlinked pair', async () => {
  const item = await app.add({ name: 'Plotter' });
  const paper = await app.add({ name: 'Checklist', oneOffKind: 'Paper' });
  const headers = { 'idempotency-key': crypto.randomUUID(), 'content-type': 'application/json' };
  const body = JSON.stringify({ manual: paper.id, thing: item.id });
  const retry = () => app.request('/api/manuals', { method: 'PUT', headers, body });
  expect((await retry()).ok).toBe(true);
  expect((await set(paper.id, { thing: item.id })).ok).toBe(true);
  expect((await app.detail(item.code)).manuals).toEqual([paper]);
  await set(paper.id, { thing: item.id }, 'DELETE');
  expect((await retry()).ok).toBe(true);
  expect((await app.detail(item.code)).manuals).toBeUndefined();
});

it('searches only one-offs before applying the result limit, including older labels', async () => {
  for (let i = 0; i < SEARCH_LIMIT; i++) await app.add({ name: `Orbit ${i}` });
  const sheet = await app.addOld('ITM-0042', 'Orbit wiring', { one_off_kind: 'Sheet' });
  for (const query of ['Orbit', 'ITM-0042', sheet.code]) {
    expect(await app.get<Thing[]>(`/api/search?q=${query}&oneOffs`)).toEqual([sheet]);
  }
});
