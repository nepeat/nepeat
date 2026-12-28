import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { prepareZXingModule as prepareReader } from 'zxing-wasm/reader';
import { prepareZXingModule as prepareWriter, writeBarcode } from 'zxing-wasm/writer';
import { encode } from 'uqr';
import { beforeAll, describe, expect, it } from 'vitest';
import { corrupt, hostile } from '../bench/hostile.js';
import { CLEAR, outlineOf, render, type Label, type Placed, type Pose } from '../bench/scene.js';
import { createChooser, nearestCentre } from '../src/client/scanning/aim.js';
import { cleanCode, cleanPictureCode, cleanScannerCode } from '../src/client/scanning/codes.js';
import { readCodes } from '../src/client/scanning/read.js';
import { combine, type FrameHistory } from '../src/client/scanning/stack.js';
import type { Point, Sighting } from '../src/client/scanning/types.js';

const WIDTH = 1080;
const HEIGHT = 810;

beforeAll(async () => {
  const wasm = (path: string) => new Uint8Array(readFileSync(createRequire(import.meta.url).resolve(path))).buffer;
  prepareWriter({ overrides: { wasmBinary: wasm('zxing-wasm/writer/zxing_writer.wasm') } });
  await prepareReader({
    overrides: { wasmBinary: wasm('zxing-wasm/reader/zxing_reader.wasm') },
    fireImmediately: true,
  });
});

const place = (label: Label, pose: Partial<Pose> = {}): Placed => ({
  label,
  pose: { x: 0, y: 0, rotation: 0, tilt: 0, tiltAxis: 0, pixelsPerModule: 3, ...pose },
});
const draw = (placed: Placed[], [width, height] = [WIDTH, HEIGHT]) =>
  render({ width, height, seed: 7, placed, conditions: CLEAR });

const square = (code: string, x: number, y: number, size = 100, format = 'QRCode'): Sighting => ({
  raw: code,
  code,
  format,
  outline: [
    [x - size / 2, y - size / 2],
    [x + size / 2, y - size / 2],
    [x + size / 2, y + size / 2],
    [x - size / 2, y + size / 2],
  ],
});

