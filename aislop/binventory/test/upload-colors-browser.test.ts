import { crc32 } from 'node:zlib';
import type { Page } from 'playwright-core';
import { expect, inject, it } from 'vitest';
import { openChromium, serveBrowserApp } from './browser-app.js';
import { startApp } from './helpers.js';
import { HEIC, JPEG } from './photos.js';

const camera = Buffer.from(HEIC);
const tiff = camera.subarray(camera.indexOf('MM\0*'), camera.indexOf('<?xpacket'));
const orientationTag = Buffer.from('0112000300000001', 'hex');

function annotate(source: Buffer, type: string, orientation: number) {
  const exif = Buffer.from(tiff);
  exif.writeUInt16BE(orientation, exif.indexOf(orientationTag) + 8);
  if (type === 'image/jpeg') {
    const header = Buffer.from('\xff\xe1\0\0Exif\0\0', 'latin1');
    header.writeUInt16BE(exif.length + 8, 2);
    return Buffer.concat([source.subarray(0, 2), header, exif, source.subarray(2)]);
  }
  if (type === 'image/png') {
    const chunk = Buffer.concat([Buffer.from('\0\0\0\0eXIf'), exif, Buffer.alloc(4)]);
    chunk.writeUInt32BE(exif.length);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
    return Buffer.concat([source.subarray(0, 33), chunk, source.subarray(33)]);
  }
  const webp = Buffer.concat([source, Buffer.from('EXIF\0\0\0\0'), exif]);
  webp.writeUInt32LE(webp.length - 8, 4);
  webp.writeUInt32LE(exif.length, source.length + 4);
  webp[20] = webp[20]! | 8;
  return webp;
}

const squares = async (page: Page, type: string) => Buffer.from(await page.evaluate<string>(`(() => {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 32;
  const pen = canvas.getContext('2d', { colorSpace: 'display-p3' });
  ['.8 .2 .4', '.3 .6 .2', '.2 .3 .7', '.8 .7 .3'].forEach((color, i) => {
    pen.fillStyle = 'color(display-p3 ' + color + ')';
    pen.fillRect((i % 2) * 32, Math.floor(i / 2) * 16, 32, 16);
  });
  return canvas.toDataURL('${type}').split(',')[1];
})()`), 'base64');

const corners = (page: Page, type: string, bytes: Buffer) => page.evaluate<string[]>(`(async () => {
  const image = new Image();
  image.src = 'data:${type};base64,${bytes.toString('base64')}';
  await image.decode();
  const pen = document.createElement('canvas').getContext('2d');
  pen.drawImage(image, 0, 0);
  return [0,1,2,3].map(i => pen.getImageData((i % 2 + 0.5) * image.width / 2, (Math.floor(i / 2) + 0.5) * image.height / 2, 1, 1).data.join(','));
})()`);

it.each(['image/jpeg', 'image/png', 'image/webp'])('keeps all eight orientations and Display P3 colors for %s', async (type) => {
  const app = await startApp();
  const page = await (await openChromium()).newPage();
  try {
    const { code } = await app.add({ name: 'Color chart' });
    const source = await squares(page, type);
    const original = await corners(page, type, source);
    expect(new Set(original).size).toBe(4);
    const orders = ['0123', '1032', '3210', '2301', '0213', '2031', '3120', '1302'];
    for (const [index, order] of orders.entries()) {
      const body = annotate(source, type, index + 1);
      const response = await app.upload(code, type, body);
      expect(response.status).toBe(201);
      const { id } = (await response.json()) as { id: string };
      const bytes = Buffer.from(await (await app.request(`/files/${id}`)).arrayBuffer());
      expect(bytes.includes('Demo camera')).toBe(false);
      expect(bytes.includes('2027:04:10')).toBe(false);
      expect(bytes.includes(Buffer.from('88250004', 'hex'))).toBe(false);
      const actual = await corners(page, type, bytes);
      if (type === 'image/webp') {
        expect(actual).toEqual(await corners(page, type, body));
        if (index) expect(bytes.readUInt16BE(bytes.indexOf(orientationTag) + 8)).toBe(index + 1);
      } else {
        expect(actual).toEqual([...order].map((i) => original[Number(i)]));
      }
    }
  } finally {
    await page.close();
    await app.close();
  }
});

async function openThing() {
  const app = await serveBrowserApp(inject('site'));
  const { code } = await app.running.add({ name: 'Color chart' });
  const page = await (await openChromium()).newPage({ baseURL: app.address, viewport: { width: 382, height: 580 } });
  return {
    page,
    detail: () => app.running.detail(code),
    code,
    close: async () => {
      await page.close();
      await app.close();
    },
  };
}

it('puts a see-through picture on white instead of black when it has to be redrawn', async () => {
  const { page, detail, code, close } = await openThing();
  try {
    await page.goto(`/${code}`);
    const source = await page.evaluate<string>(`(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 2400;
      canvas.height = 1200;
      const pen = canvas.getContext('2d');
      pen.fillStyle = '#123456';
      pen.fillRect(0, 0, 1200, 600);
      return canvas.toDataURL('image/png').split(',')[1];
    })()`);
    await page.getByLabel('Add a photo', { exact: true })
      .setInputFiles({ name: 'drawing.png', mimeType: 'image/png', buffer: Buffer.from(source, 'base64') });
    await page.locator('.files img').waitFor();
    const [file] = (await detail()).files;
    expect(file!.contentType).toBe('image/jpeg');
    const colors = await page.evaluate<string[]>(`(async () => {
      const image = await createImageBitmap(await (await fetch('/files/${file!.id}')).blob());
      const pen = new OffscreenCanvas(4, 2).getContext('2d');
      pen.drawImage(image, 0, 0, 4, 2);
      return [[0, 0], [3, 0], [0, 1], [3, 1]].map(([x, y]) => [...pen.getImageData(x, y, 1, 1).data].map((value) => Math.round(value / 16)).join());
    })()`);
    expect(colors).toEqual(['1,3,5,16', '16,16,16,16', '16,16,16,16', '16,16,16,16']);
  } finally {
    await close();
  }
});

it('says so when the browser opens a picture and nothing of it can be drawn', async () => {
  const { page, detail, code, close } = await openThing();
  try {
    await page.addInitScript(`window.createImageBitmap = async () => {
      const empty = new OffscreenCanvas(40, 30);
      empty.getContext('2d');
      return empty.transferToImageBitmap();
    }`);
    await page.goto(`/${code}`);
    await page.getByLabel('Add a photo', { exact: true })
      .setInputFiles({ name: 'cut-off.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(JPEG) });
    await page.getByRole('alert').getByText('cut-off.jpg is empty or incomplete. Choose it again.').waitFor();
    expect((await detail()).files).toEqual([]);
  } finally {
    await close();
  }
});
