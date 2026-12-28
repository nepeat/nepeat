import { afterEach, expect, it, vi } from 'vitest';
import { prepareZXingModule as prepareReader } from 'zxing-wasm/reader';
import readerWasm from 'zxing-wasm/reader/zxing_reader.wasm?url&inline';
import { prepareZXingModule as prepareWriter } from 'zxing-wasm/writer';
import writerWasm from 'zxing-wasm/writer/zxing_writer.wasm?url&inline';
import { CLEAR, render, type Placed } from '../../bench/scene.js';
import { groupFlowUnits, readFlowPhoto } from '../../src/client/flow-photos.js';
import * as pictures from '../../src/client/scanning/pictures.js';
import { readCodes } from '../../src/client/scanning/read.js';
import * as reader from '../../src/client/scanning/reader.js';
import type { Point, Sighting } from '../../src/client/scanning/types.js';

const FIRST = 'XX0ABCDE7403141P0A1B';
const SECOND = 'XX0ABCDE7403141P0A1C';
const MAKER_A = 'NV9901X00001';
const MAKER_B = 'NV9901X00002';
const PART = '900-9X999-0001-ST0';

function code(text: string, x = 0, y = 0, rotation = 0, format = 'Code128'): Sighting {
  const angle = rotation * Math.PI / 180;
  const point = (u: number, v: number): Point => [
    x + u * Math.cos(angle) - v * Math.sin(angle),
    y + u * Math.sin(angle) + v * Math.cos(angle),
  ];
  return { code: text, raw: text, format, outline: [point(-100, -8), point(100, -8), point(100, 8), point(-100, 8)] };
}

afterEach(() => vi.restoreAllMocks());

it('keeps each piece label once, separate from product codes and ambiguous pairings', async () => {
  const az = 'AZ:TESTUNIT0123456789ABCDEFGH';
  const gs1 = '010008765432109521TESTUNIT89';
  const label = code(az, 40, 60, 0, 'DataMatrix');
  const piece = { serialNumber: '', identifiers: [az], partNumbers: [], review: true };
  expect(await groupFlowUnits([label, label, code('B0TEST1234')])).toEqual([{ ...piece, partNumbers: ['B0TEST1234'] }]);
  expect(await groupFlowUnits([code('B0TEST1234'), label, code('087654321095')])).toEqual([piece]);
  expect(await groupFlowUnits([code('B0TEST1234'), label, code(gs1)])).toEqual([
    piece,
    { serialNumber: '', identifiers: ['(01)00087654321095(21)TESTUNIT89'], partNumbers: ['00087654321095'], review: true },
  ]);
  expect(await groupFlowUnits([code('X00TEST123')])).toEqual([]);
});

it('keeps the maker number of a box beside its piece label, and says so when it cannot tell whose it is', async () => {
  const [az, other] = ['AZ:TESTUNIT0123456789ABCDEFGH', 'AZ:TESTUNIT0123456789ABCDEFGJ'];
  const label = code(az, 40, 60, 0, 'DataMatrix');
  expect(await groupFlowUnits([label, code('B0TEST1234'), code(FIRST, 100, 100)])).toEqual([
    { serialNumber: FIRST, identifiers: [az], partNumbers: ['B0TEST1234', '0ABCDE'], review: true },
  ]);
  expect(await groupFlowUnits([label, code('CN4007123456', 100, 100)])).toEqual([
    { serialNumber: 'CN4007123456', identifiers: [az], partNumbers: [], review: true },
  ]);
  for (const more of [code(SECOND, 100, 300), code(other, 40, 300, 0, 'DataMatrix')]) {
    const units = await groupFlowUnits([label, code(FIRST, 100, 100), more]);
    expect(units.map(({ serialNumber }) => serialNumber)).toEqual(units.map(() => ''));
    for (const { question } of units) expect(question).toContain('serial numbers too');
  }
});

it('groups rotated boxes by their own reading direction, not by the order codes were seen', async () => {
  const photo = [
    code(MAKER_B, 450, 300, 180), code(FIRST, 150, 300, 90), code(MAKER_A, 30, 300, 90),
    code(SECOND, 450, 420, 180), code(PART, 110, 300, 90), code(PART, 450, 380, 180),
    code('XX-0ABCDE-74031-41P-0A1B-A04', 150, 303, 90), code(MAKER_A, 29, 300, 90),
  ];
  for (const sightings of [photo, [...photo].reverse()]) {
    expect(await groupFlowUnits(sightings)).toEqual([
      { serialNumber: FIRST, identifiers: [MAKER_A], partNumbers: ['0ABCDE', PART], review: false },
      { serialNumber: SECOND, identifiers: [MAKER_B], partNumbers: ['0ABCDE', PART], review: false },
    ]);
  }
});

it('does not give a maker number to the wrong box when only one of the two matches is visible', async () => {
  const photo = [code(FIRST, 100, 100), code(MAKER_B, 400, 220), code(PART, 400, 140)];
  expect(await groupFlowUnits(photo)).toEqual([
    { serialNumber: FIRST, identifiers: [], partNumbers: ['0ABCDE'], review: true },
    { serialNumber: '', identifiers: [MAKER_B], partNumbers: [], review: true },
  ]);
});

