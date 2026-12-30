import { expect, test } from 'vitest';
import { borrowed } from '../src/imager/borrow.js';
import { captureBox, PATTERNS, SHAPES, TYPES, type Shape } from '../src/imager/box.js';
import { Camera } from '../src/imager/camera.js';
import { startCapture, stopCapture } from '../src/imager/capture.js';
import { parseSignature, signaturePicture } from '../src/imager/signature.js';
import { readTiff } from '../src/imager/tiff.js';
import { Emitter } from '../src/protocol/emitter.js';
import { Refused, type Attribute, type Scanner, type ScannerEvents } from '../src/protocol/types.js';

function fake(values: Record<number, number> = {}, refuse = false) {
  const events = new Emitter<ScannerEvents>();
  const calls: string[] = [];
  const attributes = new Map<number, Attribute>(Object.entries(values).map(([id, value]) => [Number(id), { id: Number(id), type: 'W', value }]));
  const log = async (call: string) => void calls.push(call);
  const scanner: Scanner = {
    beepWays: [], beepWay: 'action', beep: async () => {}, name: 'fake', protocol: 'snapi', simulated: true, can: { manage: true, control: true, pictures: true },
    on: (event, listener) => events.on(event, listener),
    listAttributes: async () => [...attributes.keys()],
    getAttributes: async ids => new Map(ids.flatMap(id => attributes.has(id) ? [[id, attributes.get(id)!]] : [])),
    setAttribute: async (attribute, store) => {
      attributes.set(attribute.id, attribute);
      await log(`set ${attribute.id}=${String(attribute.value)}${store ? ' stored' : ''}`);
    },
    action: async () => {},
    aim: on => log(`aim ${Number(on)}`),
    trigger: on => log(`trigger ${Number(on)}`),
    enable: async () => {},
    mode: async mode => {
      if (refuse && mode !== 'barcode') throw new Refused(3, 3);
      await log(`mode ${mode}`);
    },
    attachPictures: () => {},
    close: async () => {},
  };
  const value = (id: number) => attributes.get(id)?.value;
  return { scanner, events, calls, value };
}

const signature = (format: number, file: number[], size = file.length) => Uint8Array.from([format, 8, 0, 0, size >> 8, size & 0xff, ...file]);

test('a signature scan gives the file behind its header', () => {
  expect(parseSignature(signature(1, [0xff, 0xd8, 9]))).toEqual({ format: 'jpeg', type: 8, data: Uint8Array.from([0xff, 0xd8, 9]) });
  const long = new Array<number>(300).fill(7);
  expect(parseSignature(signature(4, long)).data).toHaveLength(300);
  expect(signaturePicture({ at: 1, codeType: 105, codeName: 'Signature', data: signature(3, [66, 77]), text: '' })).toMatchObject({ mode: 'image', format: 'bmp' });
  expect(signaturePicture({ at: 1, codeType: 28, codeName: 'QR Code', data: new Uint8Array(), text: '' })).toBeUndefined();
});

test('a broken signature scan is an error', () => {
  expect(() => parseSignature(Uint8Array.from([1, 8, 0]))).toThrow('Broken');
  expect(() => parseSignature(signature(2, [1]))).toThrow('format 2');
  expect(() => parseSignature(signature(1, [1, 2], 3))).toThrow('cut off');
});

test('every box has both patterns in the same order around a frame of its proportion', () => {
  for (const type of TYPES) {
    for (const shape of Object.keys(SHAPES) as Shape[]) {
      const box = captureBox(type, shape);
      const { width, height, pixels } = SHAPES[shape];
      expect(width / height).toBe(pixels[0] / pixels[1]);
      const bars = box.black.filter(area => area.height === height && area.y === 4).slice(0, 8);
      const widths = (from: number) => bars.slice(from, from + 4).flatMap((bar, index) => {
        const next = bars[from + index + 1];
        return index < 3 ? [bar.width, next!.x - bar.x - bar.width] : [bar.width];
      });
      expect(widths(0)).toEqual(PATTERNS[type]);
      expect(widths(4)).toEqual(PATTERNS[type]);
      expect(PATTERNS[type].reduce((sum: number, one) => sum + one, 0)).toBe(9);
      expect(bars[0]!.x).toBe(7);
      expect(bars[7]!.x + bars[7]!.width).toBe(box.width - 7);
      expect(box.width).toBe(width + 2 * (7 + 9 + 1));
    }
  }
});

