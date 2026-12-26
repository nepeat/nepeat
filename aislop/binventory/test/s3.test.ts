import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openBucket } from '../src/server/s3.js';
import { readStorageSettings } from '../src/server/settings.js';
import type { StoredFile } from '../src/server/storage.js';

const text = (value: string): StoredFile => ({ body: new Blob([value]).stream(), size: value.length });

describe('bucket settings', () => {
  const rook = {
    BUCKET_HOST: 'rook-ceph-rgw-shared.ceph.svc',
    BUCKET_NAME: 'binventory-1234',
    BUCKET_PORT: '7480',
    AWS_ACCESS_KEY_ID: 'id',
    AWS_SECRET_ACCESS_KEY: 'secret',
  };

  it('reads what an ObjectBucketClaim provides', () => {
    expect(readStorageSettings(rook).files).toEqual({
      bucket: {
        endpoint: 'http://rook-ceph-rgw-shared.ceph.svc:7480',
        bucket: 'binventory-1234',
        region: 'us-east-1',
        accessKeyId: 'id',
        secretAccessKey: 'secret',
      },
    });
  });

  it.each(Object.keys(rook))('refuses to start without %s', (name) => {
    expect(() => readStorageSettings({ ...rook, [name]: undefined })).toThrow();
  });
});

const endpoint = process.env['S3_TEST_ENDPOINT'];

describe.skipIf(!endpoint)('a real bucket', () => {
  const settings = {
    endpoint: endpoint!,
    bucket: process.env['S3_TEST_BUCKET'] ?? 'binventory',
    region: 'us-east-1',
    accessKeyId: process.env['S3_TEST_KEY'] ?? 'test-key',
    secretAccessKey: process.env['S3_TEST_SECRET'] ?? 'test-secret',
  };
  const files = openBucket(settings);

  it('stores, serves and deletes a file', async () => {
    const key = `files/${randomUUID()}`;
    await files.put(key, text('hello'));
    const stored = await files.get(key);
    expect(stored?.size).toBe(5);
    expect(await new Response(stored!.body).text()).toBe('hello');
    await files.delete(key);
    expect(await files.get(key)).toBeNull();
    await files.delete(key);
  });

  it('streams a file that is larger than one chunk', async () => {
    const key = `files/${randomUUID()}`;
    const size = 12 * 1024 * 1024;
    const bytes = new Uint8Array(size).map((_, index) => index % 251);
    await files.put(key, { body: new Blob([bytes]).stream(), size });
    const stored = await files.get(key);
    expect(Buffer.compare(Buffer.from(await new Response(stored!.body).arrayBuffer()), Buffer.from(bytes))).toBe(0);
    await files.delete(key);
  });

  it('keeps nothing when the size is wrong', async () => {
    const key = `files/${randomUUID()}`;
    await expect(files.put(key, { ...text('hello'), size: 50 })).rejects.toThrow();
    expect(await files.get(key)).toBeNull();
  });

  it('lists one folder, also when it has more files than one answer holds', async () => {
    const folder = `${randomUUID()}/`;
    const keys = Array.from({ length: 1001 }, (_, index) => `${folder}${String(index).padStart(4, '0')}.js`);
    expect(await files.list(folder)).toEqual([]);
    const each = async (work: (key: string) => Promise<void>) => {
      for (let at = 0; at < keys.length; at += 50) await Promise.all(keys.slice(at, at + 50).map(work));
    };
    await each((key) => files.put(key, text('a')));
    const listed = await files.list(folder);
    expect(listed.map(({ key }) => key).sort()).toEqual(keys);
    expect(Math.abs(Date.now() - listed[0]!.savedAt)).toBeLessThan(60_000);
    await each((key) => files.delete(key));
    expect(await files.list(folder)).toEqual([]);
  });

  it('reports a refused key and does not allow anonymous reads', async () => {
    const key = `files/${randomUUID()}`;
    await files.put(key, text('private'));
    const stranger = openBucket({ ...settings, secretAccessKey: 'wrong' });
    await expect(stranger.get(key)).rejects.toThrow('403');
    expect((await fetch(`${settings.endpoint}/${settings.bucket}/${key}`)).status).toBe(403);
    await files.delete(key);
  });
});