describe('reading a picture', () => {
  it('reads a light grey Hue pairing label without changing the QR text', async () => {
    const text = 'HUE:Z:83FED3407A939723A5C639B26916D505C3B5 M:000D6F0000000001 D:001 A:A101';
    const placed = [place({ format: 'QRCode', text }, { pixelsPerModule: 5 })];
    const picture = await render({ width: 640, height: 480, seed: 1, placed, conditions: { ...CLEAR, white: 230, black: 210 } });
    expect((await readCodes(picture, true)).map(({ raw }) => raw)).toContain(text);
  });

  const LABELS: [Label, string][] = [
    [{ format: 'QRCode', text: 'https://bins.example.com/BIN-012' }, 'https://bins.example.com/BIN-012'],
    [{ format: 'DataMatrix', text: 'SN40071234' }, 'SN40071234'],
    [{ format: 'Aztec', text: 'BIN-012' }, 'BIN-012'],
    [{ format: 'Code128', text: 'ASSET-00417' }, 'ASSET-00417'],
    [{ format: 'Code39', text: 'AT00417' }, 'AT00417'],
    [{ format: 'UPCA', text: '036000291452' }, '036000291452'],
    [{ format: 'UPCE', text: '04252614' }, '042100005264'],
    [{ format: 'EAN13', text: '4006381333931' }, '4006381333931'],
    [{ format: 'EAN8', text: '40170725' }, '40170725'],
  ];

  it.each(LABELS)('reads $format facing the camera, turned and tilted', async (label, code) => {
    const poses: Partial<Pose>[] = [
      {},
      { rotation: 37 },
      { rotation: 135 },
      { rotation: 180 },
      { tilt: 40, tiltAxis: 90 },
      { tilt: 40 },
    ];
    const pixelsPerModule = ['QRCode', 'DataMatrix', 'Aztec'].includes(label.format) ? 5 : 3;
    for (const pose of poses) {
      const found = await readCodes(await draw([place(label, { pixelsPerModule, ...pose })], [640, 480]));
      expect(found.map((each) => each.code)).toEqual([code]);
    }
  });

  it('reads the light Data Matrix on the front of a server, with its separators', async () => {
    const message = '[)>\u001e06\u001d31P1234AC1\u001dSJ0AB12C\u001d3V0889488';
    const picture = await render({
      width: 640,
      height: 480,
      seed: 7,
      placed: [place({ format: 'DataMatrix', text: message }, { pixelsPerModule: 5 })],
      conditions: { ...CLEAR, white: CLEAR.black, black: CLEAR.white },
    });
    expect((await readCodes(picture, true)).map(({ code }) => code)).toEqual([message]);
  });

  it('says where each code is', async () => {
    const placed = [
      place({ format: 'Code128', text: 'ASSET-00417' }, { x: 60, y: -40, rotation: 40 }),
      place({ format: 'QRCode', text: 'BIN-012' }, { x: -330, y: 250, rotation: 20, pixelsPerModule: 5 }),
    ];
    const found = await readCodes(await draw(placed));
    for (const each of placed) {
      const middle = (points: readonly Point[]) =>
        [0, 1].map((axis) => points.reduce((sum, point) => sum + point[axis as 0 | 1], 0) / 4);
      const [x, y] = middle(found.find(({ code }) => code === each.label.text)!.outline) as [number, number];
      const [wantX, wantY] = middle(await outlineOf(each, WIDTH, HEIGHT)) as [number, number];
      expect(Math.hypot(x - wantX, y - wantY)).toBeLessThan(25);
    }
  });

  it('finds nothing in a picture without a code', async () => {
    expect(await readCodes(await draw([]), true)).toEqual([]);
  });

  it.each([
    ['QRCode', 'etched + bent', 10],
    ['Aztec', 'bent', 11],
    ['DataMatrix', 'dark', 12],
    ['Aztec', 'defocus', 14],
  ] as const)('reads a difficult %s (%s) only on the thorough pass', async (format, condition, seed) => {
    const { picture, expected } = await hostile(format, condition, seed);
    expect(await readCodes(picture)).toEqual([]);
    const found = await readCodes(picture, true);
    expect(found.map((each) => [each.format, each.code])).toEqual([[format, expected]]);
    const corner = found[0]!.outline[0]!;
    expect(corner[0]).toBeGreaterThan(200);
    expect(corner[1]).toBeGreaterThan(150);
  });

  it.each([false, true])('reads a QR whose middle is under a logo (thorough: %s)', async (thorough) => {
    const text = 'https://support.example.com/product/A19283740/setup';
    const { data: cells, size } = encode(text, { ecc: 'M', border: 4 });
    const [width, height, dot] = [640, 480, 5];
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const column = Math.floor((x - width / 2) / dot + size / 2);
      const row = Math.floor((y - height / 2) / dot + size / 2);
      const isLogo = Math.max(Math.abs(x - width / 2), Math.abs(y - height / 2)) < 0.125 * (size - 8) * dot;
      if (!isLogo && cells[row]?.[column]) data.fill(35, (y * width + x) * 4, (y * width + x) * 4 + 3);
    }
    expect((await readCodes({ data, width, height }, thorough)).map(({ code }) => code)).toEqual([text]);
  });

  it('reports the attempt but not a code when a wrinkled grid cannot be read', async () => {
    const { picture } = await hostile('QRCode', 'wrinkled', 10);
    let trying = false;
    expect(await readCodes(picture, true, () => { trying = true; })).toEqual([]);
    expect(trying).toBe(true);
  });

  it('rejects an apparently valid but incorrect Aztec with 14% correction margin left', async () => {
    const { symbol } = await writeBarcode('CASE-19000', { format: 'Aztec', addQuietZones: false, scale: 1 });
    const picture = corrupt(symbol, 19447, true);
    expect(await readCodes(picture)).toEqual([]);
    expect(await readCodes(picture, true)).toEqual([]);
  });

  it.each(['QRCode', 'Aztec', 'DataMatrix'] as const)('aligns a moving highlight over %s only within one camera session', async (format) => {
    const history: FrameHistory = [];
    const clip = await Promise.all([1, 2, 3].map((frame) => hostile(format, 'glare', format === 'Aztec' ? 12 : 11, frame)));
    for (const [i, { picture, expected }] of clip.entries()) {
      expect(await readCodes(picture, true)).toEqual([]);
      const results = await readCodes(picture, true, undefined, history);
      expect(results.map((r) => r.code)).toEqual(i === 2 ? [expected] : []);
      if (results.length) {
        const [x, y] = results[0]!.outline[0]!;
        expect(x).toBeGreaterThan(200);
        expect(y).toBeGreaterThan(150);
      }
    }
    expect(history).toEqual([]);
  });

  it('does not combine different labels, and forgets the previous one on a blank frame', async () => {
    const history: FrameHistory = [];
    for (const frame of [1, 2, 3]) {
      const { picture } = await hostile('QRCode', 'glare', frame, frame);
      expect(combine(picture, [320, 240], history)).toBeUndefined();
    }
    expect(history.length).toBe(2);
    await readCodes({ width: 320, height: 240, data: new Uint8ClampedArray(320 * 240 * 4) }, true, undefined, history);
    expect(history).toEqual([]);
  });

  it.each([
    [-90, 20, 25],
    [0, -25, 25],
    [35, 25, 32],
    [135, -30, 40],
  ])('reads a QR on a pole at %i° from %i° on a %i mm cylinder', async (rotation, tilt, diameter) => {
    const text = 'HTTPS://GEAR.EXAMPLE.ORG/LOC-Q6R4PJ';
    const label = place({ format: 'QRCode', text }, { x: 54, y: -30, rotation, tilt, tiltAxis: 90, pixelsPerModule: 5 });
    const picture = await draw([{ ...label, cylinder: { diameterMm: diameter, turn: 0 } }], [640, 480]);
    const found = await readCodes(picture);
    expect(found.map(({ code }) => code)).toEqual([text]);
    const middle = (axis: 0 | 1) => found[0]!.outline.reduce((sum, point) => sum + point[axis] / 4, 0);
    expect(Math.hypot(middle(0) - 374, middle(1) - 210)).toBeLessThan(18);
  });

  it('reads the full Code 128 along a pole but not a clipped end', async () => {
    const text = 'LOC-Q6R4PJ';
    const label = place({ format: 'Code128', text }, { rotation: -90, tilt: 20, tiltAxis: 90, pixelsPerModule: 4 });
    const picture = await draw([{ ...label, cylinder: { diameterMm: 25, turn: 0 } }], [480, 720]);
    expect((await readCodes(picture)).map(({ code }) => code)).toContain(text);
    const height = 300;
    const data = picture.data.slice(0, height * picture.width * 4);
    expect(await readCodes({ ...picture, data, height })).toEqual([]);
  });
});