/** One strip of grey pixels, little-endian or big-endian. */
function tiff(little: boolean, width: number, height: number, bits: number, photometric: number, strip: number[], compression = 1) {
  const tags = [[256, width], [257, height], [258, bits], [259, compression], [262, photometric], [273, 0], [279, strip.length]];
  const start = 8 + 2 + tags.length * 12 + 4;
  tags[5]![1] = start;
  const data = new Uint8Array(start + strip.length);
  const view = new DataView(data.buffer);
  data.set(little ? [0x49, 0x49] : [0x4d, 0x4d]);
  view.setUint16(2, 42, little);
  view.setUint32(4, 8, little);
  view.setUint16(8, tags.length, little);
  tags.forEach(([tag, value], index) => {
    const at = 10 + index * 12;
    view.setUint16(at, tag!, little);
    view.setUint16(at + 2, 4, little);
    view.setUint32(at + 4, 1, little);
    view.setUint32(at + 8, value!, little);
  });
  data.set(strip, start);
  return data;
}

test('grey TIFF of 1, 4 and 8 bits is read', () => {
  expect([...readTiff(tiff(true, 2, 2, 8, 1, [0, 128, 255, 7])).pixels]).toEqual([0, 128, 255, 7]);
  expect([...readTiff(tiff(false, 3, 2, 4, 1, [0x0f, 0x50, 0xf0, 0x00])).pixels]).toEqual([0, 255, 85, 255, 0, 0]);
  expect([...readTiff(tiff(true, 3, 1, 1, 0, [0b10100000])).pixels]).toEqual([0, 255, 0]);
});

test('other TIFF files are refused', () => {
  expect(() => readTiff(tiff(true, 2, 1, 8, 1, [0, 0], 5))).toThrow('Compressed');
  expect(() => readTiff(tiff(true, 2, 2, 8, 1, [0, 0]))).toThrow('cut off');
  expect(() => readTiff(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow('Not a TIFF');
});

const back = ['trigger 0', 'aim 0', 'mode barcode'];

test('a picture is taken and the scanner put back', async () => {
  const { scanner, events, calls } = fake();
  const taken = new Camera(scanner).take();
  await new Promise(resolve => setTimeout(resolve));
  events.emit('picture', { at: 1, mode: 'image', format: 'jpeg', header: new Uint8Array(), data: new Uint8Array(1) });
  await taken;
  expect(calls).toEqual(['mode image', 'trigger 1', ...back]);
});

test('no picture, a refusal and leaving all end in barcode mode', async () => {
  const late = fake();
  await expect(new Camera(late.scanner, 5).take()).rejects.toThrow('No picture');
  expect(late.calls.slice(-3)).toEqual(back);

  const refusing = fake({}, true);
  await expect(new Camera(refusing.scanner).mode('image')).rejects.toThrow(Refused);
  expect(refusing.calls).toEqual(back);

  const left = fake();
  const camera = new Camera(left.scanner);
  const taken = camera.take();
  await new Promise(resolve => setTimeout(resolve));
  await camera.release();
  await taken;
  expect(left.calls.slice(-3)).toEqual(back);
});

test('an unused camera sends nothing when left', async () => {
  const { scanner, calls } = fake({ 298: 1 });
  await new Camera(scanner).release();
  expect(calls).toEqual([]);
});

test('light and view finder settings are put back', async () => {
  const { scanner, value } = fake({ 298: 1, 324: 0 });
  const camera = new Camera(scanner);
  await camera.light(false);
  await camera.mode('video');
  expect([value(298), value(324)]).toEqual([0, 1]);
  await camera.release();
  expect([value(298), value(324)]).toEqual([1, 0]);
});

test('signature capture is on for a while and the old values come back', async () => {
  const before = { 93: 0, 313: 1, 314: 2, 366: 400, 367: 100, 421: 65 };
  const { scanner, calls, value } = fake(before);
  await startCapture(scanner, { shape: '4:3', format: 1, bits: 2, quality: 90 });
  await startCapture(scanner, { shape: '1:1', format: 4, bits: 0, quality: 90 });
  expect([93, 313, 314, 366, 367, 421].map(value)).toEqual([1, 4, 0, 480, 480, 90]);
  expect(calls.every(call => !call.endsWith('stored'))).toBe(true);
  await stopCapture(scanner);
  expect([93, 313, 314, 366, 367, 421].map(value)).toEqual(Object.values(before));
});

test('a model without signature capture is left as it was', async () => {
  const { scanner, value } = fake({ 366: 400 });
  await expect(startCapture(scanner, { shape: '4:1', format: 1, bits: 2, quality: 65 })).rejects.toThrow('no signature capture');
  expect(value(366)).toBe(400);
  await borrowed(scanner).restore([366]);
});