it.each([
  [code(FIRST, 130, 100), code(SECOND, 290, 100), code(MAKER_A, 205, 220)],
  [code(FIRST, 130, 100), code(MAKER_B, 70, 220), code(MAKER_A, 190, 220)],
  [code(FIRST, 130, 100), code(MAKER_A, 130, 220, 90)],
  [code(FIRST, 130, 100), code(MAKER_A, 130, 20)],
  [code(FIRST, 130, 100), code(MAKER_A, 130, 220), code(MAKER_A, 560, 220)],
])('leaves doubtful pairings separate for review', async (...photo) => {
  const units = await groupFlowUnits(photo);
  expect(units).toHaveLength(new Set(photo.map((sighting) => sighting.code)).size);
  expect(units.every((unit) => unit.review && (!unit.serialNumber || !unit.identifiers.length))).toBe(true);
});

it('keeps factory logins, board codes, retail codes and common part numbers out of unit suggestions', async () => {
  const login = code('SECRET1234', 10, 0, 0, 'Code39');
  expect(await groupFlowUnits([code('ILO0001234ABC'), login])).toEqual([]);
  expect(await groupFlowUnits([code('AABBCCDDEEFF', 0, 0, 0, 'Code39Std')])).toEqual([]);
  expect(await groupFlowUnits([login, code('0ABCDE'), code('341X0000000001'), code('036000291452')])).toEqual([]);
  expect(await groupFlowUnits([code(PART), code('0ABCDE'), code('A04'), code('XX'), code('01')])).toEqual([]);
  expect(await groupFlowUnits([code('COMMON-123', 0), code('COMMON-123', 500)])).toEqual([]);
  expect(await groupFlowUnits([code('SN40071234')])).toEqual([
    { serialNumber: 'SN40071234', identifiers: [], partNumbers: [], review: true },
  ]);
});

it('takes the S in front of a serial number off only when a part number on the same label has a mark too', async () => {
  const photo = [code('1PWS-24T', 100, 60), code('SAB1234CD', 100, 100), code('S4AB0X123456', 700, 500)];
  expect(await groupFlowUnits(photo)).toEqual([
    { serialNumber: 'AB1234CD', identifiers: [], partNumbers: ['WS-24T'], review: false },
    { serialNumber: 'S4AB0X123456', identifiers: [], partNumbers: [], review: true, question: expect.stringContaining('The S in front') },
  ]);
});

it('combines complementary reads at different scales in the coordinates of the larger picture', async () => {
  vi.spyOn(pictures, 'openPhoto').mockImplementation(async (_, size = 3000) => ({
    width: size, height: size / 2, data: new Uint8ClampedArray(),
  }));
  vi.spyOn(reader, 'readPicture').mockImplementation(async ({ width }) => {
    const tag = width > 3000 ? code(FIRST, 500, 250) : code(MAKER_A, 500, 375);
    return [{ ...tag, outline: tag.outline.map(([x, y]): Point => [x * width / 1000, y * width / 1000]) }];
  });
  expect(await readFlowPhoto(new Blob())).toEqual([
    { serialNumber: FIRST, identifiers: [MAKER_A], partNumbers: ['0ABCDE'], review: false },
  ]);
});

it('uses the serial and parts inside a single structured code, never a setup code', async () => {
  const hp = '5CG0000ABC,1A2B3UC#ABA,HP EliteBook 640 G9';
  expect(await groupFlowUnits([code(hp, 100, 100, 0, 'DataMatrix'), code('245A4C00AB01-ABCD12', 600, 100, 0, 'QRCode')])).toEqual([
    { serialNumber: '5CG0000ABC', identifiers: [], partNumbers: ['1A2B3UC#ABA'], review: false },
    { serialNumber: '245A4C00AB01', identifiers: [], partNumbers: [], review: false },
  ]);
});

it('reads two boxes facing opposite directions from the same picture through ZXing', async () => {
  const wasm = async (url: string) => (await fetch(url)).arrayBuffer();
  prepareWriter({ overrides: { wasmBinary: await wasm(writerWasm) } });
  await prepareReader({ overrides: { wasmBinary: await wasm(readerWasm) }, fireImmediately: true });
  const place = (text: string, x: number, rotation: number): Placed => ({
    label: { text, format: 'Code128' },
    pose: { x, y: 0, rotation, tilt: 0, tiltAxis: 0, pixelsPerModule: 2.5 },
  });
  const picture = await render({
    width: 1500, height: 960, seed: 7, conditions: CLEAR,
    placed: [place(FIRST, -220, 90), place(MAKER_A, -520, 90), place(SECOND, 220, 270), place(MAKER_B, 520, 270)],
  });
  vi.spyOn(pictures, 'openPhoto').mockResolvedValue(picture);
  vi.spyOn(reader, 'readPicture').mockImplementation(readCodes);
  const units = await readFlowPhoto(new Blob());
  expect(units).toHaveLength(2);
  expect(units).toEqual(expect.arrayContaining([
    { serialNumber: FIRST, identifiers: [MAKER_A], partNumbers: ['0ABCDE'], review: false },
    { serialNumber: SECOND, identifiers: [MAKER_B], partNumbers: ['0ABCDE'], review: false },
  ]));
});
