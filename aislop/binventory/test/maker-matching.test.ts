import { afterEach, beforeEach, expect, it } from 'vitest';
import type { LabelReading } from '../src/shared/label-values.js';
import { settle } from '../src/shared/match.js';
import { isUnitNumberOf, plainNumber } from '../src/shared/units.js';
import { names, startApp, type TestApp } from './helpers.js';

let app: TestApp;
beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

async function onLabel(serial: string) {
  const box = { x: 0, y: 0, width: 1, height: 1 };
  const codes = ['1PAB-100', `S${serial}`].map((text) => ({ text, format: 'Code128', box }));
  const body = new FormData();
  body.set('request', JSON.stringify({ mode: 'detect', codes }));
  const response = await app.request('/api/labels', { method: 'POST', body });
  const reading = (await response.json()) as LabelReading;
  expect(reading.findings).toContainEqual(expect.objectContaining({ field: 'serialNumber', value: serial }));
  return names(reading.existing);
}

it('ignores an unrelated old ID when checking a photo for duplicates', async () => {
  await app.addOld('ITM-0001', 'Saw');
  expect(await onLabel('ITM-0001')).toEqual([]);
});

it('matches a photographed serial even when it is another item’s old code', async () => {
  await app.addOld('ITM-0001', 'Saw');
  await app.add({ name: 'Drill', serialNumber: 'ITM-0001' });
  expect(await onLabel('ITM-0001')).toEqual(['Drill']);
  expect(names(await app.scan('ITM-0001'))).toEqual(['Saw']);
});

it('keeps a real serial match even when it is also the short ID of the same item', async () => {
  const item = await app.add({ name: 'Meter' });
  const serial = item.id.slice(0, 6);
  expect(await onLabel(serial)).toEqual([]);
  await app.send('PATCH', `/api/things/${item.code}`, { serialNumber: serial });
  expect(await onLabel(serial)).toEqual(['Meter']);
});

it.each(['serial number', 'identifier'])('finds a full machine tag stored alone as a legacy %s', async (field) => {
  const tag = '1S1234AC1J0AB12C';
  const item = await app.addOld('ITM-0001', 'Server', { serial_number: field === 'serial number' ? tag : '' });
  if (field === 'identifier') {
    await app.db.run('INSERT INTO identifiers (thing_id, value, plain) VALUES (?, ?, ?)', item.id, tag, plainNumber(tag));
  }
  for (const text of [tag, tag.toLowerCase()]) {
    const scanned = await app.scan(text);
    expect(names(scanned)).toEqual(['Server']);
    expect(isUnitNumberOf(text, scanned[0]!)).toBe(true);
    expect(settle(text, await app.search(text), { scanned: true })?.id).toBe(item.id);
  }
});

it('shows both records when one stores the whole tag and another stores the extracted serial', async () => {
  const tag = '02AB34CD56EF-aBcD12';
  await app.addOld('ITM-0001', 'Old switch', { serial_number: tag });
  await app.add({ name: 'New switch', serialNumber: '02AB34CD56EF' });
  const scanned = await app.scan(tag);
  expect(names(scanned).sort()).toEqual(['New switch', 'Old switch']);
  expect(settle(tag, scanned, { scanned: true })).toBeNull();
});
