import { AwsClient } from 'aws4fetch';
import type { FileStore } from './storage.js';

export interface BucketSettings {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export function openBucket({ endpoint, bucket, region, accessKeyId, secretAccessKey }: BucketSettings): FileStore {
  const client = new AwsClient({ accessKeyId, secretAccessKey, region, service: 's3', retries: 0 });

  const send = async (key: string, init: RequestInit) => {
    const response = await client.fetch(`${endpoint}/${bucket}/${key}`, init);
    if (response.ok || (response.status === 404 && init.method !== 'PUT')) return response;
    const [, code] = /<Code>(\w+)<\/Code>/.exec(await response.text()) ?? [];
    throw new Error(`the bucket answered ${response.status} ${code ?? ''} to ${init.method}`);
  };

  return {
    async put(key, { body, size }) {
      const response = await send(key, {
        method: 'PUT',
        body,
        headers: { 'content-length': String(size) },
        duplex: 'half',
      } as RequestInit);
      await response.body?.cancel();
    },
    async get(key) {
      const response = await send(key, { method: 'GET' });
      if (response.status !== 404 && response.body) {
        return { body: response.body, size: Number(response.headers.get('content-length')) };
      }
      await response.body?.cancel();
      return null;
    },
    async delete(key) {
      const response = await send(key, { method: 'DELETE' });
      await response.body?.cancel();
    },
    async list(folder) {
      const found: { key: string; savedAt: number }[] = [];
      let next: string | undefined;
      do {
        const query = new URLSearchParams({ 'list-type': '2', prefix: folder, ...(next && { 'continuation-token': next }) });
        const page = await (await send(`?${query}`, { method: 'GET' })).text();
        for (const [entry] of page.matchAll(/<Contents>.*?<\/Contents>/gs)) {
          const [, key] = /<Key>([^<]+)<\/Key>/.exec(entry)!;
          const [, savedAt] = /<LastModified>([^<]+)<\/LastModified>/.exec(entry)!;
          found.push({ key: key!, savedAt: Date.parse(savedAt!) });
        }
        next = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(page)?.[1];
      } while (next);
      return found;
    },
  };
}