describe('the centre rule', () => {
  it('picks the middle one of five codes, even when it is a turned linear code', async () => {
    const corners = [
      [-330, -270],
      [330, -270],
      [-330, 270],
      [330, 270],
    ] as const;
    const others = corners.map(([x, y], at) =>
      place({ format: 'QRCode', text: `BIN-00${at + 1}` }, { x, y, pixelsPerModule: 4 }),
    );
    const found = await readCodes(
      await draw([...others, place({ format: 'Code128', text: 'ASSET-9' }, { rotation: 42, x: 30, y: 20 })]),
    );
    expect(found).toHaveLength(5);
    expect(nearestCentre(found, WIDTH, HEIGHT)?.code).toBe('ASSET-9');
  });

  it('measures to the edge of a code, so a long code under the centre beats a small one beside it', () => {
    const long: Sighting = {
      raw: '',
      code: 'long',
      format: 'Code128',
      outline: [
        [80, 380],
        [600, 380],
        [600, 430],
        [80, 430],
      ],
    };
    expect(nearestCentre([square('small', 540, 520), long], WIDTH, HEIGHT)?.code).toBe('long');
    expect(nearestCentre([], WIDTH, HEIGHT)).toBeUndefined();
  });

  it('takes a code under the centre at once, and only once while it stays in view', () => {
    const choose = createChooser();
    const middle = square('BIN-001', 540, 405);
    expect(choose([middle], WIDTH, HEIGHT, 0)).toEqual({ picked: middle, isNew: true });
    expect(choose([middle], WIDTH, HEIGHT, 50).isNew).toBe(false);
    expect(choose([], WIDTH, HEIGHT, 1000).picked).toBeUndefined();
    expect(choose([middle], WIDTH, HEIGHT, 1900).isNew).toBe(false);
    expect(choose([middle], WIDTH, HEIGHT, 4000).isNew).toBe(true);
  });

  it('waits before it takes a code beside the centre, and prefers one that turns up in the centre', () => {
    const choose = createChooser();
    const beside = square('BIN-002', 800, 405);
    expect(choose([beside], WIDTH, HEIGHT, 0).isNew).toBe(false);
    expect(choose([beside], WIDTH, HEIGHT, 200).isNew).toBe(false);
    expect(choose([beside, square('BIN-001', 540, 405)], WIDTH, HEIGHT, 250)).toMatchObject({
      picked: { code: 'BIN-001' },
      isNew: true,
    });

    const alone = createChooser();
    alone([beside], WIDTH, HEIGHT, 0);
    alone([beside], WIDTH, HEIGHT, 200);
    expect(alone([beside], WIDTH, HEIGHT, 350)).toMatchObject({ picked: { code: 'BIN-002' }, isNew: true });
  });

  it('believes a linear code only after two frames agree', () => {
    const choose = createChooser();
    expect(choose([square('4006381333931', 540, 405, 100, 'EAN13')], WIDTH, HEIGHT, 0).isNew).toBe(false);
    expect(choose([square('4006381333948', 540, 405, 100, 'EAN13')], WIDTH, HEIGHT, 50).isNew).toBe(false);
    expect(choose([square('4006381333948', 540, 405, 100, 'EAN13')], WIDTH, HEIGHT, 100).isNew).toBe(true);
  });

  it('treats the barcode and the QR on a pole as one sighting whichever is read first', () => {
    const qr = square('HTTPS://GEAR.EXAMPLE.ORG/LOC-Q6R4PJ', 540, 405);
    const bars = square('LOC-Q6R4PJ', 540, 405, 100, 'Code128');
    for (const [first, second] of [[qr, bars], [bars, qr]] as const) {
      const choose = createChooser();
      const take = (s: Sighting, at: number) => choose([s], WIDTH, HEIGHT, at).isNew;
      expect([take(first, 0), take(first, 100)].filter(Boolean)).toHaveLength(1);
      expect([take(second, 250), take(second, 400), take(second, 2150)]).toEqual([false, false, false]);
      expect([take(second, 4500), take(second, 4600)].filter(Boolean)).toHaveLength(1);
    }
  });
});

