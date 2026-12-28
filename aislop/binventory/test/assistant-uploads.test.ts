import { randomBytes, randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { createCanvas } from '@napi-rs/canvas';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { save, startAssistant, type Assistant } from './assistant.js';
import type { TestApp } from './helpers.js';

let app: TestApp;
let assistant: Assistant;
let close: () => Promise<void>;
let photo: Uint8Array<ArrayBuffer>;
beforeEach(async () => {
  ({ app, assistant, close } = await startAssistant());
  const pen = createCanvas(300, 300).getContext('2d');
  const pixels = pen.createImageData(300, 300);
  pixels.data.set(randomBytes(pixels.data.length));
  pen.putImageData(pixels, 0, 0);
  photo = new Uint8Array(await pen.canvas.encode('png'));
  expect(photo.length).toBeGreaterThan(100_000);
});
afterEach(() => close());

interface Offer {
  put: string;
  headers: { Authorization: string };
  upload: string;
}
const offer = () => assistant<Offer>('upload', { key: randomUUID() });

it('keeps the secret of an upload out of its address', async () => {
  const { put, headers, upload } = await offer();
  const secret = headers.Authorization.slice('Bearer '.length);
  expect(secret).toMatch(/^[\w-]{43}$/);
  expect(put.endsWith('/mcp/photo')).toBe(true);
  const send = (address: string, more = {}) => fetch(address, { method: 'PUT', headers: { 'content-type': 'image/png', ...more }, body: photo });
  expect((await send(put)).status).toBe(404);
  expect((await send(`${put}?ticket=${secret}`)).status).toBe(404);
  expect((await send(put, headers)).status).toBe(204);
  expect((await send(put, headers)).status).toBe(404);
  const { code } = await app.add({ name: 'Lamp' });
  const args = { photos: [{ thing: code, upload, name: 'Lamp.png' }] };
  expect(await assistant('attach', { ...args, ...save() })).toMatchObject({ saved: true });
  expect((await assistant('attach', { photos: [{ ...args.photos[0], name: 'Again.png' }] })).error).toContain('already used');
});

it('lets people add photos while those of an assistant are arriving', async () => {
  const { code } = await app.add({ name: 'Lamp' });
  const offers = await Promise.all(Array.from({ length: 4 }, offer));
  const refused: (number | undefined)[] = [];
  const sending = offers.map(({ put, headers }) => {
    const line = request(put, { method: 'PUT', headers: { ...headers, 'content-type': 'image/png', 'content-length': photo.length } });
    line.on('response', (response) => refused.push(response.statusCode)).on('error', () => undefined);
    line.write(photo.subarray(0, 1000));
    return line;
  });
  await expect.poll(() => refused).toEqual([503, 503]);
  expect((await app.upload(code, 'image/png', photo)).status).toBe(201);
  for (const line of sending) line.destroy();
});
