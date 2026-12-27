import { crc32 } from 'node:zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { prepareAttachment } from '../src/server/attachments.js';
import { ClaudeError } from '../src/server/claude.js';
import { openDirectory } from '../src/server/directory.js';
import { listFiles } from '../src/server/files.js';
import { startApp, type TestApp } from './helpers.js';
import { ANIMATED_GIF, HEIC, JPEG, PROGRESSIVE_JPEG, withMetadata } from './photos.js';

let app: TestApp;
beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

it.each(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'application/pdf'])(
  'checks the file header before attaching a file marked %s',
  async (type) => {
    const { code } = await app.add({ name: 'Lamp' });
    const response = await app.upload(code, type, type === 'image/jpeg' ? '%PDF-1.7 sample' : JPEG);
    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({ error: expect.stringContaining('file type') });
    expect((await app.detail(code)).files).toEqual([]);
    expect(await app.db.all('SELECT * FROM pending_files')).toEqual([]);
    expect(await openDirectory(app.directory).list('files/')).toEqual([]);
  },
);

it.each(['\n', ' \r\n\r\n', '\ufeff', '\ufeff\n', '\0'])('attaches a PDF with %j in front, as it is', async (front) => {
  const { code } = await app.add({ name: 'Lamp' });
  const pdf = `${front}%PDF-1.7 sample`;
  const response = await app.upload(code, 'application/pdf', pdf, 'receipt');
  expect(response.status).toBe(201);
  const { id } = (await response.json()) as { id: string };
  expect(Buffer.from(await (await app.request(`/files/${id}`)).arrayBuffer())).toEqual(Buffer.from(pdf));
});

it('keeps a progressive JPEG receipt without the camera details or the motion clip', async () => {
  const { code } = await app.add({ name: 'Lamp' });
  const response = await app.upload(code, 'image/jpeg', withMetadata(PROGRESSIVE_JPEG), 'receipt');
  const { id } = (await response.json()) as { id: string };
  expect((await app.detail(code)).files).toMatchObject([{ id, size: PROGRESSIVE_JPEG.length }]);
  expect(await (await app.request(`/files/${id}`)).bytes()).toEqual(PROGRESSIVE_JPEG);
});

it('removes a PNG description without converting every byte separately', async () => {
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const text = Buffer.from('iTXtXML:com.adobe.xmp\0\0\0\0\0' + 'Blue lamp '.repeat(500));
  const chunk = Buffer.concat([Buffer.alloc(4), text, Buffer.alloc(4)]);
  chunk.writeUInt32BE(text.length - 4);
  chunk.writeUInt32BE(crc32(text), chunk.length - 4);
  const png = Buffer.concat([pixel.subarray(0, 33), chunk, pixel.subarray(33)]);
  const body = new Blob([png]).stream();
  const convert = vi.spyOn(String, 'fromCharCode');
  try {
    const result = await prepareAttachment({ body, size: png.length, contentType: 'image/png' });
    expect(convert.mock.calls.length).toBeLessThan(100);
    expect(Buffer.from(await new Response(result.body).arrayBuffer())).toEqual(pixel);
  } finally {
    convert.mockRestore();
  }
});

it.each(['image/heic', 'image/heif'])('keeps the color, rotation, mirror and compressed image for %s', async (type) => {
  const { code } = await app.add({ name: 'Lamp' });
  const source = Buffer.from(HEIC);
  if (type === 'image/heif') source.write('mif1', 8);
  const response = await app.upload(code, type, source);
  expect(response.status).toBe(201);
  const { id } = (await response.json()) as { id: string };
  const saved = await app.request(`/files/${id}`);
  expect(saved.headers.get('content-type')).toBe(type);
  const bytes = Buffer.from(await saved.arrayBuffer());
  for (const field of ['Demo camera', '2027:04:10', 'Cityville', Buffer.from('88250004', 'hex')]) expect(bytes.includes(field)).toBe(false);
  const header = source.indexOf('mdat') + 4;
  const picture = source.indexOf("<?xpacket end='w'?>") + "<?xpacket end='w'?>".length;
  expect(bytes.subarray(0, header)).toEqual(source.subarray(0, header));
  expect(bytes.subarray(picture)).toEqual(source.subarray(picture));
});

