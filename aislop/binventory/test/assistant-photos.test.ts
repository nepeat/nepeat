import { crc32 } from 'node:zlib';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { expect, it } from 'vitest';
import { barcodeArgs, barcodes, preparePhoto } from '../src/server/assistant-photos.js';
import { canReadPrint } from '../src/server/unifi.js';
import { uniFiLabel } from './unifi-label.js';
import { encodeLabel } from '../src/shared/label.js';
import { HEIC, withMetadata } from './photos.js';

const upload = (bytes: Uint8Array, contentType = 'image/jpeg') => ({
  body: new Blob([new Uint8Array(bytes)]).stream(), size: bytes.length, contentType,
});

it('turns an EXIF-rotated camera photo upright before resizing and drops the EXIF and location', async () => {
  const canvas = createCanvas(2500, 500);
  const pen = canvas.getContext('2d');
  pen.fillStyle = 'red';
  pen.fillRect(0, 0, 1250, 500);
  const jpeg = withMetadata(await canvas.encode('jpeg', 95));
  const camera = Buffer.from(HEIC);
  const tiff = camera.subarray(camera.indexOf('MM\0*'), camera.indexOf('<?xpacket'));
  tiff.writeUInt16BE(6, tiff.indexOf(Buffer.from('0112000300000001', 'hex')) + 8);
  const header = Buffer.from('\xff\xe1\0\0Exif\0\0', 'latin1');
  header.writeUInt16BE(tiff.length + 8, 2);
  const original = Buffer.concat([jpeg.subarray(0, 2), header, tiff, jpeg.subarray(2)]);
  const photo = await preparePhoto(upload(original));
  const result = Buffer.from(await new Response(photo.body).arrayBuffer());
  expect(result.length).toBe(photo.size);
  expect(result.includes('Exif')).toBe(false);
  expect(result.includes('Demo camera')).toBe(false);
  expect(result.includes(Buffer.from('88250004', 'hex'))).toBe(false);
  const image = await loadImage(result);
  expect([image.width, image.height]).toEqual([400, 2000]);
  const sample = createCanvas(2, 10).getContext('2d');
  sample.drawImage(image, 0, 0, 2, 10);
  expect(sample.getImageData(0, 1, 1, 1).data[0]).toBeGreaterThan(240);
  expect(sample.getImageData(0, 8, 1, 1).data[0]).toBeLessThan(10);
});

it('turns a transparent PNG upright on white without enlarging it', async () => {
  const png = await createCanvas(80, 40).encode('png');
  const tiff = Buffer.from('4d4d002a00000008000101120003000000010008000000000000', 'hex');
  const chunk = Buffer.concat([Buffer.from('\0\0\0\0eXIf'), tiff, Buffer.alloc(4)]);
  chunk.writeUInt32BE(tiff.length);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  const photo = await preparePhoto(upload(Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]), 'image/png'));
  const jpeg = Buffer.from(await new Response(photo.body).arrayBuffer());
  expect(jpeg.readUInt16BE()).toBe(0xffd8);
  const image = await loadImage(jpeg);
  expect([image.width, image.height]).toEqual([40, 80]);
  const sample = createCanvas(1, 1).getContext('2d');
  sample.drawImage(image, 0, 0);
  expect([...sample.getImageData(0, 0, 1, 1).data]).toEqual([255, 255, 255, 255]);
});

it('rejects mismatched, oversized and damaged images before drawing', async () => {
  const jpeg = await createCanvas(100, 40).encode('jpeg');
  await expect(preparePhoto({ ...upload(jpeg), size: 16 * 1024 * 1024 })).rejects.toMatchObject({ status: 413 });
  await expect(preparePhoto(upload(jpeg, 'image/png'))).rejects.toMatchObject({ status: 415 });
  await expect(preparePhoto(upload(jpeg.subarray(0, 10)))).rejects.toMatchObject({ status: 415 });
  const frame = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
  expect(frame).toBeGreaterThan(0);
  jpeg.writeUInt16BE(6000, frame + 5);
  jpeg.writeUInt16BE(6000, frame + 7);
  await expect(preparePhoto(upload(jpeg))).rejects.toMatchObject({ status: 413 });
});

it('prepares a photo while another one is still arriving', async () => {
  const jpeg = new Uint8Array(await createCanvas(100, 40).encode('jpeg'));
  const line = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>();
  const slow = preparePhoto({ ...upload(jpeg), body: line.readable });
  const sender = line.writable.getWriter();
  await sender.write(jpeg.slice(0, 200));
  expect((await preparePhoto(upload(jpeg))).size).toBeGreaterThan(0);
  await sender.write(jpeg.slice(200));
  await sender.close();
  expect((await slow).size).toBeGreaterThan(0);
});

