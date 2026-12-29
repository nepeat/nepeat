import { afterEach, beforeEach, expect, it } from 'vitest';
import { PAIRING_NAMES, readPairing } from '../src/shared/pairing.js';
import { startApp, type TestApp } from './helpers.js';

const matter = 'MT:Y.K9042C00KA0648G00';
const zigbee = '83FED3407A939723A5C639B26916D505C3B5';
const eui = '000D6F0000000001';
const zwave = '900132782003515253545541424344453132333435212223242500100435301537022065520001000000300578';
const dsk = '51525-35455-41424-34445-31323-33435-21222-32425';

it('checks CHIP short and long manual codes and decodes the bit fields of a Matter QR code', async () => {
  expect(await readPairing(matter)).toEqual({ name: 'Matter code', payload: matter, grouped: '3497-011-2332', number: '34970112332' });
  expect(await readPairing('0020-480-0002')).toMatchObject({ number: '00204800002' });
  expect(await readPairing('641295075345367145262')).toMatchObject({ name: 'Matter code' });
  for (const text of ['3497-011-2333', '3497-101-2332', '641295075345367145260', '00000000000', 'MT:-----', matter + '0', matter.replace('Y', 'X')]) {
    expect(await readPairing(text)).toBeUndefined();
  }
});

it('checks the little-endian Zigbee CRC, including common printed EUI64 and install-code pairs', async () => {
  for (const payload of [`Z:${eui}$I:${zigbee}$M:1`, `G$M:Light$A:${eui}$I:${zigbee}`, `${eui}|${zigbee}`, `|${eui}|${zigbee}|`,
    `HUE:Z:${zigbee} M:${eui} D:123`, `RB01SG${'1'.repeat(34)}${eui}DLK${zigbee}`, `EUI64: ${eui} IC: ${zigbee}`]) {
    expect(await readPairing(payload)).toMatchObject({ number: zigbee, eui, payload });
  }
  expect(await readPairing('83fe d340 7a93 9723 a5c6 39b2 6916 d505 c3b5')).toMatchObject({ number: zigbee });
  expect(await readPairing(zigbee.slice(0, -4) + 'B5C3')).toBeUndefined();
});

it('checks SmartStart checksum, required product blocks and unsigned DSK groups', async () => {
  expect(await readPairing(zwave)).toMatchObject({ payload: zwave, grouped: dsk });
  expect(await readPairing(dsk)).toEqual({ name: 'Z-Wave DSK', grouped: dsk, number: dsk.replaceAll('-', '') });
  for (const text of [zwave.replace('32782', '32783'), zwave.slice(0, -1), dsk.replace('51525', '65536')]) {
    expect(await readPairing(text)).toBeUndefined();
  }
});

let app: TestApp;
beforeEach(async () => { app = await startApp(); });
afterEach(() => app.close());

it('protects built-ins, finds QR and manual forms in either direction, and warns before sharing a code', async () => {
  const fields = await app.get<{ name: string; id: number }[]>('/api/attributes');
  for (const [index, name] of PAIRING_NAMES.entries()) {
    const id = fields.find((field) => field.name === name)!.id;
    expect((await app.send('PATCH', `/api/attributes/${id}`, { name: 'Renamed' })).status).toBe(409);
    expect((await app.send('DELETE', `/api/attributes/${id}`, { things: 0 })).status).toBe(409);
    const value = [matter, `Z:${eui}$I:${zigbee}`, zwave][index]!;
    const manual = ['3497-011-2332', zigbee, dsk][index]!;
    const first = await app.add({ attributes: [{ id, value }] });
    expect((await app.detail(first.id)).attributes).toMatchObject([{ value }]);
    expect(JSON.stringify((await app.detail(first.id)).history)).not.toContain(value);
    for (const query of [manual, value]) {
      expect(await (await app.send('POST', '/api/search', { query, exact: true })).json()).toMatchObject([{ id: first.id }]);
      expect(await app.search(query)).toMatchObject([{ id: first.id }]);
    }
    const second = await app.add({ type: 'consumable' });
    const edit = (keepAnyway: boolean) => app.send('PATCH', `/api/things/${second.id}`, { attributes: [{ id, value: manual, keepAnyway }] });
    expect((await edit(false)).status).toBe(422);
    expect((await app.detail(second.id)).attributes).toEqual([]);
    expect((await edit(true)).status).toBe(200);
    expect(await app.search(value)).toHaveLength(2);
    expect(await app.search(value.slice(0, 8))).toHaveLength(0);
  }
});

it('keeps a UniFi setup code private and finds the device by MAC only', async () => {
  const name = 'UniFi setup code';
  const serialNumber = '245A4C00AB01';
  const pin = 'aBcD12';
  const value = `${serialNumber}-${pin}`;
  expect(await readPairing(value)).toEqual({ name, number: pin, grouped: pin, payload: value });
  expect(await readPairing(pin)).toBeUndefined();
  expect(await readPairing(pin, name)).toMatchObject({ name, number: pin });
  const item = await app.add({ serialNumber, attributes: [{ name, type: 'text', value }] });
  const detail = await app.detail(item.id);
  expect(detail.attributes).toMatchObject([{ name, value }]);
  expect(JSON.stringify(detail.history)).not.toContain(pin);
  expect(await app.search(pin)).toEqual([]);
  expect(await app.scan(pin)).toEqual([]);
  expect(await app.scan(value)).toMatchObject([{ id: item.id }]);
  const duplicate = await app.send('POST', '/api/things', { name: 'Another', attributes: [{ name, type: 'text', value: pin }] });
  expect(duplicate.status).toBe(422);
  expect(await duplicate.text()).not.toContain(pin);
});

it('preserves odd codes on unrelated edits and redacts historical text attributes', async () => {
  const value = '3497-011-2333';
  const attrs = { name: 'Matter Code', type: 'text' as const, value };
  const refused = await app.send('POST', '/api/things', { attributes: [attrs] });
  expect(refused.status).toBe(422);
  expect(await refused.text()).not.toContain(value);
  const item = await app.add({ attributes: [{ ...attrs, keepAnyway: true }] });
  await app.db.run("UPDATE events SET detail = ? WHERE type = 'attribute'", JSON.stringify({ attribute: { ...attrs, id: 2 } }));
  expect((await app.send('PATCH', `/api/things/${item.id}`, { name: 'Still here' })).status).toBe(200);
  const detail = await app.detail(item.id);
  expect(detail.attributes).toMatchObject([{ value }]);
  expect(JSON.stringify(detail.history)).not.toContain(value);
  expect(await app.search(value)).toHaveLength(1);
  const unusual = 'very odd print';
  await app.add({ attributes: [{ ...attrs, value: unusual, keepAnyway: true }] });
  expect(await app.search(unusual)).toHaveLength(1);
  expect(await app.scan(unusual)).toHaveLength(1);
});