it('keeps a GIF animation without the comments', async () => {
  const { code } = await app.add({ name: 'Lamp' });
  const { id } = (await (await app.upload(code, 'image/gif', ANIMATED_GIF)).json()) as { id: string };
  const saved = Buffer.from(await (await app.request(`/files/${id}`)).arrayBuffer());
  expect(saved.toString('latin1')).toBe(Buffer.from(ANIMATED_GIF).toString('latin1').replaceAll('!\xfe\x0bDemo camera\0', ''));
});

it('adds four photos at the same time while a label and a receipt are being read', async () => {
  const { code } = await app.add({ name: 'Lamp' });
  const answer = Promise.withResolvers<never>();
  const ask = vi.fn(() => answer.promise);
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const files = openDirectory(app.directory);
  const stored = Promise.withResolvers<void>();
  const put = vi.fn<typeof files.put>(async (key, file) => {
    await stored.promise;
    await files.put(key, file);
  });
  const target = app.open({ claude: { host: 'claude.example.com', readLabel: ask, ask }, files: { ...files, put } });
  const read = (path: string, name: string) => {
    const form = new FormData();
    form.append('request', JSON.stringify({ mode: 'detect', codes: [] }));
    form.append(name, new File([JPEG], 'photo.jpg', { type: 'image/jpeg' }));
    return app.request(path, { method: 'POST', body: form }, target);
  };
  const reading = Promise.all([read('/api/labels', 'photo'), read('/api/receipt-reading', 'file')]);
  try {
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    const body = Buffer.concat([JPEG, Buffer.alloc(100_000)]);
    const headers = { 'content-type': 'image/jpeg', 'content-length': String(body.length) };
    const add = () => app.request(`/api/things/${code}/files?kind=photo`, { method: 'POST', headers, body }, target);
    const four = Promise.all([add(), add(), add(), add()]);
    await expect.poll(() => put.mock.calls.length).toBe(4);
    const fifth = await add();
    expect(fifth.status).toBe(503);
    expect(await fifth.json()).toEqual({ error: 'Other files are being added. Try again in a minute.' });
    stored.resolve();
    expect((await four).map(({ status }) => status)).toEqual([201, 201, 201, 201]);
  } finally {
    stored.resolve();
    answer.reject(new ClaudeError('refused', 'stopped'));
    await reading;
    log.mockRestore();
  }
});

it('discards an upload if the item was removed while the photo was being stored', async () => {
  const { code } = await app.add({ name: 'Lamp' });
  const files = openDirectory(app.directory);
  const target = app.open({
    files: {
      ...files,
      async put(key, file) {
        await files.put(key, file);
        expect((await app.send('DELETE', `/api/things/${code}`)).status).toBe(204);
      },
    },
  });
  const headers = { 'content-type': 'image/jpeg', 'content-length': String(JPEG.length) };
  const response = await app.request(`/api/things/${code}/files?kind=photo`, { method: 'POST', headers, body: JPEG }, target);
  expect(response.status).toBe(404);
  expect(await listFiles(app.db, code)).toEqual([]);
  expect(await files.list('files/')).toEqual([]);
});

it('does not cache personal files after the session ends', async () => {
  const { code } = await app.add({ name: 'Lamp' });
  const { id } = (await (await app.upload(code, 'image/jpeg', JPEG)).json()) as { id: string };
  const response = await app.request(`/files/${id}`);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.bytes()).toEqual(JPEG);
});

it('keeps the file and the item together when deletion rolls back', async () => {
  const { code } = await app.add({ name: 'Lamp' });
  const { id } = (await (await app.upload(code, 'image/jpeg', JPEG)).json()) as { id: string };
  const interrupted = app.open({
    db: {
      ...app.db,
      transaction: (work) => app.db.transaction(async (db) => {
        await work(db);
        throw new Error('Private database error');
      }),
    },
  });
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect((await app.request(`/api/things/${code}`, { method: 'DELETE' }, interrupted)).status).toBe(500);
    expect(log.mock.calls.flat().map(String).join(' ')).not.toContain('Private database error');
    expect((await app.detail(code)).files).toMatchObject([{ id }]);
    expect(await (await app.request(`/files/${id}`)).bytes()).toEqual(JPEG);
  } finally {
    log.mockRestore();
  }
});