it('distinguishes product numbers from stock and piece labels in a scan', async () => {
  const canvas = createCanvas(1200, 300);
  const pen = canvas.getContext('2d');
  pen.fillStyle = 'white';
  pen.fillRect(0, 0, 1200, 300);
  pen.fillStyle = 'black';
  const az = 'AZ:TESTUNIT0123456789ABCDEFGH';
  const link = 'https://www.amazon.com/dp/b0testas01';
  for (const [i, text] of [az, '010008765432109521TESTUNIT89', link, 'X00TEST123'].entries()) {
    const qr = encodeLabel(text);
    qr.data.forEach((row, y) => row.forEach((black, x) => {
      if (black) pen.fillRect(300 * i + 6 * x, 6 * y, 6, 6);
    }));
  }
  const codes = await barcodes(upload(await canvas.encode('jpeg')), { upload: 'photo' });
  expect(codes).toEqual(expect.arrayContaining([
    { format: 'QRCode', code: az, raw: az, identifiers: [az] },
    { format: 'QRCode', code: '(01)00087654321095(21)TESTUNIT89', raw: '010008765432109521TESTUNIT89',
      identifiers: ['(01)00087654321095(21)TESTUNIT89'], partNumbers: ['00087654321095'] },
    { format: 'QRCode', code: 'B0TESTAS01', raw: link, partNumbers: ['B0TESTAS01'] },
    { format: 'QRCode', code: 'X00TEST123', raw: 'X00TEST123', fnsku: true },
  ]));
});

it('reports the UniFi serial without returning the setup code in either barcode field', async () => {
  for (const qr of canReadPrint ? [true, false] : [true]) {
    const codes = await barcodes(upload(await uniFiLabel(qr)), { upload: 'photo' });
    expect(codes).toEqual([{
      format: qr ? 'QRCode' : 'Text', code: '245A4C123456', raw: '245A4C123456', vendor: 'Ubiquiti', serialNumber: '245A4C123456',
      ...(canReadPrint && { model: 'U7-Pro-Wall' }),
    }]);
  }
});

it('reports a label of the app once, also with several codes on it', async () => {
  const canvas = createCanvas(900, 300);
  const pen = canvas.getContext('2d');
  pen.fillStyle = 'white';
  pen.fillRect(0, 0, 900, 300);
  pen.fillStyle = 'black';
  for (const [i, text] of ['HTTPS://GEAR.EXAMPLE.ORG/BIN-K7F3QX', 'BIN-K7F3QX', 'ITM-V3MH7D'].entries()) {
    encodeLabel(text).data.forEach((row, y) => row.forEach((black, x) => {
      if (black) pen.fillRect(300 * i + 6 * x, 6 * y, 6, 6);
    }));
  }
  const codes = await barcodes(upload(await canvas.encode('jpeg')), { upload: 'photo' });
  expect(codes.map(({ raw }) => raw.slice(-10)).sort()).toEqual(['BIN-K7F3QX', 'ITM-V3MH7D']);
});

it('reads only the requested crop and reports a label once across rotations', async () => {
  const canvas = createCanvas(600, 300);
  const pen = canvas.getContext('2d');
  pen.fillStyle = 'white';
  pen.fillRect(0, 0, 600, 300);
  pen.fillStyle = 'black';
  for (const [i, text] of ['green pencils', 'paper clips'].entries()) {
    const qr = encodeLabel(text);
    qr.data.forEach((row, y) => row.forEach((black, x) => {
      if (black) pen.fillRect(300 * i + 6 * x, 6 * y, 6, 6);
    }));
  }
  const file = await preparePhoto(upload(await canvas.encode('jpeg')));
  const crop = { x: 300, y: 0, width: 300, height: 300 };
  const args = barcodeArgs.parse({ upload: 'photo', crop, angles: [0, -12, 90] });
  expect(await barcodes(file, args)).toEqual([{ format: 'QRCode', code: 'paper clips', raw: 'paper clips' }]);
  await expect(barcodes(upload(await canvas.encode('jpeg')), { ...args, crop: { ...crop, x: 301 } })).rejects.toMatchObject({ status: 400 });
  expect(barcodeArgs.safeParse({ ...args, angles: [0, 1, 2, 3, 4] }).success).toBe(false);
  expect(barcodeArgs.safeParse({ ...args, crop: { ...crop, x: -1 } }).success).toBe(false);
});