describe('a label with several codes', () => {
  it('is one sighting while the nearest code changes, and once more after it was away', () => {
    const address = square('HTTPS://GEAR.EXAMPLE.ORG/BIN-K7F3QX', 300, 405);
    const corner = square('BIN-K7F3QX', 800, 405, 100, 'DataMatrix');
    const choose = createChooser();
    const near = (a: Sighting, b: Sighting) => [a, { ...b, outline: b.outline.map(([x, y]): [number, number] => [x + 400, y]) }];
    const news = [0, 100, 200, 300, 400, 1000, 2500].map((at, i) =>
      choose(i % 2 ? near(corner, address) : [address], WIDTH, HEIGHT, at).isNew);
    expect(news).toEqual([false, false, false, true, false, false, false]);
    expect(choose([corner], WIDTH, HEIGHT, 5000).isNew).toBe(false);
    expect(choose([address], WIDTH, HEIGHT, 5300).isNew).toBe(true);
  });

  it('does not hide the label beside it', () => {
    const choose = createChooser();
    const label = [square('HTTPS://GEAR.EXAMPLE.ORG/BIN-K7F3QX', 540, 405), square('BIN-K7F3QX', 540, 600, 60, 'DataMatrix')];
    const neighbour = square('HTTPS://GEAR.EXAMPLE.ORG/BIN-M4H8WE', 900, 405);
    expect(choose([...label, neighbour], WIDTH, HEIGHT, 0).isNew).toBe(true);
    expect(choose([neighbour], WIDTH, HEIGHT, 600).isNew).toBe(false);
    expect(choose([neighbour], WIDTH, HEIGHT, 1000)).toEqual({ picked: neighbour, isNew: true });
  });
});

describe('one form for each code', () => {
  it('gives a product the same number from the camera, a scanner and typing', () => {
    const forms = [
      cleanPictureCode('0036000291452', 'EAN13'),
      cleanScannerCode('036000291452'),
      cleanScannerCode('0036000291452'),
      cleanScannerCode(']E00036000291452'),
      cleanCode(' 036000291452 '),
      cleanCode('0036000291452'),
    ];
    expect(new Set(forms)).toEqual(new Set(['036000291452']));
    expect(cleanCode('4006381333931')).toBe('4006381333931');
  });

  it.each([
    ['04252614', '042100005264'],
    ['01234531', '012300000451'],
    ['01234543', '012340000053'],
    ['01234565', '012345000065'],
  ])('writes UPC-E %s in full when the scanner says what it is', (short, full) => {
    expect(cleanScannerCode(`]E0${short}`)).toBe(full);
    expect(cleanPictureCode(`0${full}`, 'UPCE')).toBe(full);
  });

  it('leaves numbers alone that may be a serial number', () => {
    expect(cleanCode('01234565')).toBe('01234565');
    expect(cleanCode('0036000291453')).toBe('0036000291453');
    expect(cleanScannerCode(']C10036000291452')).toBe('0036000291452');
    expect(cleanPictureCode('0036000291452', 'Code128')).toBe('0036000291452');
    expect(cleanScannerCode(']E440170725')).toBe('40170725');
  });

  it('removes the AIM code and control characters', () => {
    expect(cleanScannerCode(']Q3https://bins.example.com/BIN-012')).toBe('https://bins.example.com/BIN-012');
    expect(cleanScannerCode(']C1BIN-012')).toBe('BIN-012');
    expect(cleanPictureCode('SN1234\u001d1P99\r', 'DataMatrix')).toBe('SN12341P99');
  });
});
